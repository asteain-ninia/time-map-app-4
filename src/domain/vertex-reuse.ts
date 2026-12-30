// 分割・穴あけ・結合で「座標の変わらない元の頂点の id を、新しい持ち主（新しい片・穴あけで新しくできた地物・
// 結合の結果）が使い回してよいか」の判定（B136 の直しへの GPT の審査の指摘。3 回目の審査で安全側へ倒した）。
//
// 新しい持ち主は、確定の年に始まる錨で生まれる（分割・穴あけでは終わりを持たない。B77）。その持ち主が使い回した id が、確定の年より後ろに
// 始まる錨（どの履歴でも。集約地物の錨に埋まった子も含む）に出てくると、後ろの年でその id の体が
// 2 つ並ぶ、付け替えの合成でその錨の記録に触る、同じ座標の別の id を畳んだ先が後ろで動いている、
// といった形で記録が崩れうる（GPT の審査 1〜3 回目）。審査のたびに新しい形が出たので、条件を
// 「後ろの錨のどれかがその id を引いていれば、座標が同じでも使い回さない」に倒した（司令塔の判断）。
// こうすれば、後ろの錨に関わる頂点は直す前（全部を新しい id にしていた形）と同じ扱いになり、
// 使い回すのは後ろの錨に一度も出てこない頂点だけになる。分割・穴あけの確定は、作り直した id のうち、
// 続く側の地物だけが引く（新しい持ち主が引かない）ものを元の id に戻す
// （`editing/apply-carve-proposal.ts` の `keepOriginalVertexIds`。B368）。

import type { AnchorSeries } from './anchor-series';
import type { WorldCoordinate } from './coordinate';
import { referencedVertexIds } from './feature';
import { storedCoordinate, storedCoordinateOnBranchOf } from './geo/seam';
import { quantizedEqual } from './geometry/index';
import type { FeatureId, VertexId } from './ids';
import { getCalendar, type Calendar } from './time/calendar';
import { compare as compareTime } from './time/normalized';
import type { TimePoint } from './time/time-point';
import type { Vertex } from './vertex';
import type { SnapMark } from './snap-mark';
import type { DomainProject } from './persistence/serialize';

/**
 * 元の頂点（id と体）を新しい持ち主が使い回してよければ真。`alone` は、同じ座標に別の id の頂点が重なっていない
 * （使い回しても、ほかの id を統合しない）とき真（{@link createMergeVertexReuseCheck} だけが参照する）。
 */
export interface VertexReuseCheck {
  (vertex: Vertex, alone: boolean): boolean;
  /** 分割・穴あけで、ほかの面や元の面のより新しい錨に残る頂点を調べる。値は、ほかの地物が引くか。 */
  readonly retainedEnds?: (target: FeatureId, ids: ReadonlySet<VertexId>) => ReadonlyMap<VertexId, boolean>;
}

/** 後の錨を見ない判定（後の錨が無いと分かっている場面・テスト用）。 */
export const REUSE_ALWAYS: (vertex: Vertex) => boolean = () => true;

/** 分割・結合が形を組み立てるときの種（{@link seedFromGroups}）。 */
export interface VertexSeed {
  /** 鍵 → 使い回す元の頂点（id と体をそのまま使う）。 */
  readonly reuse: ReadonlyMap<string, Vertex>;
  /** キー → その点にあった元の頂点の組（使い回さないものも含む）。新しい id の体の経度の表記を決める。 */
  readonly originals: ReadonlyMap<string, readonly Vertex[]>;
}

/** 元の頂点の無い種（片の輪の組み立て `buildPieceShape` を単体で試す場面）。 */
export const EMPTY_VERTEX_SEED: VertexSeed = { reuse: new Map(), originals: new Map() };

/**
 * 量子化した座標の鍵ごとに集めた古い頂点の組から、形を組み立てるときの種を作る。
 * 組の全部が使い回せるときだけ先の 1 つを使い回す（後のほうは旧→新の対応表で先のほうへ畳まれる）。
 * 1 つでも後ろの錨に出てくるなら使い回さない（組の全部が新しい id へ寄る。畳んだ先が後ろで動いて
 * いると、畳んだ元を引く後ろの錨の記録が壊れる ―― GPT の 3 回目の審査）。使い回さない組も `originals` に
 * 残し、新しい id の体を作るときに使う（{@link freshBodyCoordinate}）。分割と結合が同じ 1 本を使う。
 */
export function seedFromGroups(
  byKey: ReadonlyMap<string, readonly Vertex[]>,
  reusable: VertexReuseCheck,
): VertexSeed {
  const seed = new Map<string, Vertex>();
  for (const [key, vertices] of byKey) {
    if (vertices.every((v) => reusable(v, vertices.length === 1))) seed.set(key, vertices[0]!);
  }
  return { reuse: seed, originals: byKey };
}

/**
 * 種で使い回さない点（量子化した座標の鍵 `key`、連続の座標 `coord`）に新しい id を作るときの体の座標。
 * 元の頂点が同じ点にあれば、その経度の表記を保つ（B344。{@link storedCoordinateOnBranchOf}）。保存された
 * 経度 180 を -180 に書き換えると、後ろの錨への引き継ぎが元の記録と食い違う。元の頂点の無い点（切り口など）は
 * 普通に畳む（{@link storedCoordinate}）。
 */
export function freshBodyCoordinate(seed: VertexSeed, key: string, coord: WorldCoordinate): WorldCoordinate {
  const original = seed.originals.get(key)?.[0];
  return original === undefined ? storedCoordinate(coord) : storedCoordinateOnBranchOf(coord, original.coordinate);
}

/**
 * `anchorTime` より後ろに始まる錨を全履歴から集め、「その id を引く（体を持つか、地物が参照する）錨が
 * 1 つでもあれば使い回さない」判定を返す。集めるのは最初に呼ばれたときだけ（確定 1 回につき 1 回の
 * 走査）。純関数。
 */
export function createVertexReuseCheck(
  histories: readonly { readonly series: AnchorSeries }[],
  anchorTime: TimePoint,
  calendar: Calendar,
  snapMarks?: readonly SnapMark[],
): (vertex: Vertex) => boolean {
  let laterIds: Set<VertexId> | null = null;
  /** 戻った年からの記録（{@link snapReturns}）が持つ、番号ごとの座標。 */
  const returnedTo = new Map<VertexId, WorldCoordinate[]>();
  const collect = (): Set<VertexId> => {
    const out = new Set<VertexId>();
    const returns = snapReturns(snapMarks ?? [], anchorTime, calendar);
    const returned = (id: VertexId, start: TimePoint): boolean => {
      const back = returns.get(id);
      return back !== undefined && compareTime(start, back, calendar) >= 0;
    };
    for (const { series } of histories) {
      for (const entry of series.entries) {
        if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
        for (const { id, coordinate } of entry.anchor.snapshot.vertices.byId.values()) {
          if (returned(id, entry.start)) returnedTo.set(id, [...(returnedTo.get(id) ?? []), coordinate]);
          else out.add(id);
        }
        for (const f of entry.anchor.snapshot.features) {
          for (const id of referencedVertexIds(f)) if (!returned(id, entry.start)) out.add(id);
        }
      }
    }
    // 変更記録を渡されたとき（分割・穴あけ）は、確定の年より新しい呼び名の変更
    // （`trackedBefore: null`）の元の番号も使い回さない（先読み審査・止める指摘2）。新しい年の
    // 歴史の錨に旧番号が無い（付け替え済み）ため上の走査では拾えず、新しい片が旧番号を使い回すと、
    // その角だけ元の面の以降の動きに付いて行って片が崩れる。ただし、付け替え先の新しい番号を新しい
    // 年の記録のどれも参照していないときは除く（止める指摘3）。同じ年に「動かす→吸着」した角は
    // 変更記録が「旧→新（呼び名の変更）」「新→相手の角（吸着）」の 2 本になり、途中の新しい
    // 番号はどの記録も参照していないためである。この場合、旧番号を使い回してこそ新しい片が吸着に
    // 付いて行き、相手の角を共有し続ける。使い回さないと新しい番号の角が元の場所に取り残され、
    // 共有が切れる。吸着の変更記録（`trackedBefore` 省略）は除く。新しい年に吸着した角は、新しい
    // 片が元の番号を使い回してこそ吸着に付いて行き、相手の角を共有し続けるためである。結合には
    // 渡さない（渡すと、結合の角へ後で吸着する形が壊れる）。付け替え先が記録に出てくるかは、上の
    // 走査の結果だけで決める（ここで足した旧番号に当たって次の変更記録の判定が変わると、変更記録の
    // 並び順で結果が変わる）。
    const citedLater = new Set(out);
    for (const mark of snapMarks ?? []) {
      if (
        mark.trackedBefore === null &&
        compareTime(mark.at, anchorTime, calendar) > 0 &&
        citedLater.has(mark.to)
      ) {
        out.add(mark.from);
      }
    }
    return out;
  };
  return (vertex) => {
    laterIds ??= collect();
    return !laterIds.has(vertex.id)
      && (returnedTo.get(vertex.id) ?? []).every((c) => quantizedEqual(c, vertex.coordinate));
  };
}

/**
 * `anchorTime` より後ろで別の頂点へ吸着し、その後の年に元の頂点へ戻る角（国が終わっている間に吸着した直轄領の角。
 * {@link SnapMark.undoesSnap}）について、元の番号から戻る年への対応を返す。戻った年以降の記録が元の番号を
 * 参照していても、新しい片はその番号を使い回す（戻った先が片の角と同じ座標のときだけ）。使い回さないと、新しい片の
 * 角だけが吸着に付いて行かず、元の地物との間に細い土地が残る。
 */
function snapReturns(marks: readonly SnapMark[], anchorTime: TimePoint, calendar: Calendar): ReadonlyMap<VertexId, TimePoint> {
  const later = marks.filter((m) => compareTime(m.at, anchorTime, calendar) > 0);
  const out = new Map<VertexId, TimePoint>();
  for (const back of later) {
    if (!back.undoesSnap || out.has(back.to)) continue;
    const left = later.some((m) =>
      m.from === back.to && m.trackedBefore === undefined && !m.undoesSnap && compareTime(m.at, back.at, calendar) < 0);
    if (left) out.set(back.to, back.at);
  }
  return out;
}

/**
 * 結合の結果地物が元の頂点を使い回してよいかの判定。分割・穴あけの {@link createVertexReuseCheck} と違い、
 * **後ろの錨に出てくる id も、体がどの錨でも同じ座標なら使い回す**（B515）。頂点は不変で、動かした角は新しい id に
 * なる（技術方針 §6.13）ので、同じ id の体が後ろの年に 2 つ並ぶことは無い。結果地物は主体の後の年の動きに付いて行く
 * （原則 5）ので、分割のように id を分けて動きから切り離す必要も無い。作り直すと、結合した年から先の記録が
 * 主体と別の id になり、前の年に主体を動かしたときの引き継ぎ（`editing/vertex-carry-forward.ts`）が届かず、
 * 使い回した角だけが動いて輪郭が崩れる。
 *
 * 次の 2 つは作り直す。
 * - 後ろの錨が同じ id を別の座標で持つ（不変の例外。技術方針 §6.13）。使い回すと後ろの年で体が食い違う。
 * - 同じ座標に別の id の頂点が重なっていて（`alone` が偽）、どれかが後ろの錨に出てくる。別々に動きうる 2 つの角を
 *   片方の id へ畳むと、結果地物がその片方の動きだけに付いて行く（B513）。
 */
export function createMergeVertexReuseCheck(
  histories: readonly { readonly series: AnchorSeries }[],
  anchorTime: TimePoint,
  calendar: Calendar,
): VertexReuseCheck {
  const notInLater = createVertexReuseCheck(histories, anchorTime, calendar);
  let later: LaterBodies | null = null;
  return (vertex, alone) => {
    if (notInLater(vertex)) return true;
    if (!alone) return false;
    later ??= collectLaterBodies(histories, anchorTime, calendar);
    const held = later.body.get(vertex.id);
    return !later.moving.has(vertex.id) && (held === undefined || quantizedEqual(held, vertex.coordinate));
  };
}

/**
 * 画面で `at` に分割・穴あけをするときの判定。変更記録も確認する。画面のツールと検査の補助（`splitOnScreen` ほか）が
 * 使う。
 */
export function pieceReuseAt(root: DomainProject, at: TimePoint): VertexReuseCheck {
  const calendar = getCalendar(root.settings.calendarId);
  const reuse = createVertexReuseCheck(root.histories, at, calendar, root.snapMarks);
  // FR-95 の付け替えは別の年の記録にも及ぶ。東西の端が重なる場合だけ調べる。
  return Object.assign(reuse, {
    retainedEnds(target: FeatureId, ids: ReadonlySet<VertexId>) {
      const shared = new Map<VertexId, boolean>();
      for (const { series } of root.histories) {
        for (const { start, anchor } of series.entries) {
          for (const feature of anchor.snapshot.features) {
            if (feature.id === target && compareTime(start, at, calendar) <= 0) continue;
            for (const id of referencedVertexIds(feature)) if (ids.has(id)) shared.set(id, shared.get(id) === true || feature.id !== target);
          }
        }
      }
      return shared;
    },
  });
}

/** 画面で `at` に合体をするときの判定。書き置きは見ない。 */
export function mergeReuseAt(root: DomainProject, at: TimePoint): VertexReuseCheck {
  return createMergeVertexReuseCheck(root.histories, at, getCalendar(root.settings.calendarId));
}

/** 後ろの錨が持つ頂点の体。`moving` は、2 つ以上の座標で現れる id。 */
interface LaterBodies {
  readonly body: ReadonlyMap<VertexId, WorldCoordinate>;
  readonly moving: ReadonlySet<VertexId>;
}

/** `anchorTime` より後ろに始まる錨の頂点表を 1 回だけ走査して、id ごとの体の座標を集める。 */
function collectLaterBodies(
  histories: readonly { readonly series: AnchorSeries }[],
  anchorTime: TimePoint,
  calendar: Calendar,
): LaterBodies {
  const body = new Map<VertexId, WorldCoordinate>();
  const moving = new Set<VertexId>();
  for (const { series } of histories) {
    for (const entry of series.entries) {
      if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
      for (const { id, coordinate } of entry.anchor.snapshot.vertices.byId.values()) {
        const known = body.get(id);
        if (known === undefined) body.set(id, coordinate);
        else if (!quantizedEqual(known, coordinate)) moving.add(id);
      }
    }
  }
  return { body, moving };
}
