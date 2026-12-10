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
//   - 今の深さで描かれているもの（`resolved.shapes` に居るもの）は、その場所のまま描く。
//     表示条件で隠れていても描き、押せば当たる（規則 1）。上へは重ねない（選択で覆わない）。
//   - 選んでいる地物が深さで畳まれて描かれていないときは、自分の形で塗って一番上に足す。
//     押せば当たる（手直し B7）。
//   - それ以外（上位領域、および深さで開いていて下位領域が描かれている選んだ集約地物）は、
//     塗らずに枠線だけを一番上に描く。押しても当たらない。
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
  return new Set(walk.cyclic ? walk.cycle : walk.chain);
}

const EMPTY: ReadonlySet<FeatureId> = new Set();

/** 選んでいる地物と道筋の描き分け（{@link selectionPathFor} の結果）。 */
export interface SelectionPath {
  /** 道筋の全員（規則 1 の「必ず描く」）。表示条件で隠れていても描く。 */
  readonly ids: ReadonlySet<FeatureId>;
  /**
   * 描画列のいちばん上へ重ねるもの（規則 3）: 選んでいる地物自身と、枠線だけで描くもの。
   * 今の深さで描かれている上位領域は入れない（選択によって横の地物を覆わない）。
   */
  readonly raisedIds: ReadonlySet<FeatureId>;
  /** 深さで畳まれて描かれていない選んだ地物を、自分の形で塗って足すもの（0 か 1 件）。押せば当たる。 */
  readonly filled: readonly ResolvedDisplayShape[];
  /** 塗らずに枠線だけで示すもの。押しても当たらない。 */
  readonly outlined: readonly ResolvedDisplayShape[];
  /**
   * 当たり判定が描画列のいちばん上として先に見る面（描いた順。後ろほど上）: 今の深さで
   * 描かれている選んだ地物そのものと、{@link filled}。枠線だけのものは入らない。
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
 * (解決, 選択) で 1 つだけ覚える。描画は選択が変わるたび、当たり判定はポインタが動くたびに
 * 読むので、同じ組なら同じ値を返して幾何の解決を 1 回で済ませる（教訓 5.29・5.30）。鍵は
 * 2 つとも画面側が丸ごと差し替える参照なので、同じなら値も同じである。
 */
let pathCache: {
  resolution: DisplayResolution;
  selectedId: FeatureId | null;
  value: SelectionPath;
} | null = null;

/**
 * 選んでいる地物と道筋を、どう描き、どれが押せるかに分ける（設計書 §D.6 の規則 1・3、B128）。
 * 描画（`committed-features.ts`）と当たり判定（`live-hit-test.ts`）はこの 1 つだけを読む。
 *
 * 今の深さで描かれていない道筋の地物のうち、**選んでいる地物で、しかも下位領域が 1 つも
 * 描かれていない**（＝深さで畳まれている）ものだけを塗る。下位領域が描かれている（＝深さで
 * 開いている）ものや上位領域を塗ると、描かれている地物の上に和の形を塗り重ねて覆い、押すと
 * そちらが当たる（B128）。開いているかどうかは深さと閾値を比べ直さず、描かれた結果で決める
 * （「この地物の上下だけ見る」で閾値が地物ごとに違っても、判定を写さずに済む。教訓 5.29）。
 */
export function selectionPathFor(
  resolution: DisplayResolution,
  selectedId: FeatureId | null,
): SelectionPath {
  if (
    pathCache !== null &&
    pathCache.resolution === resolution &&
    pathCache.selectedId === selectedId
  ) {
    return pathCache.value;
  }
  const value = computeSelectionPath(resolution, selectedId);
  pathCache = { resolution, selectedId, value };
  return value;
}

function computeSelectionPath(
  resolution: DisplayResolution,
  selectedId: FeatureId | null,
): SelectionPath {
  const ids = alwaysDrawnIds(resolution.forest, selectedId);
  if (ids.size === 0 || selectedId === null) return NO_PATH;
  const drawnIds = new Set(resolution.resolved.shapes.map((s) => s.featureId));
  const fill: [FeatureId, DisplayDecision][] = [];
  const outline: [FeatureId, DisplayDecision][] = [];
  for (const id of ids) {
    if (drawnIds.has(id)) continue;
    if (!resolution.areaFeaturesById.has(id)) continue;
    const decision: DisplayDecision = { featureId: id, verdict: DISPLAY_VERDICT.Real, emphasized: false };
    const folded =
      id === selectedId &&
      !descendantIds(resolution.forest, id).some((d) => drawnIds.has(d));
    (folded ? fill : outline).push([id, decision]);
  }
  const resolve = (entries: [FeatureId, DisplayDecision][]): readonly ResolvedDisplayShape[] =>
    entries.length === 0
      ? []
      : resolveDisplayShapes(resolution.forest, resolution.vertices, new Map(entries)).shapes;
  const filled = resolve(fill);
  const outlined = resolve(outline);
  const raisedIds = new Set<FeatureId>([selectedId]);
  for (const s of outlined) raisedIds.add(s.featureId);
  const hitOnTop = [
    ...resolution.resolved.shapes.filter((s) => s.featureId === selectedId),
    ...filled,
  ];
  return { ids, raisedIds, filled, outlined, hitOnTop };
}

/**
 * 描画列を組み直す: **上へ重ねる集合（{@link SelectionPath.raisedIds}）に入っているものだけを、
 * 順序を保ったまま末尾へ**移す（設計書 §D.6 の重ね順の 1 行決め）。
 *
 * **移すものどうしの前後関係は元の並びのまま**で、それらと他の地物の前後関係だけが
 * 「移したものが上」になる。こうすると FR-113 の導出規則そのものは変えずに済み、
 * 「選んだものが他の面に隠れて見えない」も同時に消える。
 *
 * **何も移すものが無ければ同じ配列をそのまま返す**（描画の memo を無駄に外さない）。
 */
export function raiseAlwaysDrawn<T extends { readonly id: string }>(
  drawn: readonly T[],
  raisedIds: ReadonlySet<FeatureId>,
  idOf: (item: T) => FeatureId,
): readonly T[] {
  if (raisedIds.size === 0) return drawn;
  const rest: T[] = [];
  const raised: T[] = [];
  for (const item of drawn) {
    if (raisedIds.has(idOf(item))) raised.push(item);
    else rest.push(item);
  }
  if (raised.length === 0) return drawn;
  return [...rest, ...raised];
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
