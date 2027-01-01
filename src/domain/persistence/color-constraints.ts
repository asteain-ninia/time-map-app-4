// 保存と画面の確定で同じ色の検査を使う。DOM や描画器がない読込側でも動く。

import { color } from '@csstools/css-color-parser';
import { isTokenNode, parseComponentValue } from '@csstools/css-parser-algorithms';
import { isTokenIdent, tokenize, TokenType } from '@csstools/css-tokenizer';

/** 色選択器が返し、グリッドの不透明度などの計算でも使う 6 桁の RGB。 */
export function isRgbHexColor(value: unknown): boolean {
  return typeof value === 'string' && value.length === 7 && /^#[0-9a-f]{6}$/i.test(value);
}

// CSS の単独の色のうち、値が表示環境で定まるので数値の色に直せないもの。
// 書き置くのは元の文字列であり、読込側の表示環境で色を決め直すのではない。
const contextualColors = new Set([
  'currentcolor', 'accentcolor', 'accentcolortext', 'activetext', 'buttonborder',
  'buttonface', 'buttontext', 'canvas', 'canvastext', 'field', 'fieldtext',
  'graytext', 'highlight', 'highlighttext', 'linktext', 'mark', 'marktext',
  'selecteditem', 'selecteditemtext', 'visitedtext',
]);

/** 色を 1 つだけ指定する文字列か（面の境界色は文字入力）。CSS 変数は Canvas の色には使えない。 */
export function isPaintColor(value: string): boolean {
  // 部分一致や無効な色を既定色に置き換える検査は行わない。多くの記録は選択器からの値。
  if (isRgbHexColor(value)) return true;
  try {
    let malformed = false;
    const onParseError = (): void => { malformed = true; };
    const tokens = tokenize({ css: value }, { onParseError }).filter((t) => t[0] !== TokenType.Comment);
    // CSS の空白を前後だけ除き、末尾の EOF は構文解析器へ渡す。
    const eof = tokens.pop();
    let first = 0;
    let last = tokens.length;
    while (first < last && tokens[first]?.[0] === TokenType.Whitespace) first += 1;
    while (last > first && tokens[last - 1]?.[0] === TokenType.Whitespace) last -= 1;
    if (eof === undefined || first === last) return false;
    const node = parseComponentValue([...tokens.slice(first, last), eof], { onParseError });
    if (malformed || node === undefined) return false;
    if (isTokenNode(node) && isTokenIdent(node.value) && contextualColors.has(node.value[4].value.toLowerCase())) {
      return true;
    }
    const parsed = color(node);
    // 数値化されない alpha（var(--alpha) など）は色が決まらない。
    return parsed !== false && typeof parsed.alpha === 'number';
  } catch {
    // 外部の文字列から構文解析器の例外を読込処理へ漏らさない。
    return false;
  }
}
