// 画面側の、ディレクトリに属さないファイル（`ring-hierarchy-gate.ts`・`consistency-overlap-detector.ts`・
// `consistency-interval-binding.ts`）の
// 利用者向けの文（文言の表、開発ガイド §5.99）。`RING_HIERARCHY_GATE_STRINGS` は
// `ring-hierarchy-gate.ts` に置いていた表を一字一句そのまま移したもので、元のファイルから
// 同じ名前で再び公開している。この表は何も読み込まない。

/** 画面に出す文（何が起きたか → なぜか → 次に何をするか。設計書 §H.5）。 */
export const RING_HIERARCHY_GATE_STRINGS = {
  /** 記録の中身が読めないとき（通常は起きない）の文。 */
  refused:
    '動かした形を確定しませんでした。穴・飛び地が外周や別の穴・飛び地と交わる形になるためです。交わらない位置まで動かしてください。',
  /** どの面のどの年の形か（「（「アルラーク国」の1500年の形）」）。 */
  where: (featureName: string, atLabel: string): string => `（「${featureName}」の${atLabel}の形）`,
  refusedMove: (phrase: string, where: string): string =>
    `動かした形を確定しませんでした。${phrase}形になるためです${where}。交わらない位置まで動かしてください。`,
  /** 面積が無い形への移動（B409）。交わりではないので、結びも面積の言い方にする。 */
  refusedMoveNoArea: (phrase: string, where: string): string =>
    `動かした形を確定しませんでした。${phrase}形になるためです${where}。面積が囲める位置まで動かしてください。`,
  refusedLineMove: (phrase: string, where: string): string =>
    `動かした形を確定しませんでした。${phrase}形になるためです${where}。隣の頂点と重ならない位置まで動かしてください。`,
  refusedDeleteOne: (phrase: string, where: string): string =>
    `この頂点を消すと${phrase}ので消せません${where}。頂点は消していません。`,
  refusedDeleteMany: (phrase: string, where: string): string =>
    `選んだ頂点を消すと${phrase}ので消せません${where}。頂点は消していません。`,
  /** 追加・分けるで作る形が壊れるとき（ふつうは、吸着した頂点が後の年に吸着先と一緒に動いた結果）。 */
  refusedCreate: (phrase: string, where: string): string =>
    `この形を確定しませんでした。${phrase}形になるためです${where}。その年に引いている頂点の位置を確かめて、形を変えてください。`,
  refusedInterval: (phrase: string, where: string): string =>
    `存続期間を変更しませんでした。${phrase}形になるためです${where}。競合する面の形を確かめてから、もう一度試してください。`,
  /**
   * 重なりの解決の画面で、選んだ残し方を当てた後の形が壊れているとき（B468）。残す地物の選び方を変えれば
   * 確定できることがあるので、「動かしてください」だけを言わない。
   */
  refusedInResolution: (phrase: string, where: string): string =>
    `この選び方では確定しませんでした。${phrase}形になるためです${where}。残す地物の選び方を変えるか、キャンセルして形を直してください。`,
} as const;

/** 輪郭の壊れ方ごとの言い方（「〜形になるためです」「〜ので」の〜の部分。`ring-hierarchy-gate.ts`）。 */
export const RING_BREAK_PHRASE_TEXT = {
  holesCross: '穴と穴が交わる',
  enclavesCross: '飛び地と飛び地が交わる',
  holeLeavesOuter: '穴が外周からはみ出す',
  enclaveLeavesHole: '穴の中の飛び地が穴からはみ出す',
  other: '穴・飛び地が外周や別の穴・飛び地と交わる',
  selfCross: '輪郭が自分自身と交わる',
  zeroLengthEdge: '輪郭に長さ 0 の辺ができる',
  noArea: '頂点が一直線に並んで輪郭の面積が無い',
  lineZeroLengthEdge: '線に長さ 0 の辺ができる',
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
  `共有している頂点を、先に${oldStart}で 1 つ古い記録の位置へ動かしてそろえてから、もう一度変えてください（共有の頂点は一緒に動きます）。そろえると${oldStart}の頂点の動きは無くなるので、必要なら、変えた後に${newStart}で動かし直してください。`;

/** その時刻に見つからない地物を呼ぶ語（「名前のない地物」。`consistency-overlap-detector.ts`）。 */
export const CONSISTENCY_BINDING_TEXT = {
  unknownFeatureWord: '地物',
  /**
   * 存続期間の編集で、存在するようになった年に共有頂点の座標が食い違うので断ったとき（B131）。
   * `subject` は存在する年を変えた地物、`other` は同じ頂点を別の位置で持っている地物、`year` はその年の表記。
   */
  intervalVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}が${year}にも存在するようにすると、${FEATURE_NAME_TEXT.quoted(other)}と共有している頂点の位置が食い違うので、変えませんでした。`,
  /**
   * 上と同じだが、食い違う頂点を引いているのが `subject` の下位領域 `part` のとき（集約地物の存続期間を
   * 変えた。B131 の審査 5）。何を断られたかは利用者が触った地物の名前で言い、どの下位領域かを添える。
   */
  intervalVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}が${year}にも存在するようにすると、下位領域${FEATURE_NAME_TEXT.quoted(part)}が${FEATURE_NAME_TEXT.quoted(other)}と共有している頂点の位置が食い違うので、変えませんでした。`,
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
    `${FEATURE_NAME_TEXT.quoted(subject)}の歴史の錨の開始を${newStart}へ動かすと、${year}に前の記録の形が続き、${sharedVertexOwners(part, other)}の位置が食い違うので、変えませんでした。${alignBeforeStartMove(newStart, oldStart)}`,
  /** 上と同じだが、`year` の形が、動かした歴史の錨（いまの開始は `oldStart`）の形に替わって食い違うとき。案内は上と同じ。 */
  startMoveOwnShapeDivergence: (
    subject: string, part: string | null, other: string, year: string, newStart: string, oldStart: string,
  ): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の歴史の錨の開始を${newStart}へ動かすと、${year}の形が${oldStart}の記録の形に替わり、${sharedVertexOwners(part, other)}の位置が食い違うので、変えませんでした。${alignBeforeStartMove(newStart, oldStart)}`,
  /**
   * 錨（ある年の記録）を消すのを、共有頂点が食い違うので断ったとき（バグ狩り 2026-11-08 の 2 回目 1-4）。
   * 存続期間を変えたときの文（「○年にも存在するようにすると」）とは言い方を分ける: 消すと、前の記録の形が
   * その年まで続く。消す錨の年と食い違う年は同じとは限らないので、食い違う年だけを言う。
   */
  anchorDeleteVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の記録を消すと、${year}に${FEATURE_NAME_TEXT.quoted(other)}と共有している頂点の位置が食い違うので、消しませんでした。共有している頂点を、先に${year}で前の記録の位置へ動かしてそろえてから、もう一度消してください（共有の頂点は一緒に動きます）。`,
  /** 上の文の、食い違う頂点を引いているのが `subject` の下位領域 `part` のとき。 */
  anchorDeleteVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}の記録を消すと、${year}に下位領域${FEATURE_NAME_TEXT.quoted(part)}が${FEATURE_NAME_TEXT.quoted(other)}と共有している頂点の位置が食い違うので、消しませんでした。共有している頂点を、先に${year}で前の記録の位置へ動かしてそろえてから、もう一度消してください（共有の頂点は一緒に動きます）。`,
  /**
   * 存続期間以外の確定（吸着など）で、後の年に共有頂点の座標が食い違うので断ったとき（B426）。
   * `subject` は編集した地物、`other` は同じ頂点を別の位置で持っている地物、`year` はその年の表記。
   */
  editVertexDivergence: (subject: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}のこの編集を確定すると、${year}に${FEATURE_NAME_TEXT.quoted(other)}と共有している頂点の位置が食い違うので、確定しませんでした。`,
  /** 上の文の、食い違う頂点を引いているのが `subject` の下位領域 `part` のとき。 */
  editVertexDivergenceOfPart: (subject: string, part: string, other: string, year: string): string =>
    `${FEATURE_NAME_TEXT.quoted(subject)}のこの編集を確定すると、${year}に下位領域${FEATURE_NAME_TEXT.quoted(part)}が${FEATURE_NAME_TEXT.quoted(other)}と共有している頂点の位置が食い違うので、確定しませんでした。`,
} as const;

/**
 * 所属変更・結ぶの確定の板が出す、**選んだ上位領域が後の年に居なくなる**予告（B146）。確定すると、
 * 親の不在中は読む側で最上位にする。複数の地物では後の所属が異なりうるので、親の再出現と
 * 所属の読み方を分けて言う（B395）。
 */
export const PARENT_ABSENCE_STRINGS = {
  /** 名前が空の上位領域の呼び方。 */
  unnamedParent: '名前のない上位領域',
  /** 所属変更では後の記録で別の所属を選んだ地物もいるため、親を指し続ける地物に限って言う。結ぶも同じ文を使う（B395）。 */
  parentEnds: (parentName: string, endLabel: string, reappearsLabel: string | null): string =>
    `${parentName.trim() === '' ? PARENT_ABSENCE_STRINGS.unnamedParent : `上位領域${FEATURE_NAME_TEXT.quoted(parentName)}`}は${endLabel}に終わるので、その年もこの上位領域を指す地物は、最上位になります` +
    (reappearsLabel === null ? '' : `。${reappearsLabel}に上位領域が再び現れます。その年もこの上位領域を指す地物は、その下位領域になります`),
} as const;

/** 内部の想定外の断りに付ける、開発者へ報告の案内（FR-117）。道具ごとに写しを持たない。 */
export const REPORT_HINT = 'お手数ですが開発者へ報告してください。';

/**
 * 内部の想定外の断りの文に、開発者へ報告の案内をちょうど 1 度だけ付ける（FR-115 / FR-117）。
 * 中核の文は案内を既に含むことがあるので、含んでいれば重ねない。追加の道具の写しだけが
 * この確かめを欠き、案内を二重に付けていたため、1 本に寄せた（開発ガイド §5.44）。
 */
export function withReportHint(message: string): string {
  return message.includes('開発者へ報告') ? message : `${message}\n${REPORT_HINT}`;
}
