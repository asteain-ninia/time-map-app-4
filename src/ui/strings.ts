// 画面側の、ディレクトリに属さないファイル（`ring-hierarchy-gate.ts`・`consistency-binding.ts`）の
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
  refusedDeleteOne: (phrase: string, where: string): string =>
    `この頂点を消すと${phrase}ので消せません${where}。頂点は消していません。`,
  refusedDeleteMany: (phrase: string, where: string): string =>
    `選んだ頂点を消すと${phrase}ので消せません${where}。頂点は消していません。`,
  /** 追加・分けるで作る形が壊れるとき（ふつうは、吸着した頂点が後の年に吸着先と一緒に動いた結果）。 */
  refusedCreate: (phrase: string, where: string): string =>
    `この形を確定しませんでした。${phrase}形になるためです${where}。その年に引いている頂点の位置を確かめて、形を変えてください。`,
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

/** その時刻に見つからない地物を呼ぶ語（「名前のない地物」。`consistency-binding.ts`）。 */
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
   * 競合解決で下位領域を削ると、集約地物 `aggregate` の下位領域どうしのあいだに `year` から隙間ができるので
   * 断ったとき（B348。集約地物は内部に隙間を作らない、FR-39）。読み込みの検査の文（「下位領域どうしのあいだに
   * 隙間があります。」）と同じ言い方にする。
   */
  trimAggregateGap: (aggregate: string, year: string): string =>
    `この解決で${FEATURE_NAME_TEXT.quoted(aggregate, FEATURE_NAME_TEXT.unnamedAggregate)}の下位領域を削ると、${year}から下位領域どうしのあいだに隙間ができるので、確定しませんでした。`,
} as const;

/**
 * 所属変更・結ぶの確定の板が出す、**選んだ上位領域が後の年に居なくなる**予告（B146）。確定すると、
 * 親が居ない年だけ所属を外して最上位にし、再び現れた年から元の所属に戻る。「○年に終わったことに
 * する」の板が下位領域について言う文（`endHereImpactPromoted`・`endHereImpactReappears`）に揃える。
 */
export const PARENT_ABSENCE_STRINGS = {
  /** 名前が空の上位領域の呼び方。 */
  unnamedParent: '名前のない上位領域',
  /** 「上位領域「○○」は○年に終わるので、その年から最上位になります（○年に再び現れ、…）」。 */
  parentEnds: (parentName: string, endLabel: string, reappearsLabel: string | null): string =>
    `${parentName.trim() === '' ? PARENT_ABSENCE_STRINGS.unnamedParent : `上位領域${FEATURE_NAME_TEXT.quoted(parentName)}`}は${endLabel}に終わるので、その年から最上位になります` +
    (reappearsLabel === null ? '' : `（${reappearsLabel}に再び現れ、その年から元の所属に戻ります）`),
} as const;
