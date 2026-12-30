// 地図に書く名前の、字の幅と、行を折り返す位置を決める純粋関数。

/** 折り返した行の間隔（字の大きさに対する比）。 */
export const LINE_PITCH = 1.2;

/** 半角文字・中黒・かっこの幅（字の大きさに対する比）。中黒とかっこは、字の周りの空きが広い。 */
const NARROW_WIDTH = 0.6;
/** この文字コードより小さい文字は、半角とみなす。 */
const FIRST_WIDE_CODE_POINT = 0x2000;

const GLYPHS = new Intl.Segmenter('ja', { granularity: 'grapheme' });

/** 空の名前か、空白（半角・全角・幅の無い空白）だけの名前か。 */
export function isBlankName(name: string): boolean {
  return /^[\s\p{Default_Ignorable_Code_Point}]*$/u.test(name);
}

/** 見た目の 1 字ごとに分ける。結合文字・異体字セレクタ・国旗・つないだ絵文字を途中で切らない。 */
export function splitGlyphs(text: string): string[] {
  return Array.from(GLYPHS.segment(text), (part) => part.segment);
}

/** 1 字の幅（字の大きさに対する比）。 */
export function glyphWidth(glyph: string): number {
  // 数字などに付けて絵文字にする記号。
  if (/[\uFE0F\u20E3]/u.test(glyph)) return 1;
  return glyph.codePointAt(0)! < FIRST_WIDE_CODE_POINT || /[・（）]/u.test(glyph) ? NARROW_WIDTH : 1;
}

/** 名前の幅（字の大きさに対する比）。 */
export function textWidth(text: string): number {
  let width = 0;
  for (const glyph of splitGlyphs(text)) width += glyphWidth(glyph);
  return width;
}

/** かっこは字の片側に寄って描かれるので、進む向きにずらして幅のまん中に置く（字の大きさに対する比）。 */
export function glyphShift(glyph: string): number {
  if (/（/u.test(glyph)) return -0.2;
  if (/）/u.test(glyph)) return 0.2;
  return 0;
}

/** 漢字が続く名前で、前で切ってよい語。 */
const TAIL_WORDS =
  /共和国|合議国|同君王国|君主国|首領国|諸侯領国|侯領国|都市国|小帝国|大公国|諸島国|連合王国|王国|帝国|連邦|自由州|自由都市|不明国|候家領|保護領|部族領|紛争地帯|非武装地帯|諸国|臨時|摂政|政府|領域|海域/gu;

type GlyphClass = 'katakana' | 'hiragana' | 'kanji' | 'opening' | 'other';

function glyphClass(glyph: string): GlyphClass {
  if (/[ァ-ヺー]/u.test(glyph)) return 'katakana';
  if (/[ぁ-ゟ]/u.test(glyph)) return 'hiragana';
  if (/[一-鿿々]/u.test(glyph)) return 'kanji';
  if (/[（(]/u.test(glyph)) return 'opening';
  return 'other';
}

/** 切ってよい位置（その字の前で切る）。語の途中では切らない。 */
function breakPositions(name: string, glyphs: readonly string[]): readonly number[] {
  const starts = new Set([...name.matchAll(TAIL_WORDS)].map((m) => m.index));
  const tailStarts = new Set<number>();
  let offset = 0;
  for (const [i, glyph] of glyphs.entries()) {
    if (starts.has(offset)) tailStarts.add(i);
    offset += glyph.length;
  }
  const canBreakBefore = (at: number): boolean => {
    const before = glyphs[at - 1]!;
    const from = glyphClass(before);
    const to = glyphClass(glyphs[at]!);
    if (from === 'opening') return false;
    if (to === 'opening' || /[・\- ]/u.test(before)) return true;
    if (to === 'other' || to === 'hiragana' || from === 'other') return false;
    if (from !== to) return true;
    return to === 'kanji' && tailStarts.has(at);
  };
  return glyphs.map((_, i) => i).filter((i) => i > 0 && canBreakBefore(i));
}

/** 折り返すのに要る字数。これより短い名前は 1 行で書く。 */
const TWO_LINE_MIN_GLYPHS = 8;
const THREE_LINE_MIN_GLYPHS = 12;
/** 行の数ごとに試す切り方の数。 */
const SPLITS_PER_LINE_COUNT = 3;
/** 3 行に分けるときに、1 か所ごとに試す切れ目の数。行の長さがそろう位置に近いものから選ぶ。 */
const BREAKS_PER_CUT = 24;

/**
 * 長い名前の折り返し方。いちばん長い行が短い順に、行の数ごとに 3 通りまで返す。
 * 土地に合わせるときは 1 字だけの行は作らない。短い名前と、切ってよい位置の無い名前は空。
 * 一定の大きさで幅を超えたときは、語の切れ目がなくても字の境で 2 行にする。
 */
export function wrapName(name: string, mode: 'fit' | 'fixed' = 'fit'): readonly (readonly string[])[] {
  const glyphs = splitGlyphs(name);
  if (glyphs.length < (mode === 'fixed' ? 2 : TWO_LINE_MIN_GLYPHS)) return [];
  const count = glyphs.length;
  // 先頭からの幅。足し算の端数で順番が変わらないよう、1 字の 10 分の 1 を単位にした整数で持つ。
  const widthTo = [0];
  for (const glyph of glyphs) widthTo.push(widthTo.at(-1)! + Math.round(10 * glyphWidth(glyph)));
  const total = widthTo[count]!;
  const breaks = breakPositions(name, glyphs).filter((at) => at >= 2 && at <= count - 2);

  const best = (cuts: readonly (readonly number[])[]): string[][] =>
    cuts
      .map((cut) => {
        const ends = [0, ...cut, count];
        return { ends, widest: Math.max(...ends.slice(1).map((end, i) => widthTo[end]! - widthTo[ends[i]!]!)) };
      })
      .sort((a, b) => a.widest - b.widest)
      .slice(0, SPLITS_PER_LINE_COUNT)
      .map(({ ends }) => ends.slice(1).map((end, i) => glyphs.slice(ends[i], end).join('')));
  const near = (width: number): number[] =>
    [...breaks]
      .sort((a, b) => Math.abs(widthTo[a]! - width) - Math.abs(widthTo[b]! - width))
      .slice(0, BREAKS_PER_CUT)
      .sort((a, b) => a - b);

  if (mode === 'fixed' && breaks.length === 0) {
    for (let i = 1; i < count; i++) breaks.push(i);
  }
  const two = best(breaks.map((at) => [at]));
  if (mode === 'fixed' || count < THREE_LINE_MIN_GLYPHS) return two;
  const seconds = near((2 * total) / 3);
  const pairs = near(total / 3).flatMap((a) => seconds.filter((b) => b >= a + 2).map((b) => [a, b]));
  return [...two, ...best(pairs)];
}

/** 縦書きの 1 ますずつに分ける。英数字は 2 字まで横に並べて 1 ますに入れる。 */
export function verticalCells(name: string): readonly string[] {
  const cells: string[] = [];
  for (const glyph of splitGlyphs(name)) {
    if (/^[0-9A-Za-z]$/u.test(glyph) && /^[0-9A-Za-z]$/u.test(cells.at(-1) ?? '')) cells.push(cells.pop()! + glyph);
    else cells.push(glyph);
  }
  return cells;
}
