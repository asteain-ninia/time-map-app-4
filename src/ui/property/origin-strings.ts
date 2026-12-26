// 右サイドバーの、分割・穴あけ・合体（結合）のつながりの文（B731）。`names` は「」で囲んだ名前をつないだもの。

/** 選んだ地物が、ほかの地物からできたとき。`names` は元の地物。 */
const RESULT = {
  split: (year: string, names: string): string => `${year}に${names}から分割`,
  drill: (year: string, names: string): string => `${year}に${names}に穴をあけて作成`,
  merge: (year: string, names: string): string => `${year}に${names}を結合`,
} as const;

/** 選んだ地物を元に、ほかの地物ができたとき。`names` はできた地物。 */
const SOURCE = {
  split: (year: string, names: string): string => `${year}に分割して${names}を作成`,
  drill: (year: string, names: string): string => `${year}に穴をあけて${names}を作成`,
  merge: (year: string, names: string): string => `${year}に結合して${names}を作成`,
} as const;

export const ORIGIN_STRINGS = {
  phrase: { result: RESULT, source: SOURCE },
  /** 2 つは「「A」と「B」」、3 つからは「「A」、「B」、「C」」。 */
  joinTwo: 'と',
  joinMany: '、',
  /** 4 行目からを畳んだときの見出し。 */
  more: (count: string): string => `ほか ${count} 件`,
} as const;
