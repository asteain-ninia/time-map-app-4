// 保存前の知らせ・画面の確認・地物の呼び名が使う、共通の文言表。ほかのモジュールは読み込まない。

/** 名前のない地物を文の中で呼ぶ語。 */
const UNNAMED_FEATURE = '名前のない地物';

/**
 * 地物の名前を文へ入れる形。名前があればカギ括弧で囲み、空（空白だけも含む）なら括弧を付けずに
 * 「名前のない地物」と呼ぶ。右サイドバーの見出し（`PROPERTY_STRINGS.unnamedFeature`）と同じ
 * 語にする。
 */
export const FEATURE_NAME_TEXT = {
  unnamedFeature: UNNAMED_FEATURE,
  /** 集約地物と言い添える文で、名前が空のとき（「集約地物「北州」」の空の形）。 */
  unnamedAggregate: '名前のない集約地物',
  /** 「名前」か、名前が空なら `unnamed`（既定は「名前のない地物」）。 */
  quoted: (name: string, unnamed: string = UNNAMED_FEATURE): string =>
    name.trim() === '' ? unnamed : `「${name}」`,
} as const;

/** 呼び名の種別。面と集約地物は「地物」にそろえ、点・線の呼び方は変えない。 */
export const PARTICIPANT_KIND_TEXT = {
  kindPoint: '点',
  kindLine: '線',
  kindLeaf: '地物',
  kindAggregate: '地物',
  unknownKind: '地物',
} as const;

const unnamedForKind = (kindWord: string): string =>
  kindWord === PARTICIPANT_KIND_TEXT.kindPoint || kindWord === PARTICIPANT_KIND_TEXT.kindLine
    ? `名前のない${kindWord}`
    : FEATURE_NAME_TEXT.unnamedFeature;

/** 重なり解決・読み込み修復で使う地物の呼び名。 */
export const PARTICIPANT_NAME_STRINGS = {
  unnamedWithYear: (kindWord: string, createdLabel: string): string =>
    `${unnamedForKind(kindWord)}（${createdLabel}に作成）`,
  unnamed: unnamedForKind,
  namedWithYear: (name: string, createdLabel: string): string => `${name}（${createdLabel}に作成）`,
} as const;
