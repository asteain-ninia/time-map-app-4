// 選んだものを必ず地図に見せる（設計書 §D.6）。深さで畳まれた地物や、表示条件で隠れた地物を
// 選んだときに効く。
//
// 描き方は次のとおり。描画と当たり判定の両方が {@link selectionPathFor} を使う（教訓 5.44）。
// - 選んだ地物は、隠れていても塗って描き、クリックで選べる。
// - いまの深さで描かれている上位領域は、元の位置のまま描く。上へ積むと、横の地物を覆う。
// - 描かれていない上位領域と、下位領域が描かれている選択中の集約地物は、枠線だけを足す。
//   塗ると下の地物を
//   覆い、クリックもそちらに当たる。
//
// 深さを自動で上げる案は採らない。1 件を見たいだけなのに、地図の全部の地物の見え方が変わる。

import {
  DISPLAY_VERDICT,
  resolveDisplayShapes,
  type DisplayDecision,
  type ResolvedDisplayShape,
} from '../../domain/display';
import { descendantIds, walkToRoot, type Forest } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';

import type { DisplayResolution } from './display-resolution-cache';

/**
 * 必ず描く地物。選んだ地物と、根までの上位領域。根から順に並び、この並びが重ね順になる
 * （{@link raiseAlwaysDrawn}）。循環していても止まる。
 */
export function alwaysDrawnIds(
  forest: Forest,
  selectedId: FeatureId | null,
): ReadonlySet<FeatureId> {
  if (selectedId === null) return EMPTY;
  // 点と線は上位領域を持たないので、自身だけを返す。
  if (!forest.byId.has(selectedId)) return new Set([selectedId]);
  const walk = walkToRoot(forest, selectedId);
  // `walkToRoot` は選んだ地物から根へ上る順に返すので、裏返して根から並べる。
  return new Set([...(walk.cyclic ? walk.cycle : walk.chain)].reverse());
}

const EMPTY: ReadonlySet<FeatureId> = new Set();

/** 選んだ地物と上位領域の描き分け（{@link selectionPathFor}）。 */
export interface SelectionPath {
  /** 経路に含まれる全地物（規則 1 の「必ず描く」）。並びは根から選択中の地物までの順。 */
  readonly ids: ReadonlySet<FeatureId>;
  /** 表示条件で隠れていても塗って描くもの。選んだ地物だけ。 */
  readonly paintedWhenHidden: ReadonlySet<FeatureId>;
  /**
   * 最前面に重ねて描画する対象。選択した地物と、追加したもの（{@link filled}・{@link outlined}）
   * で、根が下になる。元の位置に描いている上位領域は含めない。
   */
  readonly raisedIds: ReadonlySet<FeatureId>;
  /**
   * 深さで折りたたまれている選択中の地物を、自身の形で塗って追加するもの（0 件か 1 件）。クリックで
   * 選べる。
   */
  readonly filled: readonly ResolvedDisplayShape[];
  /** 塗らずに枠線だけで追加するもの。クリックしても当たり判定に掛からない。 */
  readonly outlined: readonly ResolvedDisplayShape[];
  /** 当たり判定が先に調べる面（後ろほど上）。枠線だけのものは入らない。 */
  readonly hitOnTop: readonly ResolvedDisplayShape[];
}

const NO_PATH: SelectionPath = {
  ids: EMPTY,
  paintedWhenHidden: EMPTY,
  raisedIds: EMPTY,
  filled: [],
  outlined: [],
  hitOnTop: [],
};

/**
 * 1 件だけのキャッシュ。描画と、ポインターが動くたびの当たり判定で、同じ結果を使う。引数はどれも
 * 丸ごと差し替わる参照なので、参照の一致で見分ける。
 */
let pathCache: {
  resolution: DisplayResolution;
  selectedId: FeatureId | null;
  visibleIds: ReadonlySet<FeatureId> | null;
  value: SelectionPath;
} | null = null;

/**
 * 選んだ地物と上位領域を、どう描き、どれをクリックで選べるかに分ける。
 *
 * @param visibleIds 表示条件を通った地物。条件が無ければ null。
 */
export function selectionPathFor(
  resolution: DisplayResolution,
  selectedId: FeatureId | null,
  visibleIds: ReadonlySet<FeatureId> | null,
): SelectionPath {
  if (
    pathCache !== null &&
    pathCache.resolution === resolution &&
    pathCache.selectedId === selectedId &&
    pathCache.visibleIds === visibleIds
  ) {
    return pathCache.value;
  }
  const value = computeSelectionPath(resolution, selectedId, visibleIds);
  pathCache = { resolution, selectedId, visibleIds, value };
  return value;
}

function computeSelectionPath(
  resolution: DisplayResolution,
  selectedId: FeatureId | null,
  visibleIds: ReadonlySet<FeatureId> | null,
): SelectionPath {
  const ids = alwaysDrawnIds(resolution.forest, selectedId);
  if (ids.size === 0 || selectedId === null) return NO_PATH;
  const { shapes } = resolution.resolved;
  const missing = missingAlwaysDrawnDecisions(
    ids,
    selectedId,
    new Set(shapes.map((s) => s.featureId)),
    visibleIds,
    resolution.areaFeaturesById,
    resolution.forest,
  );
  const resolve = (decisions: ReadonlyMap<FeatureId, DisplayDecision>): readonly ResolvedDisplayShape[] =>
    decisions.size === 0
      ? []
      : resolveDisplayShapes(resolution.forest, resolution.vertices, decisions).shapes;
  const filled = resolve(missing.filled);
  // 表示条件で隠した上位領域の形は、描画対象の一覧にあるものを使う。残りだけを解決する。
  const hidden = shapes.filter((s) => missing.outlined.has(s.featureId));
  const unresolved = new Map(missing.outlined);
  for (const s of hidden) unresolved.delete(s.featureId);
  const outlined = [...hidden, ...resolve(unresolved)];
  const raisedIds = new Set<FeatureId>();
  for (const id of ids) {
    if (id === selectedId || missing.filled.has(id) || missing.outlined.has(id)) raisedIds.add(id);
  }
  const hitOnTop = raiseAlwaysDrawn(
    [...shapes.filter((s) => s.featureId === selectedId), ...filled],
    raisedIds,
    (s) => s.featureId,
  );
  return { ids, paintedWhenHidden: new Set([selectedId]), raisedIds, filled, outlined, hitOnTop };
}

/**
 * 前面に重ねる対象（{@link SelectionPath.raisedIds}）を描画リストの末尾へ移す。順序は集合の並び
 * （根が下）に従う。元の並びは地物の並び順で深さの順ではないため、そのまま重ねると上位領域が
 * 選択した地物を隠すことがある。移動対象が無ければ、描画キャッシュを無効化しないよう同じ配列を
 * 返す。
 */
export function raiseAlwaysDrawn<T>(
  drawn: readonly T[],
  raisedIds: ReadonlySet<FeatureId>,
  idOf: (item: T) => FeatureId,
): readonly T[] {
  if (raisedIds.size === 0) return drawn;
  const rank = new Map<FeatureId, number>();
  for (const id of raisedIds) rank.set(id, rank.size);
  const rest: T[] = [];
  const raised: T[] = [];
  for (const item of drawn) {
    if (rank.has(idOf(item))) raised.push(item);
    else rest.push(item);
  }
  if (raised.length === 0) return drawn;
  // 同じ地物のものどうしは元の並びのまま（sort は安定）。
  raised.sort((a, b) => rank.get(idOf(a))! - rank.get(idOf(b))!);
  return [...rest, ...raised];
}

/** 並びは必ず描く地物の並び（根から）のまま。 */
export interface MissingAlwaysDrawn {
  /** 塗って足すもの（畳まれている選択中の地物）。クリックで選べる。 */
  readonly filled: ReadonlyMap<FeatureId, DisplayDecision>;
  /** 枠線だけを足すもの。クリックでは選べない。 */
  readonly outlined: ReadonlyMap<FeatureId, DisplayDecision>;
}

/**
 * 必ず描く地物のうち、元の位置に塗って描かれていない面を、塗るか枠線だけかに分ける。
 *
 * 塗るのは、下位領域が 1 つも描かれていない選択中の地物だけ。開いているかは、深さの値でなく
 * 描かれた結果で見る（深さは地物ごとに変えられる）。
 *
 * @param drawnIds 描画列に入っている地物（表示条件で隠す前）
 * @param visibleIds 表示条件を通った地物。条件が無ければ null。
 * @param areaIds 面の地物（点と線は畳まれないので足さない）
 */
export function missingAlwaysDrawnDecisions(
  alwaysDrawn: ReadonlySet<FeatureId>,
  selectedId: FeatureId | null,
  drawnIds: ReadonlySet<FeatureId>,
  visibleIds: ReadonlySet<FeatureId> | null,
  areaIds: { has(id: FeatureId): boolean },
  forest: Forest,
): MissingAlwaysDrawn {
  const filled = new Map<FeatureId, DisplayDecision>();
  const outlined = new Map<FeatureId, DisplayDecision>();
  for (const id of alwaysDrawn) {
    if (!areaIds.has(id)) continue;
    const hiddenAncestor = id !== selectedId && visibleIds !== null && !visibleIds.has(id);
    if (drawnIds.has(id) && !hiddenAncestor) continue;
    const decision: DisplayDecision = { featureId: id, verdict: DISPLAY_VERDICT.Real, emphasized: false };
    const folded =
      id === selectedId &&
      !descendantIds(forest, id).some(
        (d) => drawnIds.has(d) && (visibleIds === null || visibleIds.has(d)),
      );
    (folded ? filled : outlined).set(id, decision);
  }
  return { filled, outlined };
}

/**
 * 必ず描く扱いが効いたときの、ステータスバーの文。ふつうに描かれているときは null。
 *
 * @param drawnIds いま描かれている地物
 * @param depth その地物の深さ（分からなければ null）
 */
export function describeForcedDraw(
  drawnIds: ReadonlySet<FeatureId>,
  featureId: FeatureId,
  depth: number | null,
  describe: (depth: number | null) => string,
): string | null {
  if (drawnIds.has(featureId)) return null;
  return describe(depth);
}
