// 画面側の、ディレクトリに属さないファイル（`ring-hierarchy-gate.ts`・`consistency-overlap-detector.ts`・
// `consistency-interval-binding.ts`）の
// 利用者向けの文（文言の表、開発ガイド §5.99）。`RING_HIERARCHY_GATE_STRINGS` は
// `ring-hierarchy-gate.ts` に置いていた表を一字一句そのまま移したもので、元のファイルから
// 同じ名前で再び公開している。共通の報告案内は中核側の表から引く。

import { REPORT_HINT } from '../domain/internal-error-messages';

/** 画面に出す文（何が起きたか → なぜか → 次に何をするか。設計書 §H.5）。 */
export const RING_HIERARCHY_GATE_STRINGS = {
  /** 記録の中身が読めないとき（通常は起きない）の文。 */
  refused:
    '穴または飛び地が外周や別の穴・飛び地と交わるため、変更を確定しませんでした。交わらない位置まで移動してください。',
  /** どの面のどの年の形か（「（「アルラーク国」の1500年の形）」）。 */
  where: (featureName: string, atLabel: string): string => `（「${featureName}」の${atLabel}の形）`,
  refusedMove: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。交わらない位置まで移動してください。`,
  /** 面積が無い形への移動（B409）。交わりではないので、結びも面積の言い方にする。 */
  refusedMoveNoArea: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。面積ができる位置まで移動してください。`,
  /** 世界を一周する輪が一周しなくなる移動。 */
  refusedMoveNotCircling: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。世界を一周する形のまま移動してください。`,
  /** 位置を変えても確定できるとは限らない移動（重なりか直轄領を計算できない形）。次にできることを言わない。 */
  refusedMoveAnywhere: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。`,
  refusedLineMove: (phrase: string, where: string): string =>
    `${phrase}ため、変更を確定しませんでした${where}。隣の頂点と重ならない位置まで移動してください。`,
  /**
   * 経度の差が 180 度以上の辺ができる移動（B626）。掴んでいない隣の地物の辺や、より新しい年の歴史の錨の形のことが
   * あるので、どの地物のどの年の形かを `where` で添える。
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
  /** 追加・分けるで作る形が壊れるとき（ふつうは、吸着した頂点が後の年に吸着先と一緒に動いた結果）。 */
  refusedCreate: (phrase: string, where: string): string =>
    `${phrase}ため、この形を確定しませんでした${where}。該当する年の頂点位置を確認し、形を修正してください。`,
  refusedInterval: (phrase: string, where: string): string =>
    `${phrase}ため、存続期間を変更しませんでした${where}。競合する面の形を確認してから、もう一度お試しください。`,
  /** 所属変更で組み立てた直轄領の形が壊れるとき。直すのは、上位領域にする面の形。 */
  refusedAffiliation: (phrase: string, where: string): string =>
    `${phrase}ため、所属を変更しませんでした${where}。上位領域にする面の頂点位置を確認し、形を修正してから、もう一度お試しください。`,
  /**
   * 重なりの解決の画面で、選んだ残し方を当てた後の形が壊れているとき（B468）。残す地物の選び方を変えれば
   * 確定できることがあるので、「動かしてください」だけを言わない。
   */
  refusedInResolution: (phrase: string, where: string): string =>
    `${phrase}ため、この選択では確定しませんでした${where}。残す地物の選び方を変更するか、キャンセルして形を修正してください。`,
} as const;

/** 輪郭の壊れ方ごとの言い方（「〜形になるためです」「〜ので」の〜の部分。`ring-hierarchy-gate.ts`）。 */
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

/** 名前のない地物を文の中で呼ぶ語（B142）。 */
const UNNAMED_FEATURE = '名前のない地物';

/**
 * **地物の名前を文へ差し込む形**（B142）。名前があれば「名前」とカギ括弧で囲み、空なら
 * カギ括弧を付けずに「名前のない地物」と呼ぶ。そのまま囲むと、名前のない地物で
 * 「「」を全部の年から消します」になる（実データで起きた）。呼び方は素性欄の見出し
 * （`PROPERTY_STRINGS.unnamedFeature`）と同じ語にする。空白だけの名前も空として扱う。
 */
export const FEATURE_NAME_TEXT = {
  unnamedFeature: UNNAMED_FEATURE,
  /** 集約地物と言い添える文で、名前が空のとき（「集約地物「北州」」の空の形）。 */
  unnamedAggregate: '名前のない集約地物',
  /** 「名前」か、名前が空なら `unnamed`（既定は「名前のない地物」）。 */
  quoted: (name: string, unnamed: string = UNNAMED_FEATURE): string =>
    name.trim() === '' ? unnamed : `「${name}」`,
} as const;

/** 「「B」と共有している頂点」。頂点を引いているのが下位領域 `part` なら、それも言う。 */
const sharedVertexOwners = (part: string | null, other: string): string =>
  `${part === null ? '' : `下位領域${FEATURE_NAME_TEXT.quoted(part)}が`}${FEATURE_NAME_TEXT.quoted(other)}と共有している頂点`;

/** 開始年の移動を共有頂点の食い違いで断る文の、案内。動かす歴史の錨のいまの開始 `oldStart` でそろえ、動かした先で動かし直す。 */
const alignBeforeStartMove = (newStart: string, oldStart: string): string =>
  `先に${oldStart}で、共有頂点を 1 つ古い記録の位置に合わせてから変更してください（共有頂点は一緒に移動します）。この操作で${oldStart}での移動は失われるため、必要であれば変更後に${newStart}で再度移動してください。`;

/** その時刻に見つからない地物を呼ぶ語（「名前のない地物」。`consistency-overlap-detector.ts`）。 */
export const CONSISTENCY_BINDING_TEXT = {
  unknownFeatureWord: '地物',
  /**
   * 存続期間の編集で、存在するようになった年に共有頂点の座標が食い違うので断ったとき（B131）。
   * `subject` は存在する年を変えた地物、`other` は同じ頂点を別の位置で持っている地物、`year` はその年の表記。
   */
  intervalVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}を${year}にも存在させると、${FEATURE_NAME_TEXT.quoted(other)}との共有頂点の位置が一致しなくなるため、変更しませんでした。`,
  /**
   * 上と同じだが、食い違う頂点を引いているのが `subject` の下位領域 `part` のとき（集約地物の存続期間を
   * 変えた。B131 の審査 5）。何を断られたかは利用者が触った地物の名前で言い、どの下位領域かを添える。
   */
  intervalVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}を${year}にも存在させると、下位領域${FEATURE_NAME_TEXT.quoted(part)}と${FEATURE_NAME_TEXT.quoted(other)}の共有頂点の位置が一致しなくなるため、変更しませんでした。`,
  /**
   * 開始年の移動を断ったとき、食い違う年に地物がもともと存在していた形（居なかった年へ広げた形は
   * {@link intervalVertexDivergence}）。動かした跡の `year` に、1 つ前の記録の形が続いて食い違う。そろえる年は、動かす
   * 歴史の錨のいまの開始 `oldStart` を言う。ほかの年でそろえると、その年に新しい歴史の錨ができ、またぐ移動になって
   * 断られる（FR-58）。そろえると `oldStart` の動きが消えるので、動かした先の `newStart` で動かし直すことまで言う。`part` は、食い違う頂点を引いているのが
   * `subject` の下位領域のときの、その名前。
   */
  startMovePreviousShapeDivergence: (
    subject: string, part: string | null, other: string, year: string, newStart: string, oldStart: string,
  ): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の歴史の錨の開始年を${newStart}へ変更すると、${year}に前の記録の形が適用され、${sharedVertexOwners(part, other)}の位置が一致しなくなるため、変更しませんでした。${alignBeforeStartMove(newStart, oldStart)}`,
  /** 上と同じだが、`year` の形が、動かした歴史の錨（いまの開始は `oldStart`）の形に替わって食い違うとき。案内は上と同じ。 */
  startMoveOwnShapeDivergence: (
    subject: string, part: string | null, other: string, year: string, newStart: string, oldStart: string,
  ): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の歴史の錨の開始年を${newStart}へ変更すると、${year}の形が${oldStart}の記録に置き換わり、${sharedVertexOwners(part, other)}の位置が一致しなくなるため、変更しませんでした。${alignBeforeStartMove(newStart, oldStart)}`,
  /**
   * 錨（ある年の記録）を消すのを、共有頂点が食い違うので断ったとき（バグ狩り 2026-11-08 の 2 回目 1-4）。
   * 存続期間を変えたときの文（「○年にも存在するようにすると」）とは言い方を分ける: 消すと、前の記録の形が
   * その年まで続く。消す錨の年と食い違う年は同じとは限らないので、食い違う年だけを言う。
   */
  anchorDeleteVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の記録を削除すると、${year}に${FEATURE_NAME_TEXT.quoted(other)}との共有頂点の位置が一致しなくなるため、削除しませんでした。先に${year}で共有頂点を前の記録の位置に合わせてから、もう一度削除してください（共有頂点は一緒に移動します）。`,
  /** 上の文の、食い違う頂点を引いているのが `subject` の下位領域 `part` のとき。 */
  anchorDeleteVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の記録を削除すると、${year}に下位領域${FEATURE_NAME_TEXT.quoted(part)}と${FEATURE_NAME_TEXT.quoted(other)}の共有頂点の位置が一致しなくなるため、削除しませんでした。先に${year}で共有頂点を前の記録の位置に合わせてから、もう一度削除してください（共有頂点は一緒に移動します）。`,
  /**
   * 存続期間以外の確定（吸着など）で、後の年に共有頂点の座標が食い違うので断ったとき（B426）。
   * `subject` は編集した地物、`other` は同じ頂点を別の位置で持っている地物、`year` はその年の表記。
   */
  editVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}のこの編集を確定すると、${year}に${FEATURE_NAME_TEXT.quoted(other)}との共有頂点の位置が一致しなくなるため、確定しませんでした。`,
  /** 上の文の、食い違う頂点を引いているのが `subject` の下位領域 `part` のとき。 */
  editVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}のこの編集を確定すると、${year}に下位領域${FEATURE_NAME_TEXT.quoted(part)}と${FEATURE_NAME_TEXT.quoted(other)}の共有頂点の位置が一致しなくなるため、確定しませんでした。`,
} as const;

/**
 * 所属変更・結ぶの確定の板が出す、**選んだ上位領域が後の年に居なくなる**予告（B146）。確定すると、
 * 親の不在中は読む側で最上位にする。複数の地物では後の所属が異なりうるので、親の再出現と
 * 所属の読み方を分けて言う（B395）。
 */
export const PARENT_ABSENCE_STRINGS = {
  /** 名前が空の上位領域の呼び方。 */
  unnamedParent: '名前のない上位領域',
  /** 2 つの予告を続けて言うときの区切り。 */
  sentenceSeparator: '。',
  parent: (name: string): string =>
    name.trim() === '' ? PARENT_ABSENCE_STRINGS.unnamedParent : `上位領域${FEATURE_NAME_TEXT.quoted(name)}`,
  /** 結合後の地物が、下位領域ごと終わる上位領域と同じ年に終わる（B730）。 */
  resultEndsWithParent: (parentName: string, year: string, returns: string | null): string =>
    `${PARENT_ABSENCE_STRINGS.parent(parentName)}が下位領域と一緒に終了するため、結合後の地物も${year}で終了します${returns === null ? '' : `（${returns}から再び存在します）`}`,
  /**
   * 所属変更では後の記録で別の所属を選んだ地物もいるため、親を指し続ける地物に限って言う。結ぶも同じ文を使う（B395）。
   * `that` は `label` の時点をもう一度指す言い方（`formatThatTime`）。
   */
  parentEnds: (
    parentName: string,
    from: { readonly label: string; readonly that: string },
    reappears: { readonly label: string; readonly that: string } | null,
    endsHere = true,
  ): string =>
    `${PARENT_ABSENCE_STRINGS.parent(parentName)}は${from.label}` +
    (endsHere ? 'で終了して存在しなくなるため、' : 'には存在しないため、') +
    `${from.that}も所属先にこの上位領域を指定している地物は最上位になります` +
    (reappears === null ? '' : `。${reappears.label}に上位領域が再び存在するため、${reappears.that}も所属先にこの上位領域を指定している地物はその下位領域になります`),
} as const;

/** 内部の想定外の断りに付ける、開発者へ報告の案内（FR-117）。道具ごとに写しを持たない。 */
export { REPORT_HINT };

/**
 * 内部の想定外の断りの文に、開発者へ報告の案内をちょうど 1 度だけ付ける（FR-115 / FR-117）。
 * 中核の文は案内を既に含むことがあるので、含んでいれば重ねない。追加の道具の写しだけが
 * この確かめを欠き、案内を二重に付けていたため、1 本に寄せた（開発ガイド §5.44）。
 */
export function withReportHint(message: string): string {
  return message.includes('開発者へ報告') ? message : `${message}\n${REPORT_HINT}`;
}
