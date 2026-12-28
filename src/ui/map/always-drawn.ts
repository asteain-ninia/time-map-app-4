// 「選択したものは必ず地図に見える」仕様の実装である（増分 4 の中身 9 / 設計書 §D.6 / C10）。
// 純粋関数で構成される。
//
// これが解消する問題: 一覧から選択すると、カメラは移動するのに地図には何も描かれないことがあった。
// 深さ 0 の表示では、深さ 1 の州は親の集約地物に畳み込まれる（FR-42）ため、
// 選択しても自身の形状が 1 本も描かれない。回避策は「階層深度を +1 する」ことだったが、
// 実行すると選択の強調が消え、州 1 件を見るのに 8 手かかった。
//
// 規則は 2 つある（設計書 §D.6）。
// 1. 選択中の地物と、その親までの道筋は、表示条件に関わらず必ず描く。
// 3. 必ず描く 1 件と道筋は、本来の深さから導出した重ね順を保ったまま、描画列の最後（いちばん
//    上）にまとめて重ねる（FR-113 の導出規則は変えない）。
//
// 道筋の描き方（B128。設計案 2026-11-08 §2.2 の案 A）: 今の深さで描かれていない上位領域を下位領域の
// 和の形で塗っていちばん上に重ねると、横の地物が覆われ、クリックすると上位領域が当たり判定に
// 掛かる。そこで道筋を次のように描き分ける（{@link selectionPathFor}。
// 描画と当たり判定はこの関数だけを参照する）。
// - 今の深さで描かれているもの（`resolved.shapes` に含まれ、表示条件で隠れていないもの）は、元の位置の
//   まま塗って描く。クリックすれば当たり判定に掛かる。上へは積まない。
//   選んだ地物でないものを積むと、「この地物の上下だけ見る」と全体の深さが異なるときに、
//   描かれている上位領域が横の地物の上に重なって覆い、クリックすると上位領域が当たり判定に
//   掛かるためである。
// - 選択中の地物が深さで畳まれて描かれていないときは、自身の形状で塗って追加する。
//   クリックすれば当たり判定に掛かる（手直し B7）。
// - 選択中の地物は、表示条件で隠れていても塗って描き、クリックすれば当たり判定に掛かる（規則 1）。
// - それ以外（今の深さで描かれていないか表示条件で隠れている上位領域、および深さで開いていて下位領域が描かれている選択中の集約地物）は、
//   塗らずに枠線だけを追加する。クリックしても当たり判定に掛からない。
// 描画列のいちばん上へ積むのは、選択中の地物そのものと、追加したもの（塗ったものと枠
// 線だけのもの）だけである。その中では根が下、選択中の地物が上の順にする
// （{@link raiseAlwaysDrawn}）。
//
// ②「深さを自動で上げる」案は採用しなかった（計画外の判断であり、理由は完了報告に記載する）。
// 受け入れ基準が「深さ 0 のままでも地図にその州が描かれ、状態行に文が出る」であるため、
// 深さそのものを変更すると条件と食い違う。また、深さを動かすと地図上のすべての地物の見え方が変わり
// （畳まれていた兄弟が一斉に開く）、1 件を見たいだけの操作としては副作用が大きすぎるという
// 判断もある。状態行の文はそのまま表示する。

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
 * 必ず描く集合を返す。選択中の地物と、根までの道筋から成る。選択していなければ空の集合を返す。
 *
 * 道筋を含めるのは、子だけを描くとどの国の中にあるのか分からないためである（設計書 §D.6 の
 * 「親までの道筋」）。循環していても停止する（教訓 5.28）。
 *
 * 集合の並びが道筋の中の重ね順になる。根がいちばん下、選択中の地物がいちばん上である
 * （{@link raiseAlwaysDrawn} がこの並びで積む）。
 */
export function alwaysDrawnIds(
  forest: Forest,
  selectedId: FeatureId | null,
): ReadonlySet<FeatureId> {
  if (selectedId === null) return EMPTY;
  // 面情報の階層構造に含まれない場合（点情報・線情報）は、自身 1 件だけを必ず描く集合にする。
  // 点情報と線情報は FR-42 の畳み込みを受けないため経路は不要だが、重ね順を上げる規則（下の
  // {@link raiseAlwaysDrawn}）はそのまま適用したい。
  if (!forest.byId.has(selectedId)) return new Set([selectedId]);
  const walk = walkToRoot(forest, selectedId);
  // `walkToRoot` は選んだ地物から根へ上る順に返すので、裏返して根から並べる。
  return new Set([...(walk.cyclic ? walk.cycle : walk.chain)].reverse());
}

const EMPTY: ReadonlySet<FeatureId> = new Set();

/** 選択中の地物と道筋の描き分け結果（{@link selectionPathFor} の戻り値）。 */
export interface SelectionPath {
  /** 道筋に含まれる全地物（規則 1 の「必ず描く」）。並びは根から選択中の地物までの順。 */
  readonly ids: ReadonlySet<FeatureId>;
  /**
   * 表示条件で隠れていても、描画列の元の形のまま塗って描くもの。選択中の地物だけである。
   * 隠れている上位領域は {@link outlined} に入る。
   */
  readonly paintedWhenHidden: ReadonlySet<FeatureId>;
  /**
   * 描画順のいちばん上に重ねるもの（規則 3）。選択中の地物そのものと、追加した階層経路の地物
   * （{@link filled}・{@link outlined}）である。並び順は根が下、選択中の地物が上。元の位置に塗って
   * 描いている上位領域は含めない。
   */
  readonly raisedIds: ReadonlySet<FeatureId>;
  /**
   * 深さで畳まれて描かれていない選択中の地物を、自身の形状で塗って追加するもの（0 件または 1 件）。
   * クリックすれば当たり判定の対象になる。
   */
  readonly filled: readonly ResolvedDisplayShape[];
  /** 塗らずに枠線だけで追加するもの。クリックしても当たり判定に掛からない。 */
  readonly outlined: readonly ResolvedDisplayShape[];
  /**
   * 当たり判定が描画のいちばん上として先に調べる面（描画と同じ順で、後ろほど上）。今の深さで
   * 描かれている選択中の地物そのものと {@link filled} が入る。枠線だけのものは入らない。
   */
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
 * (解決結果, 選択, 表示条件で見える集合) の組で 1 件だけキャッシュする。
 * 描画は選択が変わるたびに、当たり判定はポインタが動くたびに参照するため、同じ組なら同じ値を返して
 * 幾何の解決を 1 回で済ませる（教訓 5.29・5.30）。キーはいずれも画面側が丸ごと差し替える
 * 参照であるため、参照が同じなら値も同じである。
 */
let pathCache: {
  resolution: DisplayResolution;
  selectedId: FeatureId | null;
  visibleIds: ReadonlySet<FeatureId> | null;
  value: SelectionPath;
} | null = null;

/**
 * 選択中の地物と道筋を、どのように描き、どれがクリック可能かに分ける（設計書 §D.6 の規則 1・3、
 * B128）。描画（`committed-features.ts`）と当たり判定（`live-hit-test.ts`）はこの関数だけを
 * 参照する。何を追加し、塗るか枠線だけかは {@link missingAlwaysDrawnDecisions} の 1 か所で決める。
 *
 * @param visibleIds 表示条件を通った地物（`resolveFilteredDisplay` の `visibleIds`）。
 * 表示条件が無効なら null。選択中の集約地物が開いているか（下位領域が描かれているか）を
 * 判定するために使う。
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
  // 表示条件で隠した上位領域の形は、描画列にあるものを使う。残りだけを解決する。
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
 * 描画列を組み直す。積む集合（{@link SelectionPath.raisedIds}）に含まれているものだけを末尾へ移す
 * （設計書 §D.6 の重ね順の規則）。
 *
 * 積むものと他の地物の前後関係は「積むものが上」になる。
 * 積むものどうしは、集合の並び（根が下、選択中の地物が上）で積む。
 * 規則 3 の「本来の深さから導出した重ね順」は、FR-113 の「重ね順は階層深度・親子関係から
 * 導出する」の順であり、上位領域が下になる。
 *
 * 元の描画列の並び（`forest.orderedIds`）は地物の並び順であり、深さの順ではない。
 * 所属変更の「新しい上位領域を作る」で後から作成した上位領域は下位領域より後ろに並ぶ。
 * また、深さで畳まれていて形状を別に解決して追加した道筋の地物は、描画列の末尾に追加される。
 * どちらも元の並びのまま積むと、上位領域の面が選択中の地物の上に重なって隠れてしまう。
 *
 * 移動するものが無ければ同じ配列をそのまま返す。描画のキャッシュを無駄に外さないためである。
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

/** {@link missingAlwaysDrawnDecisions} の結果。どちらも必ず描く集合の並び（根から）のまま。 */
export interface MissingAlwaysDrawn {
  /**
   * 自身の形状で塗って追加するもの（深さで畳まれて描かれていない選択中の地物）。
   * クリックすれば当たり判定に掛かる。
   */
  readonly filled: ReadonlyMap<FeatureId, DisplayDecision>;
  /**
   * 塗らずに枠線だけで追加するもの（今の深さで描かれていないか表示条件で隠れている上位領域と、深さで
   * 開いていて下位領域が描かれている選択中の集約地物）。クリックしても当たり判定に掛からない（B128）。
   */
  readonly outlined: ReadonlyMap<FeatureId, DisplayDecision>;
}

/**
 * 必ず描く集合のうち、元の位置に塗って描かれていない面情報、すなわち別に追加するものの表示判定と、
 * 塗るか枠線だけかの描き分けを行う。描画列（`resolved.shapes`）に入っていないものと、入っていても表示条件で
 * 隠れている上位領域が当たる。利用者が隠した上位領域を塗ると、隠した面がまた現れて当たり判定に
 * 掛かるので、枠線だけにする（B332）。
 *
 * 描画（`committed-features.ts`）と当たり判定（`live-hit-test.ts`）が {@link selectionPathFor}
 * を通して同じこの関数を使う。片方だけ修正すると、描画されているものとクリックで当たるものが
 * 食い違う（教訓 5.29・5.44）。
 *
 * 塗るのは、選択中の地物であり、かつ下位領域が 1 つも描かれていない（深さで畳まれている、
 * または下位領域がすべて表示条件で隠れている）ものだけである。
 * 下位領域が描かれている（深さで開いている）ものや上位領域を塗ると、描かれている地物の上に和の
 * 形状を塗り重ねて覆い、クリックするとそちらが当たり判定に掛かる（B128。
 * 設計案 2026-11-08 §2.2 の案 A）。開いているかどうかは深さと閾値を比べ直さず、
 * 描かれた結果で判定する。「この地物の上下だけ見る」で閾値が地物ごとに異なっても、
 * 表示の判定ロジックを複製せずに済むためである。
 *
 * @param drawnIds 描画列に入っている地物の id（表示条件で隠す前の `resolved.shapes`）
 * @param visibleIds 表示条件を通った地物の id（無効なら null）。
 * 上位領域が隠れているか、下位領域が描かれているかを判定する
 * @param areaIds 面情報の地物の id（点情報・線情報は FR-42 の対象外なので追加しない）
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
 * 「必ず描く」が実際に働いたときに状態行へ出す文言を返す（設計書 §D.6 の規則 2 / §H.5）。
 *
 * 働いていない（その地物が通常どおり描かれている）場合は null を返す。
 * 黙って特別扱いをしないことが重要であり、旧版では「一覧から選ぶとカメラは飛ぶのに地図には何も
 * 描かれない」現象が何の通知もなく起きていた。
 *
 * @param drawnIds いま描かれている地物の id（FR-42 の畳み込みを通した後の集合）
 * @param depth その地物の導出された深さ（取得できなければ null）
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
