// U26 — Japanese guide text for the knife tool (FR-92 / FR-115).
//
// 操作ガイド文を画面上に常時表示し、現在のステートに応じて文面を切り替える (FR-92). The
// strings live here (a single source) so the render/UI layer just selects by
// phase and the wording is testable (教訓5.26 同一文言を UI とテストで共有).

import { KNIFE_PHASE, type KnifeState } from './session';
import { KNIFE_LINE_KIND, MIN_POINTS_TO_CLOSE, MIN_POINTS_TO_CUT } from './knife-line';

/**
 * 断りの文に入れる、分割の操作の名前（「〜ので、分割を確定しませんでした。」）。画面のコマンドの名前
 * （`ui/shell/command-result-strings.ts` の `COMMAND_LABEL_TEXT.split`）と同じ語。
 */
export const MSG_SPLIT_OPERATION_NAME = '分割';

export const KNIFE_GUIDE = {
  SelectTarget: '分割する末端地物を選択してください。',
  DrawCutEmpty: '対象面を分割する分断線を描いてください。',
  // 確定の案内は、［一周の輪郭にする］が並ぶ 1280px の窓でもオプションバーの 1 行に収まる長さにする（311px。文字は 12px）。
  /** 確定できる点数（2 点）になったとき。 */
  DrawCutReady: '点を追加するか、Enter キーで確定します。',
  /** 線を閉じた後（点はもう追加できない）。 */
  DrawCutClosed: '［分断線を確定］か Enter キーで確定します。',
  /** 線を閉じられる点数（3 点）から。閉じ方も言うので、確定のほうは Enter キーだけを言って短くする。 */
  DrawCutClosable: 'Enter キーで確定します。最初の点の円をクリックすると、線が閉じます。',
  ChooseInheritor: '引き継ぎ先を選択し、確定してください。小さい方を囲んで表示しています。',
  EnterProperties: '新規地物のプロパティを入力してください。',
} as const;

/** 分割を断る理由の文（FR-115）。`split-geometry.ts` の `SPLIT_REJECT_MESSAGE` が引く。 */
export const SPLIT_REJECT_TEXT = {
  notTerminal: '集約地物は分割できません。末端地物を選択してください。',
  doesNotPierce: '分断線で対象面が 2 つに分割されていません。面の外から描き始めて、面を通り、面の外で描き終えてください。',
  tooFewVertices: '分割結果が 3 頂点未満になります。分断線を描き直してください。',
  tooThin: '分断線で幅がほとんどない片しか分けられません。幅のある片ができるように分断線を描き直してください。',
  invalidShape: '分割結果が不正な形状になります。分断線を描き直してください。',
  unresolvable: '対象面の形状を取得できませんでした。',
  worldCircling: '世界を一周する輪郭を持つ面情報の分割を計算できませんでした。分断線を描き直してください。',
  degenerateLine: '分断線の頂点が足りません。',
  selfIntersectingCut: '分断線が自己交差しています。交差しないように描き直してください。',
  chordOutsidePieces:
    '分断線の途中の区間が、分割後のいずれの面にも含まれませんでした。分断線を描き直してください。',
  chordEmptiesSide:
    '分断線の途中の区間で分割すると、片側に面が残りません。分断線を描き直してください。',
  // 長いのは分割してできた形の辺で、分断線の途中に点を打っても直らない。取れる次の手は「別の場所で切る」。
  longEdge:
    '切り口が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。別の位置で分割してください。',
  drawnLongEdge:
    '分断線の辺が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。途中に頂点を配置してください。',
  polesAdjacent:
    '北極の頂点と南極の頂点が隣り合い、極へ向かう経線が決まらないため、分割できません。北極と南極の間に頂点を配置してください。',
  // 片が面の両端を持ったままになる分割だけが当たる。開いた分断線で東西に分ける分割は当たらないので「この分断線では」と言う。
  // 次の手は、重なっている頂点の組を全部離すこと。どちらの頂点が掴まれるかは輪の並びで決まるので、動かす向きは言わない。
  ringRevisitsCoordinate:
    '面の東の端と西の端が同じ位置で重なっているため、この分断線では分割できません。頂点ツールで、重なっている頂点がなくなるように端の頂点をドラッグしてから、もう一度分割してください。',
} as const;

/** 世界を一周する輪郭を持つ面か、世界を一周する分断線での分割を断る文（`refusal-text.ts` が引く）。 */
export const CIRCLING_SPLIT_TEXT = {
  notDividedEndsAtPole:
    '分断線が極で終わっているため、対象面が 2 つに分割されていません。極を通り、別の海岸の外まで続く分断線を描いてください。',
  notDividedBetweenOutlines:
    '分断線で対象面が 2 つに分割されていません。面の外から描き始めて、面を通り、描き始めた側の外まで戻る分断線を描いてください。',
  // 世界の全部の面には、描き始める「面の外」が無い。
  notDividedWholeWorld:
    '分断線で対象面が 2 つに分割されていません。最初の点の円をクリックして分断線を閉じて、分割する範囲を囲んでください。',
  // 世界を一周する分断線は、線の北側と南側に分ける。
  noLandOnOneSide:
    '世界を一周する分断線の片側に対象面の土地がないため、分割できません。両側に土地が残る位置に分断線を描いてください。',
  // 普通の輪郭の面に、世界を一周して閉じる線を描いたとき。頂点を足しても分割できない。
  plainOutline:
    '対象面の輪郭が世界を一周していないため、世界を一周する分断線では分割できません。面の外から外まで分断線を描いてください。',
  openLineCirclesWorld:
    '分断線が世界を一周していますが、閉じていません。最初の点の円をクリックして分断線を閉じてください。',
} as const;

/**
 * The guide line for the current phase (FR-92). While drawing, the message
 * names how to confirm once the line can be confirmed (≥2, B594), and switches to the
 * 閉じる案内 once enough points are placed (≥3) so the固定円ヒント is surfaced only
 * when閉線 is actually possible (受け入れ基準3).
 */
export function knifeGuideText(state: KnifeState): string {
  switch (state.phase) {
    case KNIFE_PHASE.Inactive:
      return '';
    case KNIFE_PHASE.SelectingTarget:
      return KNIFE_GUIDE.SelectTarget;
    case KNIFE_PHASE.DrawingCut:
      if (state.line.kind === KNIFE_LINE_KIND.Closed) return KNIFE_GUIDE.DrawCutClosed;
      if (state.line.points.length < MIN_POINTS_TO_CUT) return KNIFE_GUIDE.DrawCutEmpty;
      return state.line.points.length >= MIN_POINTS_TO_CLOSE
        ? KNIFE_GUIDE.DrawCutClosable
        : KNIFE_GUIDE.DrawCutReady;
    case KNIFE_PHASE.ChoosingInheritor:
      return KNIFE_GUIDE.ChooseInheritor;
    case KNIFE_PHASE.EnteringProperties:
      return KNIFE_GUIDE.EnterProperties;
  }
}
