// src/ui 直下のファイルが使う、利用者向けの文の表。

import { REPORT_HINT } from '../domain/internal-error-messages';
import { FEATURE_NAME_TEXT } from '../domain/feature-name-strings';

export { FEATURE_NAME_TEXT } from '../domain/feature-name-strings';

export const RING_HIERARCHY_GATE_STRINGS = {
  /** 記録の中身が読めないとき（通常は起きない）の文。 */
  refused:
    '穴または飛び地が外周や別の穴・飛び地と交わるため、変更を確定しませんでした。交わらない位置まで移動してください。',
  /** どの面のどの年の形か（「（「アルラーク国」の1500年の形）」）。 */
  where: (featureName: string, atLabel: string): string => `（「${featureName}」の${atLabel}の形）`,
  refusedMove: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。交わらない位置まで移動してください。`,
  /** 面積が無い形への移動。交わりではないので、結びの文言も面積に関する表現にする。 */
  refusedMoveNoArea: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。面積ができる位置まで移動してください。`,
  /** 世界を一周する輪が一周しなくなる移動。 */
  refusedMoveNotCircling: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。世界を一周する形のまま移動してください。`,
  /**
   * 位置を変えても確定できるとは限らない移動（重なりか直轄領を計算できない形）。
   * 「動かしてください」とは案内しない。
   */
  refusedMoveAnywhere: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。`,
  refusedLineMove: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。隣の頂点と重ならない位置まで移動してください。`,
  /**
   * 経度の差が 180 度以上の辺ができる移動。隣の地物の辺や、より新しい年の形のことがあるので、
   * どの地物のどの年の形かを `where` で添える。
   */
  refusedMoveLongEdge: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。移動距離を小さくしてください。`,
  refusedDeleteOne: (phrase: string, where: string): string =>
    `この頂点を削除すると${phrase}ため、削除できません${where}。頂点は削除されていません。`,
  refusedDeleteMany: (phrase: string, where: string): string =>
    `選択した頂点を削除すると${phrase}ため、削除できません${where}。頂点は削除されていません。`,
  /** 北極の点と南極の点が隣り合うとき。 */
  refusedPolesAdjacent: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。北極と南極の間の辺に頂点を追加してから、もう一度操作してください。`,
  /** 極の点だけを動かすか削除したとき。 */
  refusedPoleUnchanged: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。形を変えるには、隣の頂点を移動または削除してください。`,
  /** 追加や分割で作る形が壊れるとき（通常は、吸着した頂点がより新しい年に吸着先と一緒に動いた結果）。 */
  refusedCreate: (phrase: string, where: string): string =>
    `${phrase}ため、この形を確定しませんでした${where}。該当する年の頂点位置を確認し、形を修正してください。`,
  refusedInterval: (phrase: string, where: string): string =>
    `${phrase}ため、存続期間を変更しませんでした${where}。競合する面の形を確認してから、もう一度お試しください。`,
  /** 所属変更で組み立てた直轄領の形が壊れるとき。直すのは、上位領域にする面の形。 */
  refusedAffiliation: (phrase: string, where: string): string =>
    `${phrase}ため、所属を変更しませんでした${where}。上位領域にする面の頂点位置を確認し、形を修正してから、もう一度お試しください。`,
  /**
   * 重なりの解決で、選んだ残し方を適用した後の形が壊れるとき。残す地物の選び方を変えれば
   * 確定できることがあるので、それも案内する。
   */
  refusedInResolution: (phrase: string, where: string): string =>
    `${phrase}ため、この選択では確定しませんでした${where}。残す地物の選び方を変更するか、キャンセルして形を修正してください。`,
} as const;

/** 輪郭の壊れ方の言い方（「〜形になるためです」「〜ので」の〜の部分）。 */
export const RING_BREAK_PHRASE_TEXT = {
  holesCross: '穴と穴が交わる',
  enclavesCross: '飛び地と飛び地が交わる',
  holeLeavesOuter: '穴が外周からはみ出す',
  enclaveLeavesHole: '穴の中の飛び地が穴からはみ出す',
  other: '穴・飛び地が外周や別の穴・飛び地と交わる',
  selfCross: '輪郭が自分自身と交わる',
  reversed: '輪郭の向きが逆になる',
  zeroLengthEdge: '輪郭に長さ 0 の辺ができる',
  noArea: '頂点が一直線に並んで輪郭の面積がない',
  lineZeroLengthEdge: '線に長さ 0 の辺ができる',
  longEdge: '経度の差が 180 度以上の辺ができる',
  vertexRevisit: '輪郭が同じ頂点を 2 回通る',
  notCircling: '世界を一周する輪郭が、世界を一周しなくなる',
  circlingOverlap: '世界を一周する輪郭を持つ面情報との重なりを計算できない',
  circlingDirectDomain: '世界を一周する輪郭を持つ面情報が関わり、直轄領を計算できない',
  polesAdjacent: '北極の頂点と南極の頂点が隣り合い、極へ向かう経線が決まらない',
  poleUnchanged: '北極・南極の頂点の位置は隣の頂点の経度で決まる',
} as const;

/** 「「B」と共有している頂点」。頂点を引いているのが下位領域 `part` なら、それも示す。 */
const sharedVertexOwners = (part: string | null, other: string): string =>
  `${part === null ? '' : `下位領域${FEATURE_NAME_TEXT.quoted(part)}が`}${FEATURE_NAME_TEXT.quoted(other)}と共有している頂点`;

/**
 * 開始年の移動を、共有頂点の食い違いで断る文の案内。現在の開始年 `oldStart` でそろえてから、移動し
 * 直してもらう。
 */
const alignBeforeStartMove = (newStart: string, oldStart: string): string =>
  `先に${oldStart}で、共有頂点を 1 つ古い記録の位置に合わせてから変更してください（共有頂点は一緒に移動します）。位置を合わせると${oldStart}での移動は失われるため、必要であれば変更後に${newStart}で再度移動してください。`;

/** 共有頂点の食い違いで断る文と、見つからない地物の呼び方。 */
export const CONSISTENCY_BINDING_TEXT = {
  unknownFeatureWord: '地物',
  /**
   * 存続期間の編集で、存在するようになる年に共有頂点の位置が食い違うので断ったとき。`subject` は
   * 存続期間を変えた地物、`other` は同じ頂点を別の位置に持つ地物、`year` はその年の表記。
   */
  intervalVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}を${year}にも存在させると、${FEATURE_NAME_TEXT.quoted(other)}との共有頂点の位置が一致しなくなるため、変更しませんでした。先に${year}で${FEATURE_NAME_TEXT.quoted(other)}の共有頂点を${FEATURE_NAME_TEXT.quoted(subject)}の記録の位置に合わせてから、もう一度変更してください。`,
  /** 上と同じだが、頂点を引いているのが `subject` の下位領域 `part` のとき。 */
  intervalVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}を${year}にも存在させると、下位領域${FEATURE_NAME_TEXT.quoted(part)}と${FEATURE_NAME_TEXT.quoted(other)}の共有頂点の位置が一致しなくなるため、変更しませんでした。先に${year}で${FEATURE_NAME_TEXT.quoted(other)}の共有頂点を${FEATURE_NAME_TEXT.quoted(part)}の記録の位置に合わせてから、もう一度変更してください。`,
  /**
   * 開始年の移動を断ったときの文で、`year` に 1 つ古い記録の形が続いて食い違う場合。
   * 存在しなかった年へ広げた場合は {@link intervalVertexDivergence}。
   *
   * そろえる年は、動かす錨のいまの開始 `oldStart` を案内する。ほかの年でそろえると、
   * その年に新しい錨ができ、錨をまたぐ移動になって断られる。そろえると `oldStart` での移動は
   * 消えるので、`newStart` で動かし直すことまで言う。`part` は、頂点を引いているのが
   * `subject` の下位領域のときの名前。
   */
  startMovePreviousShapeDivergence: (
    subject: string, part: string | null, other: string, year: string, newStart: string, oldStart: string,
  ): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の歴史の錨の開始年を${newStart}へ変更すると、${year}に 1 つ古い記録の形が適用され、${sharedVertexOwners(part, other)}の位置が一致しなくなるため、変更しませんでした。${alignBeforeStartMove(newStart, oldStart)}`,
  /** 上と同じだが、`year` の形が、動かした錨の形に替わって食い違う場合。 */
  startMoveOwnShapeDivergence: (
    subject: string, part: string | null, other: string, year: string, newStart: string, oldStart: string,
  ): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の歴史の錨の開始年を${newStart}へ変更すると、${year}の形が${oldStart}の記録に置き換わり、${sharedVertexOwners(part, other)}の位置が一致しなくなるため、変更しませんでした。${alignBeforeStartMove(newStart, oldStart)}`,
  /**
   * 歴史の錨の削除を、共有頂点の食い違いで断ったとき。消すと 1 つ古い記録の形がその年まで続く。消す
   * 錨の年と食い違う年は同じとは限らないので、食い違う年だけを表示する。
   */
  anchorDeleteVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の記録を削除すると、${year}に${FEATURE_NAME_TEXT.quoted(other)}との共有頂点の位置が一致しなくなるため、削除しませんでした。先に${year}で共有頂点を 1 つ古い記録の位置に合わせてから、もう一度削除してください（共有頂点は一緒に移動します）。`,
  /** 上と同じだが、頂点を引いているのが `subject` の下位領域 `part` のとき。 */
  anchorDeleteVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の記録を削除すると、${year}に下位領域${FEATURE_NAME_TEXT.quoted(part)}と${FEATURE_NAME_TEXT.quoted(other)}の共有頂点の位置が一致しなくなるため、削除しませんでした。先に${year}で共有頂点を 1 つ古い記録の位置に合わせてから、もう一度削除してください（共有頂点は一緒に移動します）。`,
  /**
   * 存続期間以外の確定（吸着など）を、より新しい年の共有頂点の食い違いで断ったとき。引数は
   * {@link intervalVertexDivergence} と同じで、`subject` は編集した地物。
   */
  editVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}のこの編集を確定すると、${year}に${FEATURE_NAME_TEXT.quoted(other)}との共有頂点の位置が一致しなくなるため、確定しませんでした。`,
  /** 上と同じだが、頂点を引いているのが `subject` の下位領域 `part` のとき。 */
  editVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}のこの編集を確定すると、${year}に下位領域${FEATURE_NAME_TEXT.quoted(part)}と${FEATURE_NAME_TEXT.quoted(other)}の共有頂点の位置が一致しなくなるため、確定しませんでした。`,
} as const;

/**
 * 選んだ上位領域が、より新しい年に存在しなくなることの予告（所属変更と結合のパネル）。上位領域が
 * 存在しない間、地物は最上位になる。複数の地物では、より新しい年の所属が違うことがあるので、
 * 上位領域が再び存在することと、所属がどうなるかを分けて表示する。
 */
export const PARENT_ABSENCE_STRINGS = {
  /** 名前が空の上位領域の呼び方。 */
  unnamedParent: '名前のない上位領域',
  /**
   * より新しい記録で別の所属になる地物もあるので、この上位領域を指し続ける地物に限って説明する。
   * `that` は `label` の時点をもう一度指す言い方。
   */
  parentEnds: (
    parentName: string,
    from: { readonly label: string; readonly that: string },
    reappears: { readonly label: string; readonly that: string } | null,
    endsHere = true,
  ): string =>
    `${parentName.trim() === '' ? PARENT_ABSENCE_STRINGS.unnamedParent : `上位領域${FEATURE_NAME_TEXT.quoted(parentName)}`}は${from.label}` +
    (endsHere ? 'で終了して存在しなくなるため、' : 'には存在しないため、') +
    `${from.that}もこの上位領域を所属先に指定している地物は最上位になります` +
    (reappears === null ? '' : `。${reappears.label}に上位領域が再び存在するため、${reappears.that}も所属先にこの上位領域を指定している地物はその下位領域になります`),
} as const;

/** 内部の想定外の断りに付ける、開発者への報告の案内（FR-117）。ツールごとに複製を持たない。 */
export { REPORT_HINT };

/**
 * 内部の想定外の断りに、報告の案内をちょうど 1 度だけ付ける。元の文に案内が入っていれば
 * 重複させない。
 */
export function withReportHint(message: string): string {
  return message.includes('開発者へ報告') ? message : `${message}\n${REPORT_HINT}`;
}
