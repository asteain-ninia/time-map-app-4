// UI 層（U16 / 地図）: 頂点の候補一覧の状態（設計書 §B.5 の台帳 #12 / V9）。
//
// 実データでは、隣の頂点までの画面上の距離の中央値が、世界全体の表示で 0.4px 台、×16 でも 7px 以下しかない（§F.3）。掴める
// 距離は 8px 以上なので、隣の頂点も必ず入る。最も近い 1 つを黙って選ぶと、どの頂点か分からないまま形が動くので、候補が
// 2 つ以上あれば一覧を出して選ばせる。
//
// 値を更新するのは地図のポインターの処理で、購読するのは一覧だけなので、React の外に置く（`CursorPositionStore` と同じ）。
//
// - 1 行の書式は「頂点 #412（34.10°N 12.51°E・アルラーク国と共有）」。
// - 出すのは、押して動かさずに離したときだけ。ドラッグは、最も近い頂点を掴んで動かす。
// - 一覧から選んだ頂点は、直後の左ドラッグ 1 回だけ、優先して掴む（{@link preferListPick}）。
// - 世界・年・道具・表示・カメラが変わったら閉じる。古い候補を選ばせない（教訓 5.2）。

import type { FeatureId, VertexId } from '../../domain/ids';
import type { WorldCoordinate } from '../../domain/coordinate';
import { buildReverseIndex, createSharedVertexState } from '../../domain/shared-vertex';
import { getVertex } from '../../domain/vertex';
import { HIT_KIND, vertexHit, type HitResult } from '../../domain/selection';
import type { ScreenPoint } from '../../render';

import { exceedsDragThreshold } from './dispatch';
import type { DisplayResolution } from './display-resolution-cache';
import type { NearVertexCandidate } from './live-hit-test';
import { containersOf } from './shared-vertex-derivation';
import { VERTEX_CANDIDATE_ROW_STRINGS, VERTEX_CANDIDATE_ROW_TEXT } from './strings';

/** 一覧に表示する候補 1 件。 */
export interface VertexCandidateRow {
  /**
   * 選択時に選択状態の所有者とする地物。現在選択中の地物がこの頂点を参照していればその地物にする。
   */
  readonly featureId: FeatureId;
  readonly vertexId: VertexId;
  /** 所有地物の表示名。取得できなければ空文字とする。 */
  readonly featureName: string;
  /** 1 行の本文（「頂点 #412（34.10°N 12.51°E・アルラーク国と共有）」）。 */
  readonly label: string;
  /** クリック位置からの画面上の距離（px）。 */
  readonly distancePx: number;
  /** 頂点の座標。行にカーソルが乗っている間、地図上でその頂点を強調表示するために使う。 */
  readonly coordinate: WorldCoordinate;
}

/** 一覧そのものの状態。非表示のときは null とする。 */
export interface VertexCandidateState {
  /** 地図セルの左上を基準とした位置（px）。一覧はこの座標の右下 8px に表示する。 */
  readonly x: number;
  readonly y: number;
  /**
   * 掴める距離にある頂点の全部（近い順）。一覧は {@link VERTEX_CANDIDATE_MAX_ROWS} 行ずつ出し、残りは「もっと見る」で出す。
   * 同じ座標に多くの頂点があると、拡大しても絞り込めないので、全部を選べるようにする。
   */
  readonly rows: readonly VertexCandidateRow[];
}

export type VertexCandidateListener = (state: VertexCandidateState | null) => void;

/** 一覧を 1 つだけ保持する最小限の pub/sub ストア。スナップショットの同一性を保つ。 */
export class VertexCandidateStore {
  private state: VertexCandidateState | null = null;
  private readonly listeners = new Set<VertexCandidateListener>();

  get(): VertexCandidateState | null {
    return this.state;
  }

  subscribe(listener: VertexCandidateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  set(state: VertexCandidateState): void {
    this.state = state;
    this.emit();
  }

  /**
   * 一覧を閉じる。Escape キーと地図上の別箇所のクリックで必ず消去する仕様（§B.5 の台帳 #12 の
   * 条件）であるため、呼び出し側はその 2 つの経路から必ずこのメソッドを呼ぶ。
   */
  clear(): void {
    this.setHover(null);
    if (this.state === null) return;
    this.state = null;
    this.emit();
  }

  // --- 行に乗っている頂点 ---------------------
  //
  // 一覧の行にカーソルかフォーカスがある間、その頂点を地図の上で強調する。頂点が密集した所では、座標と距離だけでは、どの点か
  // 分からない。一覧を閉じると必ず消える（`clear` が先にここを空にする）。

  private hover: WorldCoordinate | null = null;
  private readonly hoverListeners = new Set<(hover: WorldCoordinate | null) => void>();

  getHover(): WorldCoordinate | null {
    return this.hover;
  }

  setHover(hover: WorldCoordinate | null): void {
    if (this.hover === hover) return;
    this.hover = hover;
    for (const l of this.hoverListeners) l(hover);
  }

  subscribeHover(listener: (hover: WorldCoordinate | null) => void): () => void {
    this.hoverListeners.add(listener);
    return () => {
      this.hoverListeners.delete(listener);
    };
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state);
  }
}

/** 一覧を表示するのは候補が 2 つ以上あるときだけである。1 つならそのまま選択すればよい。 */
export const VERTEX_CANDIDATE_MIN = 2;

/**
 * 一覧に最初に出す行数で、「もっと見る」1 回で増やす行数でもある。世界全体の表示では数十個の頂点が入るので、近い順に並べて
 * ここで切り、残りの件数を出す。
 */
export const VERTEX_CANDIDATE_MAX_ROWS = 20;

// ---------------------------------------------------------------------------
// 掴める距離にある頂点の全所有者（`docs/実装済み.md` の B42 / 設計書 §E.1 V9）
// ---------------------------------------------------------------------------

/** 掴める距離にある頂点 1 つに、座標と参照している全地物の情報を追加したもの。 */
export interface DescribedVertexCandidate extends NearVertexCandidate {
  readonly coordinate: WorldCoordinate;
  /**
   * この頂点を引く地物の全部（重複なし、データ順）。当たり判定は、共有頂点の持ち主を 1 つしか返さないので、「…と共有」は
   * ここから作る。描画の琥珀色や「共有を解く」と同じ `containersOf` → `buildReverseIndex` で求める（教訓 5.29）。
   */
  readonly citers: readonly FeatureId[];
}

const citerCache = new WeakMap<DisplayResolution, ReadonlyMap<VertexId, readonly FeatureId[]>>();

/**
 * 頂点 ID から、それを引く地物の一覧を引く表。解決結果ごとに 1 回だけ作る（WeakMap）。深さの設定で折りたたまれた地物も
 * 数える。共有しているかは、表示の深さによらない（`shared-vertex-derivation.ts` の注記）。
 */
export function vertexCitersFor(
  resolution: DisplayResolution,
): ReadonlyMap<VertexId, readonly FeatureId[]> {
  const cached = citerCache.get(resolution);
  if (cached !== undefined) return cached;
  const index = buildReverseIndex(
    createSharedVertexState(resolution.vertices, containersOf(resolution.features)),
  );
  const out = new Map<VertexId, FeatureId[]>();
  for (const [vid, refs] of index) {
    const ids: FeatureId[] = [];
    for (const ref of refs) {
      if (!ids.includes(ref.container.featureId)) ids.push(ref.container.featureId);
    }
    out.set(vid, ids);
  }
  citerCache.set(resolution, out);
  return out;
}

/** 候補に座標と参照している全地物を追加する。取得できない頂点は除外する（教訓 5.18）。 */
export function describeNearVertices(
  resolution: DisplayResolution,
  near: readonly NearVertexCandidate[],
): DescribedVertexCandidate[] {
  const citers = vertexCitersFor(resolution);
  const out: DescribedVertexCandidate[] = [];
  for (const c of near) {
    const v = getVertex(resolution.vertices, c.vertexId);
    if (v === undefined) continue;
    const all = citers.get(c.vertexId) ?? [];
    out.push({
      ...c,
      coordinate: v.coordinate,
      citers: all.includes(c.featureId) ? all : [c.featureId, ...all],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1 行の書式
// ---------------------------------------------------------------------------

/** 画面に表示される文言（教訓 5.64: 検査に文字列を直書きさせない）。 */
export { VERTEX_CANDIDATE_ROW_STRINGS };

/** 共有相手を名前で並べる上限件数。これを超える場合は「ほか N 件」と表示する。 */
const SHARED_NAMES_MAX = 2;

/**
 * 頂点の番号を返す。実データの頂点 ID は `v412` の形式であるため、先頭の `v` を除いた数字だけを
 * 返す。形式が異なる ID（合成データや将来の採番）はそのまま返す。番号を新しく作り出さない。
 */
export function vertexNumberOf(vertexId: VertexId): string {
  const m = /^v(\d+)$/.exec(vertexId);
  return m === null ? vertexId : m[1]!;
}

/** 座標を「34.10°N 12.51°E」の形式に整形する（設計書 §E.1 V9 の書式、小数 2 桁）。 */
export function formatCandidateCoordinate(c: WorldCoordinate): string {
  const lat = `${Math.abs(c.lat).toFixed(2)}°${c.lat < 0 ? 'S' : 'N'}`;
  // 経度は範囲 [-180, 180) に収めてから表示し、連続した経度の複製を見せない。
  const folded = ((((c.lon + 180) % 360) + 360) % 360) - 180;
  const lon = `${Math.abs(folded).toFixed(2)}°${folded < 0 ? 'W' : 'E'}`;
  return `${lat} ${lon}`;
}

/**
 * 1 行分の表示を作る。
 *
 * - 主となる地物は、選んでいる地物がこの頂点を引いていればそれ、いなければ当たり判定が返した持ち主。選ぶと、頂点の選択の
 *   持ち主にもなる。いつも最初の持ち主にすると、一覧から選んだだけで、選んでいる地物が隣の国に替わる。
 * - 主となる地物が、選んでいる地物でなければ、その名前を書く。
 * - ほかに引いている地物があれば「…と共有」を書く。
 */
export function buildCandidateRow(
  c: DescribedVertexCandidate,
  activeFeature: FeatureId | null,
  nameOf: (featureId: FeatureId) => string,
): VertexCandidateRow {
  const main =
    activeFeature !== null && c.citers.includes(activeFeature) ? activeFeature : c.featureId;
  const named = (id: FeatureId): string => {
    const n = nameOf(id);
    return n === '' ? VERTEX_CANDIDATE_ROW_STRINGS.unknownFeature : n;
  };
  const parts: string[] = [formatCandidateCoordinate(c.coordinate)];
  if (main !== activeFeature) parts.push(named(main));
  const others = c.citers.filter((id) => id !== main);
  if (others.length > 0) {
    const shown = others.slice(0, SHARED_NAMES_MAX).map(named).join(VERTEX_CANDIDATE_ROW_TEXT.separator);
    const rest = others.length - SHARED_NAMES_MAX;
    parts.push(
      VERTEX_CANDIDATE_ROW_STRINGS.sharedWith(
        rest > 0 ? `${shown} ${VERTEX_CANDIDATE_ROW_STRINGS.othersSuffix(rest)}` : shown,
      ),
    );
  }
  return {
    featureId: main,
    vertexId: c.vertexId,
    featureName: nameOf(main),
    label: VERTEX_CANDIDATE_ROW_TEXT.label(VERTEX_CANDIDATE_ROW_STRINGS.vertex(vertexNumberOf(c.vertexId)), parts.join(VERTEX_CANDIDATE_ROW_TEXT.separator)),
    distancePx: c.distancePx,
    coordinate: c.coordinate,
  };
}

/**
 * 候補の配列（近い順）から一覧の状態を生成する。候補が 2 つ未満なら一覧を出さないため null を返す。
 */
export function buildCandidateState(
  at: ScreenPoint,
  found: readonly DescribedVertexCandidate[],
  activeFeature: FeatureId | null,
  nameOf: (featureId: FeatureId) => string,
): VertexCandidateState | null {
  if (found.length < VERTEX_CANDIDATE_MIN) return null;
  // 地物名は地物ごとに 1 回だけ取得する。世界全体表示では数百行になり得るためである。
  const names = new Map<FeatureId, string>();
  const cachedNameOf = (id: FeatureId): string => {
    let n = names.get(id);
    if (n === undefined) {
      n = nameOf(id);
      names.set(id, n);
    }
    return n;
  };
  return {
    x: at.x,
    y: at.y,
    rows: found.map((c) => buildCandidateRow(c, activeFeature, cachedNameOf)),
  };
}

// ---------------------------------------------------------------------------
// 一覧から選んだ頂点を、直後の左ドラッグ 1 回だけ優先して掴む
// ---------------------------------------------------------------------------

/** {@link preferListPick} が参照する選択状態の形（U22 の選択状態の一部）。 */
export interface VertexSelectionView {
  readonly vertexIds: ReadonlySet<VertexId>;
  readonly vertexOwner: FeatureId | null;
}

/** 一覧から選んだ頂点の印（1 回限り有効）。 */
export interface ListPick {
  readonly featureId: FeatureId;
  readonly vertexId: VertexId;
  /** 印を付けた時点における、候補の構成を決める状態。いずれかが変わっていれば印を無効にする。 */
  readonly context: CandidateRelevantState;
}

/**
 * 一覧から選んだときに付ける、1 回だけの印。押すたびに {@link ListPickOnce.take} を 1 回呼び、どのボタンでも、使っても使わ
 * なくても、次に押したときに消える。
 */
export interface ListPickOnce {
  /** 一覧から 1 つ選んだことを記録する。以前の印は破棄する。 */
  arm(pick: ListPick): void;
  /** 押下ごとに 1 回呼び出す。保持していた印を消去し、付いていた印を返す。無ければ null を返す。 */
  take(): ListPick | null;
  /** 印を破棄する（地図のアンマウント時など）。 */
  clear(): void;
}

export function createListPickOnce(): ListPickOnce {
  let armed: ListPick | null = null;
  return {
    arm(pick) {
      armed = pick;
    },
    take() {
      const p = armed;
      armed = null;
      return p;
    },
    clear() {
      armed = null;
    },
  };
}

/**
 * 候補の構成を決める状態が 2 つの時点で同一かどうかを判定する。参照の同一性で比較する（教訓 5.6）。
 */
export function sameCandidateContext(
  a: CandidateRelevantState,
  b: CandidateRelevantState,
): boolean {
  return RELEVANT_KEYS.every((k) => a[k] === b[k]);
}

/**
 * 一覧から選んだ直後の左ドラッグ 1 回だけ、その頂点を、最も近い頂点より優先して掴む。頂点が密集した所では、選んだものと別の
 * 頂点が掴まれるためである（V9）。
 *
 * 選んでいる頂点をいつも優先すると、X を選んだまま隣の Y を右クリックで消したときに X が消える。だから、次の条件が全部そろった
 * ときだけ効かせ、そろわなければ当たり判定の結果をそのまま返す。
 *
 * - 印が付いている（一覧から選んだ直後に押した）。
 * - 修飾キーが 1 つも押されていない（追加や解除など、別の操作になる）。
 * - 当たりが頂点である。
 * - 印を付けてから、世界・年・道具・表示・カメラが変わっていない。
 * - 選んだ頂点と持ち主が、いまも選ばれている。
 * - 選んだ頂点が掴める距離にある（`near` は要るときにだけ求める）。
 *
 * 使うのは左ボタンの編集ドラッグの入口（`editSession.begin`）だけ。右クリックと選択には、当たり判定の結果をそのまま渡す。
 */
export function preferListPick(
  hit: HitResult,
  pick: ListPick | null,
  modifiers: {
    readonly shift: boolean;
    readonly ctrl: boolean;
    readonly alt: boolean;
    readonly meta: boolean;
  },
  now: { readonly context: CandidateRelevantState; readonly selection: VertexSelectionView },
  near: () => readonly NearVertexCandidate[],
): HitResult {
  if (pick === null) return hit;
  if (modifiers.shift || modifiers.ctrl || modifiers.alt || modifiers.meta) return hit;
  if (hit.kind !== HIT_KIND.Vertex) return hit;
  if (!sameCandidateContext(pick.context, now.context)) return hit;
  if (now.selection.vertexOwner !== pick.featureId) return hit;
  if (!now.selection.vertexIds.has(pick.vertexId)) return hit;
  if (hit.featureId === pick.featureId && hit.vertexId === pick.vertexId) return hit;
  for (const c of near()) {
    if (c.vertexId === pick.vertexId) return vertexHit(pick.featureId, pick.vertexId);
  }
  return hit;
}

// ---------------------------------------------------------------------------
// 状態が変化したら一覧を閉じる
// ---------------------------------------------------------------------------

/**
 * 候補の一覧を閉じるかを決める状態。どれかが変わったら、一覧が古くなったとみなして閉じる（教訓 5.2 / 5.6）。選択は含めない。
 * 一覧を出すクリックが選択を変えるので、含めると、出た瞬間に閉じる。
 */
export interface CandidateRelevantState {
  readonly domain: unknown;
  readonly currentTime: unknown;
  readonly mode: unknown;
  readonly activeTool: unknown;
  readonly displayControl: unknown;
  readonly filter: unknown;
  readonly camera: unknown;
}

const RELEVANT_KEYS: readonly (keyof CandidateRelevantState)[] = [
  'domain',
  'currentTime',
  'mode',
  'activeTool',
  'displayControl',
  'filter',
  'camera',
];

/**
 * ストアを購読し、候補の構成を決める状態が変わったら `onStale` を呼ぶ。
 * 戻り値は購読を解除する関数である。
 */
export function watchCandidateStaleness<T extends CandidateRelevantState>(
  store: {
    readonly getState: () => T;
    readonly subscribe: (listener: (state: T) => void) => () => void;
  },
  onStale: () => void,
): () => void {
  let prev: CandidateRelevantState = store.getState();
  return store.subscribe((s) => {
    const changed = RELEVANT_KEYS.some((k) => s[k] !== prev[k]);
    prev = s;
    if (changed) onStale();
  });
}

// ---------------------------------------------------------------------------
// クリック時だけ表示する（押下 → 移動 → 解放）
// ---------------------------------------------------------------------------

/** {@link createVertexCandidateGesture} の入力。 */
export interface VertexCandidateGestureOptions {
  readonly store: VertexCandidateStore;
  /** 押下位置の候補（近い順）。座標と参照している全地物を含む。 */
  readonly probe: (point: ScreenPoint) => readonly DescribedVertexCandidate[];
  /** 現在選択中の地物を返す関数。行の主となる地物を決めるために使う。 */
  readonly activeFeature: () => FeatureId | null;
  readonly nameOf: (featureId: FeatureId) => string;
}

/**
 * 押してから離すまでの入力を受ける口（`mount/input.ts` が呼ぶ）。保留は 1 件だけで、押したポインターと同じ ID の移動・解放・
 * 取り消しだけを受ける。保留の間に別のポインターが押されても、先のものを保つ。
 */
export interface VertexCandidateGesture {
  /**
   * 押下を処理する。押すたびにまず一覧を閉じる（地図上の別箇所のクリックで必ず消去する）。
   * 左ボタンのときだけ候補を保留する。
   */
  press(point: ScreenPoint, leftButton: boolean, pointerId: number): void;
  move(point: ScreenPoint, pointerId: number): void;
  /** 解放を処理する。移動せずに離したときだけ、候補が 2 つ以上あれば一覧を表示する。 */
  release(point: ScreenPoint, pointerId: number): void;
  /**
   * 取り消す。`pointerId` があれば（pointercancel）、そのポインターの保留だけを捨てる。無ければ（状態の変化・Escape・地図の
   * アンマウント）、保留と、出ている一覧の両方を捨てる。
   */
  cancel(pointerId?: number): void;
  /** 地図の外へ出たとき（pointerleave）。保留だけを捨てる。一覧へポインターを動かしても地図から出るので、一覧は閉じない。 */
  leave(): void;
}

export function createVertexCandidateGesture(
  options: VertexCandidateGestureOptions,
): VertexCandidateGesture {
  const { store } = options;
  let pending: {
    readonly at: ScreenPoint;
    readonly pointerId: number;
    readonly state: VertexCandidateState | null;
  } | null = null;
  let dragged = false;
  return {
    press(point, leftButton, pointerId) {
      store.clear();
      // 別のポインターの保留が有効な間は上書きしない。先に押したポインターを優先する。
      if (pending !== null && pending.pointerId !== pointerId) return;
      pending = null;
      dragged = false;
      if (!leftButton) return;
      // 候補は押下した瞬間の状態で取得する。離すまでに選択状態が変わっても、押下時に見えていた
      // 頂点の構成を表示する。
      const found = options.probe(point);
      pending = {
        at: point,
        pointerId,
        state: buildCandidateState(point, found, options.activeFeature(), options.nameOf),
      };
    },
    move(point, pointerId) {
      if (pending === null || dragged || pending.pointerId !== pointerId) return;
      // しきい値はディスパッチャのクリック／ドラッグ判定と共通のものを使う（教訓 5.30）。
      if (exceedsDragThreshold(pending.at.x, pending.at.y, point.x, point.y)) dragged = true;
    },
    release(point, pointerId) {
      const p = pending;
      if (p === null || p.pointerId !== pointerId) return;
      pending = null;
      if (dragged || exceedsDragThreshold(p.at.x, p.at.y, point.x, point.y)) return;
      if (p.state !== null) store.set(p.state);
    },
    cancel(pointerId) {
      if (pointerId !== undefined) {
        // pointercancel ではそのポインターの保留だけを破棄する。一覧は押下時にすでに閉じている。
        if (pending !== null && pending.pointerId === pointerId) {
          pending = null;
          dragged = false;
        }
        return;
      }
      pending = null;
      dragged = false;
      store.clear();
    },
    leave() {
      pending = null;
      dragged = false;
    },
  };
}
