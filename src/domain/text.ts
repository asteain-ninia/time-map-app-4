// 幅の無い文字の扱い。`\s` には一致しないので、残すと、見える文字の無い名前を、名前があると
// 誤判定してしまう。表示名の判定と検索で使う。

/**
 * 取り除く文字。U+200B〜U+200F（幅の無い空白・結合の制御・文字の向き）、U+2060（単語の結合）、
 * U+FEFF（BOM）。
 */
const INVISIBLE_RE = /[\u200B-\u200F\u2060\uFEFF]/g;

/** 幅の無い文字を取り除く。 */
export function stripInvisible(input: string): string {
  return input.replace(INVISIBLE_RE, '');
}

/** 幅の無い文字を取り除いてから、前後の空白を落とす。見える文字が無ければ空になる。 */
export function stripInvisibleThenTrim(input: string): string {
  return stripInvisible(input).trim();
}

