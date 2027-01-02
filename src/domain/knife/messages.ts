// ナイフツールの文。

import { KNIFE_PHASE, type KnifeState } from './session';
import { KNIFE_LINE_KIND, MIN_POINTS_TO_CLOSE, MIN_POINTS_TO_CUT } from './knife-line';

/**
 * 断りの文に入れる、操作の名前（「〜ので、分割を確定しませんでした。」）。
 * `ui/shell/command-result-strings.ts` の `COMMAND_LABEL_TEXT.split` と同じ語にする。
 */
export const MSG_SPLIT_OPERATION_NAME = '分割';

export const KNIFE_GUIDE = {
  SelectTarget: '分割する末端地物を選択してください。',
  DrawCutEmpty: '末端地物を分割する分断線を描いてください。',
  // ［一周の輪郭にする］が並ぶ幅 1280px の画面でも、オプションバーの 1 行に収まる長さにする（文字
  // 12px で 311px）。
  /** 確定できる点数（2 点）になったとき。 */
  DrawCutReady: '点を追加するか、Enter キーで確定します。',
  DrawCutClosed: '［分断線を確定］か Enter キーで確定します。',
  /** 閉じ方も言うので、確定のほうは短くする。 */
  DrawCutClosable: 'Enter キーで確定します。最初の点の円をクリックすると、線が閉じます。',
  ChooseInheritor: '元の地物の情報を引き継ぐ側を選択し、確定してください。小さい方を囲んで表示しています。',
  EnterProperties: '新しい地物のプロパティを入力してください。',
} as const;

/** 分割を断る理由の文。 */
export const SPLIT_REJECT_TEXT = {
  notTerminal: '集約地物は分割できません。末端地物を選択してください。',
  doesNotPierce: '分断線で面が 2 つに分かれていません。面の外から中を通って外へ引くか、飛び地を分けるときは最初の点の円をクリックして囲んでください。',
  tooFewVertices: '分割結果の頂点が 3 つ未満になります。分断線を描き直してください。',
  tooThin: '分けられる部分が細すぎます。もっと幅が残るように分断線を描き直してください。',
  invalidShape: '分割結果が不正な形状になります。分断線を描き直してください。',
  unresolvable: '対象の末端地物の形状を取得できませんでした。',
  worldCircling: '世界を一周する輪郭を持つ面情報の分割を計算できませんでした。分断線を描き直してください。',
  degenerateLine: '分断線の頂点が足りません。点を追加するか、分断線を描き直してください。点を追加するか、分断線を描き直してください。',
  selfIntersectingCut: '分断線が自分自身と交わっています。交わらないように描き直してください。',
  chordOutsidePieces:
    '分断線の途中の区間が、分割後のいずれの面にも含まれませんでした。分断線を描き直してください。',
  chordEmptiesSide:
    '分断線の途中の区間で分割すると、片側に面が残りません。分断線を描き直してください。',
  // 長いのは、分けてできた形の辺なので、分断線に点を足しても直らない。別の場所で切るしかない。
  longEdge:
    '切り口が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。別の位置で分割してください。',
  drawnLongEdge:
    '分断線の辺が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。途中に頂点を配置してください。',
  polesAdjacent:
    '北極の頂点と南極の頂点が隣り合い、極へ向かう経線が決まらないため、分割できません。北極と南極の間に頂点を配置してください。',
} as const;

/** 世界を一周する面か、世界を一周する分断線での分割を断る文。 */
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
    '対象面の輪郭が世界を一周していないため、世界を一周する分断線では分割できません。面の外から中を通って外まで分断線を描いてください。',
  openLineCirclesWorld:
    '分断線が世界を一周していますが、閉じていません。最初の点の円をクリックして分断線を閉じてください。',
} as const;

/**
 * いまの状態の案内文。線を描いている間は、確定できる 2 点からは確定の仕方を、閉じられる 3 点からは
 * 閉じ方も表示する。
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
