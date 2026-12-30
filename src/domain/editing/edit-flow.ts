// ドラッグを離したときの確定。動いていなければ何もせず、吸着が残っていれば共有する組を決め、提案
// 1 つを整合性の検査（`startProcess`）へ渡す。
//
// 確定の道はこの検査を通る 1 本だけ。提案は、属性だけの編集でも、地物の完全な状態を持つ。

import { startProcess } from '../consistency/orchestrator';
import {
  createEditProposal,
  type ConsistencyPorts,
  type EditProposal,
  type ProcessResult,
} from '../consistency/types';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId } from '../ids';
import type { Feature } from '../feature';
import type { Vertex } from '../vertex';
import type { WorldCoordinate } from '../coordinate';
import { isWorldLatitude } from '../geo/latitude';
import { introducedLongEdgeStartIndexes, MAX_EDGE_LON_SPAN_DEG } from '../geo/long-edge';
import { isPole } from '../world-ring/pole-corner';
import { dragDelta, EDIT_TOOL, isNoOp, type DragSession } from './drag-session';
import type { SnapDecision } from './snap';

/**
 * 確定で渡す、地物の編集後の完全な状態と、動かした・追加した頂点。地物を削除するなら `feature` は
 * 無く、`deletedFeatureId` が入る。
 */
export interface FeatureSnapshot {
  /** 編集の後の地物。削除なら undefined。 */
  readonly feature?: Feature;
  /** 足した・動かした頂点。 */
  readonly vertices: readonly Vertex[];
  /**
   * 穴・飛び地の追加で、足した輪が引く、吸着先の既存の頂点。
   *
   * `vertices` には入れない。そちらはほかの地物の記録にも配るので、動いていない頂点を入れると、
   * 隣に同じ内容の錨が増える。確定では、対象の地物の記録にだけ入れ、地物の追加と同じ後始末をする
   * （`applyEditProposal`）。
   */
  readonly reusedVertices?: readonly Vertex[];
  /** 地物ごと削除するときの番号。 */
  readonly deletedFeatureId?: FeatureId;
  /**
   * 吸着で共有する頂点の組。離したときに吸着が残っていた場合だけ入る。共有してよいかの検査は、
   * ここではしない。
   */
  readonly sharePair?: { readonly dragged: VertexId; readonly target: VertexId };
  /**
   * 辺に頂点を足した編集の、辺の両端と足した頂点。確定（`applyEditProposal`）で、
   * その辺を共有する全部の地物の輪にも同じ頂点を入れる。入れないと、後でその頂点を動かしたときに
   * 隣との間に隙間ができる。
   */
  readonly edgeInsert?: EdgeInsert;
  /**
   * 頂点の削除で消した頂点（消した順）。隣と共有する境の途中で一直線に並ぶ頂点なら、確定で、
   * 共有する全部の面からも消す（`shared-vertex-delete.ts`）。
   */
  readonly vertexDelete?: VertexDelete;
  /**
   * 動いた頂点の、元の番号 → 新しい番号。`vertices` には新しい番号で入れ、地物は元の番号のまま
   * 渡す。共有する相手がほかの履歴に居るので、付け替えは確定が全部の履歴に対して行う。
   *
   * 動いていない頂点と、吸着先の番号になる主の頂点は入れない。無ければ同じ番号のまま動く。
   */
  readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId>;
  /**
   * 画面で動かした経度の量（度）。保存する座標は経度を畳むので、半周以上動かしたときに、
   * どちら回りかを座標だけでは決められない。確定の前の長い辺の
   * 検査（`introducedLongEdgeStartIndexes`）が使う。
   */
  readonly movedLonDeg?: number;
  /**
   * 土地の側の入れ替えのときだけ真。輪は同じ頂点の間を反対回りに進むので、長い辺の検査は、
   * 編集の前と比べずに結果の輪だけを測る。
   */
  readonly landFlipped?: boolean;
}

/** {@link FeatureSnapshot.vertexDelete} の中身。 */
export interface VertexDelete {
  readonly vertexIds: readonly VertexId[];
}

/** {@link FeatureSnapshot.edgeInsert} の中身。 */
export interface EdgeInsert {
  readonly startVertexId: VertexId;
  readonly endVertexId: VertexId;
  /** 足した頂点（`vertices` に体が入っている id）。 */
  readonly vertexId: VertexId;
}

export function buildSnapshot(input: BuildSnapshotInput): FeatureSnapshot {
  const base: {
    feature?: Feature;
    vertices: readonly Vertex[];
    reusedVertices?: readonly Vertex[];
    deletedFeatureId?: FeatureId;
    sharePair?: { dragged: VertexId; target: VertexId };
    edgeInsert?: EdgeInsert;
    vertexDelete?: VertexDelete;
    movedVertexRenames?: ReadonlyMap<VertexId, VertexId>;
    movedLonDeg?: number;
  } = { vertices: input.vertices };
  if (input.feature !== undefined) base.feature = input.feature;
  if (input.reusedVertices !== undefined && input.reusedVertices.length > 0) base.reusedVertices = input.reusedVertices;
  if (input.deletedFeatureId !== undefined) base.deletedFeatureId = input.deletedFeatureId;
  if (input.sharePair !== undefined) base.sharePair = input.sharePair;
  if (input.edgeInsert !== undefined) base.edgeInsert = input.edgeInsert;
  if (input.vertexDelete !== undefined) base.vertexDelete = input.vertexDelete;
  if (input.movedVertexRenames !== undefined && input.movedVertexRenames.size > 0) {
    base.movedVertexRenames = input.movedVertexRenames;
  }
  if (input.movedLonDeg !== undefined) base.movedLonDeg = input.movedLonDeg;
  return base;
}

interface BuildSnapshotInput {
  readonly feature?: Feature | undefined;
  readonly vertices: readonly Vertex[];
  readonly reusedVertices?: readonly Vertex[] | undefined;
  readonly deletedFeatureId?: FeatureId | undefined;
  /** `undefined` も渡せる。{@link buildSnapshot} が、undefined なら欄ごと省く。 */
  readonly sharePair?: { readonly dragged: VertexId; readonly target: VertexId } | undefined;
  readonly edgeInsert?: EdgeInsert | undefined;
  readonly vertexDelete?: VertexDelete | undefined;
  readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId> | undefined;
  readonly movedLonDeg?: number | undefined;
}

/**
 * 確定で付け替わる頂点の、元の番号 → 新しい番号（動いた頂点と、吸着で共有になる主の頂点）。
 * 画面の選択を更新するために使う。無ければ undefined。
 */
export function vertexRenamesOfSnapshot(
  snapshot: FeatureSnapshot,
): ReadonlyMap<VertexId, VertexId> | undefined {
  const renames = new Map<VertexId, VertexId>(snapshot.movedVertexRenames ?? []);
  if (snapshot.sharePair !== undefined && snapshot.sharePair.dragged !== snapshot.sharePair.target) {
    renames.set(snapshot.sharePair.dragged, snapshot.sharePair.target);
  }
  return renames.size === 0 ? undefined : renames;
}

/**
 * 離したときに吸着が残っていて、番号のある頂点を動かしていたなら、共有する組を返す。それ以外は
 * undefined。
 */
export function decideSharePairAtRelease(
  session: DragSession,
): { readonly dragged: VertexId; readonly target: VertexId } | undefined {
  const snap: SnapDecision | null = session.snap;
  if (snap === null) return undefined;
  const dragged = session.draggedVertexId;
  if (dragged === undefined) return undefined; // 地物の移動では、頂点が 1 つに決まらない。
  if (dragged === snap.vertexId) return undefined; // 自分自身とは共有しない。
  return { dragged, target: snap.vertexId };
}

export const RELEASE_OUTCOME = {
  /** 何も変わらない。検査も履歴も無い。 */
  NoOp: 'no-op',
  /** 提案を作り、検査へ渡した。 */
  Processed: 'processed',
  /** 確定を断った。`NoOp` と違い、変えようとしてできなかったので、画面に理由を出す。 */
  Refused: 'refused',
} as const;

/** 確定を断った理由。文は画面の側が持つ。 */
export const EDIT_REFUSAL = {
  /**
   * この移動で 180 度以上の辺ができる。保存形式は隣り合う頂点を短いほうでつなぐので、
   * 保存して開き直すと違う形になる（技術方針 §6.8）。
   */
  LongDrag: 'long-drag',
  /** 緯度 ±90 度の外へ頂点を置こうとした。 */
  OutsideWorld: 'outside-world',
} as const;

export type EditRefusalKind = (typeof EDIT_REFUSAL)[keyof typeof EDIT_REFUSAL];

export type ReleaseOutcome<S> =
  | { readonly kind: typeof RELEASE_OUTCOME.NoOp }
  | { readonly kind: typeof RELEASE_OUTCOME.Refused; readonly reason: EditRefusalKind }
  | {
      readonly kind: typeof RELEASE_OUTCOME.Processed;
      readonly result: ProcessResult<S>;
      readonly proposal: EditProposal<FeatureSnapshot>;
    };

/**
 * 確定してよいかを調べる。だめなら理由、よければ null。
 *
 * 経度は、動かした後の辺の長さで見る（{@link longEdgeAfterMove}）。保存された座標どうしの差で
 * 見ると、日付変更線をまたぐ地物が 358 度離れて見え、編集できなくなる。緯度は、動かした後の
 * 位置が世界の外かで見る。
 */
function refusalFor(
  session: DragSession,
  snapshot: FeatureSnapshot,
  movingRings: readonly MovingRing[] | undefined,
): EditRefusalKind | null {
  if (longEdgeAfterMove(session, snapshot, movingRings)) return EDIT_REFUSAL.LongDrag;
  for (const v of snapshot.vertices) {
    if (!isWorldLatitude(v.coordinate.lat)) return EDIT_REFUSAL.OutsideWorld;
  }
  return null;
}

/**
 * この移動で、保存できない長さの辺ができるか。
 *
 * 輪が渡されていれば、動かす前と後の並びを `introducedLongEdgeStartIndexes` で比べ、新しく
 * 180 度以上になった辺があれば真。確定の手続きの検査（`longEdgeViolationsIntroduced`）と同じ
 * 判定で、長さの変わらない辺は、長くても断らない。渡されていなければ、1 回の移動量が半周以上かで
 * 粗く見る。
 */
function longEdgeAfterMove(
  session: DragSession,
  snapshot: FeatureSnapshot,
  movingRings: readonly MovingRing[] | undefined,
): boolean {
  const { dLon, dLat } = dragDelta(session);
  // 面の移動では、輪が渡されていても移動量を確認する。集約地物では形の変わる輪だけが渡るので、辺が
  // 短く収まっていても、形の変わらない下位領域が半周以上動いていることがある。
  if (
    movingRings === undefined ||
    movingRings.length === 0 ||
    session.target.tool === EDIT_TOOL.FeatureMove
  ) {
    if (Math.abs(dLon) >= MAX_EDGE_LON_SPAN_DEG) return true;
    if (movingRings === undefined || movingRings.length === 0) return false;
  }
  // 動く頂点は、記録に入る座標（正規化して目盛りにそろえた値）で測る。動かす前の座標に移動量を
  // 足した値では、末尾がずれて、ちょうど 180 度になる辺を見逃す。どの周へ動いたかは、移動量
  // （`movedLonDeg`）から判断する。頂点の番号が渡されない呼び出しでは、移動量を足した値で測る。
  const bodies = new Map<VertexId, WorldCoordinate>(snapshot.vertices.map((v) => [v.id, v.coordinate]));
  for (const ring of movingRings) {
    if (ring.movingIndexes.length === 0) continue;
    const n = ring.coordinates.length;
    const moving = new Set<number>(ring.movingIndexes);
    // 番号には輪の中の位置を使い、動く頂点は新しい番号（位置 + n）で渡す。番号が変わることで、
    // 動かした頂点だと識別できる。畳んだ経度が同じになる、ちょうど 1 周の移動も見分けられる。
    const beforeIds = ring.coordinates.map((_, i) => i);
    const previousIdOf = new Map<number, number>();
    const afterIds: number[] = [];
    const after = ring.coordinates.map((c, i) => {
      if (!moving.has(i)) {
        afterIds.push(i);
        return c;
      }
      afterIds.push(n + i);
      previousIdOf.set(n + i, i);
      const id = ring.vertexIds?.[i];
      // 動いた頂点は新しい番号で渡されるので、対応を通して引く。
      const body =
        id === undefined ? undefined : bodies.get(snapshot.movedVertexRenames?.get(id) ?? id);
      return body ?? { lon: c.lon + dLon, lat: c.lat + dLat };
    });
    const introduced = introducedLongEdgeStartIndexes(
      { ids: beforeIds, coordinates: ring.coordinates },
      { ids: afterIds, coordinates: after },
      ring.closed,
      { previousIdOf, movedLonDeg: dLon, circling: ring.circling === true },
    );
    // 極に触れる辺は、確定で隣の頂点の真上へ移る（`align-pole-corners.ts`）ので、動かした分の長さは残らない。
    const measured = ring.closed && ring.circling !== true
      ? introduced.filter((i) => !isPole(after[i]!) && !isPole(after[(i + 1) % n]!))
      : introduced;
    if (measured.length > 0) return true;
  }
  return false;
}

/**
 * 動かす前の輪 1 本。画面に見えているとおりの、連続した経度で表す。
 *
 * 移動量だけでは足りない。160 度の移動でも、隣の頂点から見て 211.8
 * 度の辺ができることがあるので、動かした後の辺を測る。検査は隣り合う頂点を短いほうでつないで
 * 測るので、日付変更線をまたぐ地物も長い辺とは読まない。ちょうど 180 度の辺の向きだけは渡した
 * 値で読むので、画面と同じ向きの列（`buildMovingRings`）を渡す。
 */
export interface MovingRing {
  /** 動かす前の頂点の並び（連続経度）。添字は下の `movingIndexes` と対応する。 */
  readonly coordinates: readonly WorldCoordinate[];
  /** `coordinates` と同じ並びの頂点の番号。あれば、動く頂点を記録に入る座標で測る。 */
  readonly vertexIds?: readonly VertexId[];
  /** 面のリングなら真（最後の頂点から先頭へ戻る「閉じる辺」も数える）。線は偽。 */
  readonly closed: boolean;
  /** 世界を一周する輪なら真。1 点と 2 点の輪が持つ半周以上の辺を、長い辺と読まない。 */
  readonly circling?: boolean;
  /** このドラッグで動く頂点の添字（空なら、このリングは移動の影響を受けない）。 */
  readonly movingIndexes: readonly number[];
}

/**
 * 確定の手続きの呼び方。`ports` か、提案に合わせて組み直して動かす `runProcess`。`.ports` の
 * `detectSpatial` は空のことがあるので、重なりを見つけたい経路は `runProcess` を渡す。
 */
export type ReleaseProcess<S> =
  | {
      readonly ports: ConsistencyPorts<S, FeatureSnapshot>;
      readonly runProcess?: undefined;
    }
  | {
      readonly ports?: undefined;
      /** 組み上がった提案を、束ねの `startProcess`（提案に結び直した検出）へ流す。 */
      readonly runProcess: (proposal: EditProposal<FeatureSnapshot>) => ProcessResult<S>;
    };

export type ReleaseInput<S> = ReleaseProcess<S> &
  ReleasePreparation & {
    readonly current: S;
  };

/** 離したものから提案を組むのに要る物（確定の手続きはまだ走らせない）。 */
export interface ReleasePreparation {
  readonly session: DragSession;
  /** 確定する年。 */
  readonly anchorTime: TimePoint;
  /** 地物の編集の後の完全な状態。 */
  readonly snapshot: FeatureSnapshot;
  /** 動いていなくても変化ありとみなす（属性だけの編集など）。省けば {@link isNoOp} で決める。 */
  readonly forceChanged?: boolean;
  /**
   * 動かす前の輪と、そのうち動く頂点の位置。あれば動かした後の辺を測り、無ければ 1 回の
   * 移動量でおおまかに判定する。
   */
  readonly movingRings?: readonly MovingRing[];
}

/** {@link prepareRelease} の結果。提案か、手続きの前に決まった結末。 */
export type PreparedRelease =
  | { readonly proposal: EditProposal<FeatureSnapshot>; readonly settled?: undefined }
  | {
      readonly proposal?: undefined;
      readonly settled:
        | { readonly kind: typeof RELEASE_OUTCOME.NoOp }
        | { readonly kind: typeof RELEASE_OUTCOME.Refused; readonly reason: EditRefusalKind };
    };

/** 離したときに変化があるか、確定してよいかを調べ、提案を作る。確定は呼び出し元が行う。 */
export function prepareRelease(input: ReleasePreparation): PreparedRelease {
  const changed = input.forceChanged === true || !isNoOp(input.session);
  if (!changed && input.snapshot.sharePair === undefined) {
    return { settled: { kind: RELEASE_OUTCOME.NoOp } };
  }

  const featureId = input.snapshot.deletedFeatureId ?? input.snapshot.feature?.id;
  if (featureId === undefined) {
    // 編集する対象が見つからないか、全部の頂点が元の位置にある。確定する変更が無いので、拒否理由の
    // 判定より先に確認する。何も変わらないドラッグに「半周以上」などの通知を出さない。
    return { settled: { kind: RELEASE_OUTCOME.NoOp } };
  }

  // 記録する前に調べる。
  const refusal = refusalFor(input.session, input.snapshot, input.movingRings);
  if (refusal !== null) {
    return { settled: { kind: RELEASE_OUTCOME.Refused, reason: refusal } };
  }

  return { proposal: createEditProposal(featureId, input.anchorTime, input.snapshot) };
}

/** 離したときの確定。変化が無ければ何もせず、あれば提案を作って整合性の検査へ渡す。 */
export function confirmRelease<S>(input: ReleaseInput<S>): ReleaseOutcome<S> {
  const { proposal, settled } = prepareRelease(input);
  if (settled !== undefined) return settled;
  return { kind: RELEASE_OUTCOME.Processed, result: runReleaseProcess(input, input.current, proposal), proposal };
}

/** 組んだ提案を、渡された呼び方で一気に手続きへ流す。 */
export function runReleaseProcess<S>(
  process: ReleaseProcess<S>,
  current: S,
  proposal: EditProposal<FeatureSnapshot>,
): ProcessResult<S> {
  return process.runProcess !== undefined
    ? process.runProcess(proposal)
    : startProcess(current, proposal, process.ports);
}
