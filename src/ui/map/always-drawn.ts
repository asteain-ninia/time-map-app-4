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
// **②「深さを自動で上げる」は採らなかった**（計画外の判断。理由は完了報告に書く）。
// 受け入れ条件が「**深さ 0 のままでも**地図にその州が描かれ、状態行に文が出る」なので、
// 深さそのものを動かすと条件と食い違う。深さを動かすと地図の全部の地物の見え方が
// 変わる（畳まれていた兄弟が一斉に開く）ので、1 件を見たいだけの操作の副作用として
// 大きすぎる、という判断でもある。**状態行の文はそのまま出す。**

import { DISPLAY_VERDICT, type DisplayDecision } from '../../domain/display';
import { walkToRoot, type Forest } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';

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

/**
 * 描画列を組み直す: **必ず描く集合に入っているものだけを末尾へ**移す（設計書 §D.6 の
 * 重ね順の 1 行決め）。
 *
 * 道筋と他の地物の前後関係は「道筋が上」になる。**道筋の中どうしは、集合の並び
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
  alwaysDrawn: ReadonlySet<FeatureId>,
  idOf: (item: T) => FeatureId,
): readonly T[] {
  if (alwaysDrawn.size === 0) return drawn;
  const rank = new Map<FeatureId, number>();
  for (const id of alwaysDrawn) rank.set(id, rank.size);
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

/**
 * 必ず描く集合のうち、描画列（`resolved.shapes`）に入っていない面情報 ＝ FR-42 が
 * 畳んだので **自分の形を別に解いて足す** ものの、表示の判定。
 *
 * 描画（`committed-features.ts`）と当たり判定（`live-hit-test.ts`）が同じこの 1 本を使う。
 * 片方だけ直すと、描いているものと押して当たるものが食い違う（教訓 5.29・5.44）。
 *
 * @param drawnIds 描画列に入っている地物の id（表示条件で隠す前の `resolved.shapes`）
 * @param areaIds 面情報の地物の id（点情報・線情報は FR-42 を受けないので足さない）
 */
export function missingAlwaysDrawnDecisions(
  alwaysDrawn: ReadonlySet<FeatureId>,
  drawnIds: ReadonlySet<FeatureId>,
  areaIds: { has(id: FeatureId): boolean },
): ReadonlyMap<FeatureId, DisplayDecision> {
  const missing = new Map<FeatureId, DisplayDecision>();
  for (const id of alwaysDrawn) {
    if (drawnIds.has(id) || !areaIds.has(id)) continue;
    missing.set(id, { featureId: id, verdict: DISPLAY_VERDICT.Real, emphasized: false });
  }
  return missing;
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
