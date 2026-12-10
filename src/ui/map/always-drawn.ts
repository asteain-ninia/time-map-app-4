// 「選択したものは必ず地図に見える」（増分 4 の中身 9 / 設計書 §D.6 / C10）。純粋。
//
// **これが直すもの**: 一覧から選ぶと **カメラは飛ぶのに地図には何も描かれない**
// （現状分析 C10 / 報告 11 §4）。深さ 0 の表示では、深さ 1 の州は親の集約地物へ
// 畳まれる（FR-42）ので、選んでも自分の形は 1 本も描かれない。回避策は「階層深度を
// +1 する」だったが、実行すると選択の強調が消え、州 1 件を見るのに **8 手**かかった。
//
// **規則は 2 つ**（設計書 §D.6）:
//   1. 選択中の地物と、その親までの道筋は、表示条件に関わらず **必ず描く**
//   3. 必ず描く 1 件（と道筋）は、**本来の深さから導出した重ね順をそのまま保ったまま、
//      描画列の最後（＝いちばん上）にまとめて重ねる**（FR-113 の導出規則は変えない）
//
// **道筋の描き方（B128。設計案 2026-11-08 §2.2 の案 A）**: 今の深さで描かれていない上位領域を
// 下位領域の和の形で塗って一番上に重ねると、横の地物が覆われ、押すと上位領域が当たる。そこで
// 道筋を次のように描き分ける（{@link selectionPathFor}。描画と当たり判定はこの 1 つだけを読む）。
//   - 今の深さで描かれているもの（`resolved.shapes` に居るもの）は、元の場所のまま塗って描き、
//     表示条件で隠れていても描き、押せば当たる（規則 1）。上へは積まない ―― 選んだ地物でない
//     ものを積むと、「この地物の上下だけ見る」と全体の深さが違うときに、描かれている上位領域が
//     横の地物の上に重なって覆い、押すと上位領域が当たる。
//   - 選んでいる地物が深さで畳まれて描かれていないときは、自分の形で塗って足す。
//     押せば当たる（手直し B7）。
//   - それ以外（上位領域、および深さで開いていて下位領域が描かれている選んだ集約地物）は、
//     塗らずに枠線だけを足す。押しても当たらない。
//   描画列のいちばん上へ積むのは、選んだ地物そのものと、足したもの（塗ったもの・枠線だけのもの）
//   だけで、その中では根が下・選んだ地物が上の順にする（{@link raiseAlwaysDrawn}）。
//
// **②「深さを自動で上げる」は採らなかった**（計画外の判断。理由は完了報告に書く）。
// 受け入れ条件が「**深さ 0 のままでも**地図にその州が描かれ、状態行に文が出る」なので、
// 深さそのものを動かすと条件と食い違う。深さを動かすと地図の全部の地物の見え方が
// 変わる（畳まれていた兄弟が一斉に開く）ので、1 件を見たいだけの操作の副作用として
// 大きすぎる、という判断でもある。**状態行の文はそのまま出す。**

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
 * 必ず描く集合 ＝ 選択中の地物と、根までの道筋。選んでいなければ空。
 *
 * 道筋を入れるのは、子だけを描くと **どの国の中にあるのか分からない**からである
 * （設計書 §D.6 の「親までの道筋」）。循環していても止まる（教訓 5.28）。
 *
 * **集合の並びが道筋の中の重ね順**である: 根がいちばん下、選んだ地物がいちばん上
 * （{@link raiseAlwaysDrawn} がこの並びで積む）。
 */
export function alwaysDrawnIds(
  forest: Forest,
  selectedId: FeatureId | null,
): ReadonlySet<FeatureId> {
  if (selectedId === null) return EMPTY;
  // 面情報の森に居ないとき（点情報・線情報）は、自分 1 件だけを必ず描く集合にする。
  // 点と線は FR-42 の畳み込みを受けないので道筋は要らないが、重ね順を上げる規則
  // （下の {@link raiseAlwaysDrawn}）はそのまま効かせたい。
  if (!forest.byId.has(selectedId)) return new Set([selectedId]);
  const walk = walkToRoot(forest, selectedId);
  // `walkToRoot` は選んだ地物から根へ上る順に返すので、裏返して根から並べる。
  return new Set([...(walk.cyclic ? walk.cycle : walk.chain)].reverse());
}

const EMPTY: ReadonlySet<FeatureId> = new Set();

/** 選んでいる地物と道筋の描き分け（{@link selectionPathFor} の結果）。 */
export interface SelectionPath {
  /** 道筋の全員（規則 1 の「必ず描く」）。表示条件で隠れていても描く。並びは根から選んだ地物。 */
  readonly ids: ReadonlySet<FeatureId>;
  /**
   * 描画列のいちばん上へ積むもの（規則 3）: 選んでいる地物そのものと、今の深さで描かれていない
   * ので足した道筋の地物（{@link filled}・{@link outlined}）。並びは根が下、選んだ地物が上。
   * 今の深さで描かれている上位領域は入れない（元の場所のまま）。
   */
  readonly raisedIds: ReadonlySet<FeatureId>;
  /** 深さで畳まれて描かれていない選んだ地物を、自分の形で塗って足すもの（0 か 1 件）。押せば当たる。 */
  readonly filled: readonly ResolvedDisplayShape[];
  /** 塗らずに枠線だけで足すもの。押しても当たらない。 */
  readonly outlined: readonly ResolvedDisplayShape[];
  /**
   * 当たり判定が描画列のいちばん上として先に見る面（描画と同じ順。後ろほど上）: 今の深さで
   * 描かれている選んだ地物そのものと {@link filled}。枠線だけのものは入らない。
   */
  readonly hitOnTop: readonly ResolvedDisplayShape[];
}

const NO_PATH: SelectionPath = {
  ids: EMPTY,
  raisedIds: EMPTY,
  filled: [],
  outlined: [],
  hitOnTop: [],
};

/**
 * (解決, 選択, 表示条件で見えるもの) で 1 つだけ覚える。描画は選択が変わるたび、当たり判定は
 * ポインタが動くたびに読むので、同じ組なら同じ値を返して幾何の解決を 1 回で済ませる（教訓
 * 5.29・5.30）。鍵はどれも画面側が丸ごと差し替える参照なので、同じなら値も同じである。
 */
let pathCache: {
  resolution: DisplayResolution;
  selectedId: FeatureId | null;
  visibleIds: ReadonlySet<FeatureId> | null;
  value: SelectionPath;
} | null = null;

/**
 * 選んでいる地物と道筋を、どう描き、どれが押せるかに分ける（設計書 §D.6 の規則 1・3、B128）。
 * 描画（`committed-features.ts`）と当たり判定（`live-hit-test.ts`）はこの 1 つだけを読む。
 * 何を足し、塗るか枠線だけかは {@link missingAlwaysDrawnDecisions} の 1 本で決める。
 *
 * @param visibleIds 表示条件を通った地物（`resolveFilteredDisplay` の `visibleIds`）。表示条件が
 *   効いていなければ null。選んだ集約地物が開いているか（下位領域が描かれているか）を見るのに使う。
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
  const outlined = resolve(missing.outlined);
  const raisedIds = new Set<FeatureId>();
  for (const id of ids) {
    if (id === selectedId || missing.filled.has(id) || missing.outlined.has(id)) raisedIds.add(id);
  }
  const hitOnTop = raiseAlwaysDrawn(
    [...shapes.filter((s) => s.featureId === selectedId), ...filled],
    raisedIds,
    (s) => s.featureId,
  );
  return { ids, raisedIds, filled, outlined, hitOnTop };
}

/**
 * 描画列を組み直す: **積む集合（{@link SelectionPath.raisedIds}）に入っているものだけを末尾へ**
 * 移す（設計書 §D.6 の重ね順の 1 行決め）。
 *
 * 積むものと他の地物の前後関係は「積むものが上」になる。**積むものどうしは、集合の並び
 * （根が下、選んだ地物が上）で積む**。規則 3 の「本来の深さから導出した重ね順」は、
 * FR-113 の「重ね順は階層深度・親子関係から導出する」の順で、上位領域が下になる。
 *
 * 元の描画列の並び（`forest.orderedIds`）は地物の並び順で、深さの順ではない。所属変更の
 * 「新しい上位領域を作る」で後から作った上位領域は下位領域より後ろに並ぶ。また、深さで
 * 畳まれていて形を別に解いて足した道筋の地物は、描画列の末尾に足される。どちらも元の
 * 並びのまま積むと、上位領域の面が選んだ地物の上に重なって、選んだ面が隠れる。
 *
 * **何も移すものが無ければ同じ配列をそのまま返す**（描画の memo を無駄に外さない）。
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
  /** 自分の形で塗って足すもの（深さで畳まれて描かれていない選んだ地物）。押せば当たる。 */
  readonly filled: ReadonlyMap<FeatureId, DisplayDecision>;
  /**
   * 塗らずに枠線だけで足すもの（今の深さで描かれていない上位領域と、深さで開いていて下位領域が
   * 描かれている選んだ集約地物）。押しても当たらない（B128）。
   */
  readonly outlined: ReadonlyMap<FeatureId, DisplayDecision>;
}

/**
 * 必ず描く集合のうち、描画列（`resolved.shapes`）に入っていない面情報 ＝ **自分の形を別に
 * 解いて足す** ものの、表示の判定と、塗るか枠線だけかの描き分け。
 *
 * 描画（`committed-features.ts`）と当たり判定（`live-hit-test.ts`）が同じこの 1 本を
 * （{@link selectionPathFor} を通して）使う。片方だけ直すと、描いているものと押して当たる
 * ものが食い違う（教訓 5.29・5.44）。
 *
 * 塗るのは **選んでいる地物で、しかも下位領域が 1 つも描かれていない**（＝深さで畳まれている、
 * または下位領域が全部表示条件で隠れている）ものだけ。下位領域が描かれている（＝深さで開いている）ものや上位領域を塗ると、描かれている
 * 地物の上に和の形を塗り重ねて覆い、押すとそちらが当たる（B128。設計案 2026-11-08 §2.2 の
 * 案 A）。開いているかどうかは深さと閾値を比べ直さず、描かれた結果で決める（「この地物の
 * 上下だけ見る」で閾値が地物ごとに違っても、表示の判定を写さずに済む）。
 *
 * @param drawnIds 描画列に入っている地物の id（表示条件で隠す前の `resolved.shapes`）
 * @param visibleIds 表示条件を通った地物の id（効いていなければ null）。下位領域が描かれて
 *   いるかは、表示条件で隠した後で見る
 * @param areaIds 面情報の地物の id（点情報・線情報は FR-42 を受けないので足さない）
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
    if (drawnIds.has(id) || !areaIds.has(id)) continue;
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
 * 「必ず描く」が実際に働いたときの、状態行に出す文（設計書 §D.6 の規則 2 / §H.5）。
 *
 * 働いていない（その地物が普通に描かれている）ときは null。**黙って特別扱いしない**
 * のがここの要点で、旧版は「一覧から選ぶとカメラは飛ぶのに地図には何も描かれない」
 * が **何も言わずに** 起きていた（C10 / 報告 11 §4）。
 *
 * @param drawnIds いま描かれている地物の id（FR-42 の畳み込みを通したあとの集合）
 * @param depth その地物の導出された深さ（引けなければ null）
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
