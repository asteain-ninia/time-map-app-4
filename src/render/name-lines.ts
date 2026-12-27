// 地図に大きく書く名前の、字の幅と、行を折り返す位置を決める純粋関数。

/** 半角文字・中黒・かっこの幅（字の大きさに対する比）。中黒とかっこは、字の周りの空きが広い。 */
const NARROW_WIDTH = 0.6;
/** この文字コードより小さい文字は、半角とみなす。 */
const FIRST_WIDE_CODE_POINT = 0x2000;

/** 1 字の幅（字の大きさに対する比）。 */
export function glyphWidth(glyph: string): number {
  return glyph.codePointAt(0)! < FIRST_WIDE_CODE_POINT || /[・（）]/u.test(glyph) ? NARROW_WIDTH : 1;
}

/** 名前の幅（字の大きさに対する比）。 */
export function textWidth(text: string): number {
  let width = 0;
  for (const glyph of text) width += glyphWidth(glyph);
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
  const tailStarts = new Set([...name.matchAll(TAIL_WORDS)].map((m) => [...name.slice(0, m.index)].length));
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

/**
 * 長い名前の折り返し方。いちばん長い行が短い順に、行の数ごとに 3 通りまで返す。
 * 1 字だけの行は作らない。短い名前と、切ってよい位置の無い名前は空。
 */
export function wrapName(name: string): readonly (readonly string[])[] {
  const glyphs = [...name];
  if (glyphs.length < TWO_LINE_MIN_GLYPHS) return [];
  const breaks = breakPositions(name, glyphs);
  const cut = (at: readonly number[]): string[] => {
    const ends = [0, ...at, glyphs.length];
    return ends.slice(1).map((end, i) => glyphs.slice(ends[i], end).join(''));
  };
  const widest = (lines: readonly string[]): number => Math.max(...lines.map(textWidth));
  const best = (all: string[][]): string[][] =>
    all
      .filter((lines) => lines.every((line) => [...line].length >= 2))
      .sort((a, b) => widest(a) - widest(b))
      .slice(0, SPLITS_PER_LINE_COUNT);
  const two = best(breaks.map((at) => cut([at])));
  if (glyphs.length < THREE_LINE_MIN_GLYPHS) return two;
  return [...two, ...best(breaks.flatMap((a, i) => breaks.slice(i + 1).map((b) => cut([a, b]))))];
}

/** 縦書きの 1 ますずつに分ける。英数字は 2 字まで横に並べて 1 ますに入れる。 */
export function verticalCells(name: string): readonly string[] {
  return name.match(/[0-9A-Za-z]{1,2}|[^0-9A-Za-z]/gu) ?? [];
}
