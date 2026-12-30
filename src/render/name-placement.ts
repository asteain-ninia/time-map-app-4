// 面情報の名前を、土地の形に合わせて大きく置く場所を決める純粋な計算。
//
// 水平の 1 行・折り返し・縦書き・傾けた 1 行・曲げた 1 行を試し、字がいちばん大きくなる置き方を選ぶ。
// 差がわずかなときは、細長い土地と曲がった土地では曲げ、ほかの土地では簡単な置き方にする。
//
// 計算は 1 件で数 ms から数十 ms かかる。呼び出し側が細かく区切って進められるよう、`yield` で区切る
// ジェネレーターにしてある。結果は倍率に左右されない（字の大きさを度で返す）。

import { LONGITUDE_PERIOD, wholeTurnsOver } from '../domain/geo/seam';
import { createGeoParams } from '../domain/geo/geo-params';
import { multiPolygonAreaKm2 } from '../domain/geo/geodesy';
import { subdivideLongEdges } from '../domain/geo/long-edge';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from '../domain/geometry/types';
import { operandArea, WORLD_RING_KIND, type WorldArea, type WorldPiece } from '../domain/world-ring/world-ring';

import { findCurvedLine, GLYPH_CLEARANCE, type CurvedLine } from './name-curve';
import {
  buildLandField,
  distanceAt,
  findCenterPaths,
  holeHasLandFieldCell,
  isSlenderOrBent,
  type DistanceGrid,
  type LandField,
  type LandFieldPart,
  type PlanePoint,
} from './name-land-field';
import { glyphShift, glyphWidth, isBlankName, LINE_PITCH, splitGlyphs, textWidth, verticalCells, wrapName } from './name-lines';
import type { WorldPoint } from './vtransform';

export const NAME_LAYOUT = {
  Level: 'level',
  Wrapped: 'wrapped',
  Vertical: 'vertical',
  Tilted: 'tilted',
  Curved: 'curved',
} as const;

export type NameLayout = (typeof NAME_LAYOUT)[keyof typeof NAME_LAYOUT];

/** 置いた 1 字。位置は名前のまん中からの距離で、字の大きさに対する比（y は下向き）。 */
export interface PlacedGlyph {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  /** 時計回りの傾き（ラジアン）。 */
  readonly angle: number;
  /** 縦書きの長音符。横書きの字を回したうえで、左右を入れ替えて描く。 */
  readonly mirrored: boolean;
}

/** 土地の形に合わせて置いた名前。 */
export interface PlacedName {
  readonly layout: NameLayout;
  /** 名前のまん中。拡大して字が上限に届いた後は、ここへ寄せる。 */
  readonly at: WorldPoint;
  /** 字の大きさ（度）。倍率を掛けると CSS px になる。 */
  readonly fontDeg: number;
  readonly glyphs: readonly PlacedGlyph[];
  /** 名前が占める範囲。まん中からの距離で、字の大きさに対する比。 */
  readonly extent: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
}

/**
 * 置き方の計算の結果。`largestFontDeg` は、この土地に置ける字の大きさの上限（度）。`tooSmall` では、求めた下限より
 * 必ず小さい。
 */
export type NamePlacement =
  | { readonly kind: 'placed'; readonly name: PlacedName; readonly largestFontDeg: number }
  | { readonly kind: 'tooSmall'; readonly largestFontDeg: number };

/** 最大からこの割合の範囲の置き方は、大きさが同じとみなして選ぶ。 */
const NEAR_LARGEST = 0.9;
/** 字の間の空きの上限（字の大きさに対する比）。 */
const MAX_LEVEL_GAP = 0.8;
const MAX_WRAPPED_GAP = 0.2;
const MAX_VERTICAL_GAP = 0.6;
/** 広げられる空きのうち、実際に使う割合。 */
const GAP_USE = 0.75;
/** 傾けた 1 行で試す傾き（度）。粗く調べてから、いちばんよい傾きの前後を調べる。 */
const COARSE_TILTS = [-60, -50, -40, -30, -20, -10, 10, 20, 30, 40, 50, 60];
const FINE_TILT_STEP = 5;
const MAX_TILT = 60;
/** 傾けた格子の、長い辺のます目の数。 */
const TILTED_CELLS = 64;
/** いちばん大きい土地が全体のこの割合に満たない地物は、群島とみなす。 */
const ARCHIPELAGO_RATIO = 0.7;
/** 群島の島をまとめるときに埋める海の幅（群島の広がりに対する比）。 */
const ARCHIPELAGO_GAP_RATIO = 0.3;
/** この幅より近い土地は、切れ目で接しているとみなす（度）。 */
const SEAM_TOUCH_DEG = 1e-6;
/** とても細い土地で、字の中心から確かめる距離（字の大きさに対する比）。 */
const GLYPH_REACH = 0.4;

/** 選ぶ前の置き方。位置と大きさは度。 */
interface Candidate {
  readonly layout: NameLayout;
  readonly font: number;
  readonly glyphs: readonly (PlanePoint & { readonly text: string; readonly angle: number; readonly mirrored?: boolean })[];
}

/** 格子の座標から度への変換。 */
type ToPlane = (x: number, y: number) => PlanePoint;

/** 見つかった場所。`x`・`y` は格子の座標、`font` は度、`gap` は字の間の空き。 */
interface BlockSeat {
  readonly font: number;
  readonly x: number;
  readonly y: number;
  readonly gap: number;
}

/**
 * まん中をそろえて並べた行が収まる、いちばん大きい字の大きさと場所を探す。
 * `above` より大きい字を置けなければ null。同じ大きさなら、土地の重心に近い所を選ぶ。
 */
function seatLines(
  grid: DistanceGrid,
  lines: readonly { readonly width: number; readonly gaps: number }[],
  above: number,
  maxGap: number,
): BlockSeat | null {
  const { width, height, cell, distance } = grid;
  /** そのますを中心に、左右へ同じだけ伸ばせる長さ（度）。土地の境に近すぎるますは -1。 */
  const room = new Float64Array(width * height);
  const upper = new Int32Array(lines.length);
  const lower = new Int32Array(lines.length);
  const needed = new Float64Array(lines.length);

  const prepare = (font: number): void => {
    const clearance = GLYPH_CLEARANCE * font;
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let start = -1;
      for (let x = 0; x <= width; x += 1) {
        const open = x < width && distance[row + x]! >= clearance;
        if (open) {
          if (start < 0) start = x;
          continue;
        }
        if (start >= 0) for (let i = start; i < x; i += 1) room[row + i] = Math.min(i - start, x - 1 - i) * cell;
        start = -1;
        if (x < width) room[row + x] = -1;
      }
    }
    for (const [i, line] of lines.entries()) {
      const offset = ((i - (lines.length - 1) / 2) * LINE_PITCH * font) / cell;
      upper[i] = Math.floor(offset);
      lower[i] = Math.ceil(offset);
      needed[i] = Math.max(0, ((line.width - 1) / 2) * font);
    }
  };
  const fits = (x: number, y: number): boolean => {
    for (let i = 0; i < lines.length; i += 1) {
      if (room[(y + upper[i]!) * width + x]! < needed[i]! || room[(y + lower[i]!) * width + x]! < needed[i]!) return false;
    }
    return true;
  };
  const firstRow = (): number => Math.max(0, -upper[0]!);
  const endRow = (): number => height - Math.max(0, lower[lines.length - 1]!);
  const canSeat = (font: number): boolean => {
    prepare(font);
    for (let y = firstRow(); y < endRow(); y += 1) for (let x = 0; x < width; x += 1) if (fits(x, y)) return true;
    return false;
  };

  let high = grid.max / GLYPH_CLEARANCE;
  let low = Math.max(above, high / 60);
  if (low >= high || !canSeat(low)) return null;
  for (let i = 0; i < 8; i += 1) {
    const font = (low + high) / 2;
    if (canSeat(font)) low = font;
    else high = font;
  }

  let sumX = 0;
  let sumY = 0;
  let sum = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const d = distance[y * width + x]!;
      sumX += d * x;
      sumY += d * y;
      sum += d;
    }
  }
  prepare(low);
  let nearest = Infinity;
  let seat = { x: 0, y: 0 };
  for (let y = firstRow(); y < endRow(); y += 1) {
    for (let x = 0; x < width; x += 1) {
      const away = (x - sumX / sum) ** 2 + (y - sumY / sum) ** 2;
      if (away >= nearest || !fits(x, y)) continue;
      nearest = away;
      seat = { x, y };
    }
  }
  let gap = maxGap;
  for (const [i, line] of lines.entries()) {
    if (line.gaps === 0) continue;
    const open = Math.min(
      room[(seat.y + upper[i]!) * width + seat.x]!,
      room[(seat.y + lower[i]!) * width + seat.x]!,
    );
    gap = Math.min(gap, (GAP_USE * ((2 * open) / low - (line.width - 1))) / line.gaps);
  }
  return { font: low, ...seat, gap: Math.max(0, gap) };
}

/** 横書きの行を、`angle` だけ傾けた格子の上に並べる。 */
function layLines(
  layout: NameLayout,
  lines: readonly string[],
  seat: BlockSeat,
  cell: number,
  toPlane: ToPlane,
  angle: number,
): Candidate {
  const glyphs: Candidate['glyphs'][number][] = [];
  for (const [i, line] of lines.entries()) {
    const chars = splitGlyphs(line);
    let at = -(textWidth(line) + seat.gap * (chars.length - 1)) / 2;
    const y = seat.y + ((i - (lines.length - 1) / 2) * LINE_PITCH * seat.font) / cell;
    for (const text of chars) {
      const width = glyphWidth(text);
      glyphs.push({ text, angle, ...toPlane(seat.x + ((at + width / 2 + glyphShift(text)) * seat.font) / cell, y) });
      at += width + seat.gap;
    }
  }
  return { layout, font: seat.font, glyphs };
}

function linesOf(texts: readonly string[]): { width: number; gaps: number }[] {
  return texts.map((text) => ({ width: textWidth(text), gaps: splitGlyphs(text).length - 1 }));
}

/** 縦書きの 1 行。字は立てたまま、長音符とかっこだけを縦向きにする。 */
function placeVertical(field: LandField, name: string): Candidate | null {
  const cells = verticalCells(name);
  if (cells.length < 2) return null;
  const { width, height, distance } = field;
  const turned = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) turned[x * height + y] = distance[y * width + x]!;
  const advance = (text: string): number => (/^[・（）]$/u.test(text) ? glyphWidth(text) : 1);
  const length = cells.reduce((sum, text) => sum + advance(text), 0);
  const seat = seatLines(
    { width: height, height: width, cell: field.cell, distance: turned, max: field.max },
    [{ width: length, gaps: cells.length - 1 }],
    0,
    MAX_VERTICAL_GAP,
  );
  if (seat === null) return null;
  const { font } = seat;
  const plane = fieldToPlane(field);
  let at = -(length + seat.gap * (cells.length - 1)) / 2;
  const glyphs = cells.map((text) => {
    const center = at + advance(text) / 2 + glyphShift(text);
    at += advance(text) + seat.gap;
    const p = plane(seat.y, seat.x + (center * font) / field.cell);
    // 小さいかなは、縦書きでは右上に寄る。
    const nudge = /[ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ]/u.test(text) ? 0.1 * font : 0;
    const mirrored = /ー/u.test(text);
    const angle = mirrored || /[（）()-]/u.test(text) ? Math.PI / 2 : 0;
    return { text, x: p.x + nudge, y: p.y - nudge, angle, mirrored };
  });
  return { layout: NAME_LAYOUT.Vertical, font, glyphs };
}

function fieldToPlane(field: LandField): ToPlane {
  return (x, y) => ({ x: field.originX + (x + 0.5) * field.cell, y: field.originY + (y + 0.5) * field.cell });
}

/** 格子を `angle` だけ傾けて作り直す。傾けた格子の上では、傾けた名前が水平の行になる。 */
function tiltGrid(field: LandField, angle: number): { readonly grid: DistanceGrid; readonly toPlane: ToPlane } {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const spanX = field.width * field.cell;
  const spanY = field.height * field.cell;
  const long = Math.abs(spanX * cos) + Math.abs(spanY * sin);
  const short = Math.abs(spanX * sin) + Math.abs(spanY * cos);
  const cell = Math.max(long, short) / TILTED_CELLS;
  const width = Math.ceil(long / cell);
  const height = Math.ceil(short / cell);
  const centerX = field.originX + spanX / 2;
  const centerY = field.originY + spanY / 2;
  const toPlane: ToPlane = (x, y) => {
    const u = (x + 0.5 - width / 2) * cell;
    const v = (y + 0.5 - height / 2) * cell;
    return { x: centerX + u * cos - v * sin, y: centerY + u * sin + v * cos };
  };
  const distance = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = toPlane(x, y);
      distance[y * width + x] = distanceAt(field, p.x, p.y);
    }
  }
  return { grid: { width, height, cell, distance, max: field.max }, toPlane };
}

/** 傾けた 1 行。`above` より大きい字を置ける傾きだけを試す。 */
function* placeTilted(field: LandField, name: string, above: number): Generator<void, Candidate | null> {
  let best: Candidate | null = null;
  let bestTilt = 0;
  const attempt = (tilt: number): void => {
    const angle = (tilt * Math.PI) / 180;
    const { grid, toPlane } = tiltGrid(field, angle);
    const seat = seatLines(grid, linesOf([name]), best?.font ?? above, MAX_LEVEL_GAP);
    if (seat === null) return;
    best = layLines(NAME_LAYOUT.Tilted, [name], seat, grid.cell, toPlane, angle);
    bestTilt = tilt;
  };
  for (const tilt of COARSE_TILTS) {
    attempt(tilt);
    yield;
  }
  if (bestTilt === 0) return null;
  for (const tilt of [bestTilt - FINE_TILT_STEP, bestTilt + FINE_TILT_STEP]) {
    if (Math.abs(tilt) <= MAX_TILT) attempt(tilt);
    yield;
  }
  return best;
}

function curvedCandidate(name: string, line: CurvedLine): Candidate {
  const texts = splitGlyphs(name);
  return {
    layout: NAME_LAYOUT.Curved,
    font: line.font,
    glyphs: line.glyphs.map((g, i) => {
      const shift = glyphShift(texts[i]!) * line.font;
      return { text: texts[i]!, angle: g.angle, x: g.x + shift * Math.cos(g.angle), y: g.y + shift * Math.sin(g.angle) };
    }),
  };
}

/** 1 つの土地の中で、字がいちばん大きくなる置き方を選ぶ。 */
function* placeInLand(field: LandField, name: string): Generator<void, Candidate | null> {
  const plane = fieldToPlane(field);
  const levelSeat = seatLines(field, linesOf([name]), 0, MAX_LEVEL_GAP);
  const level = levelSeat && layLines(NAME_LAYOUT.Level, [name], levelSeat, field.cell, plane, 0);
  yield;
  let wrapped: Candidate | null = null;
  for (const lines of wrapName(name)) {
    const seat = seatLines(field, linesOf(lines), wrapped?.font ?? 0, MAX_WRAPPED_GAP);
    if (seat !== null) wrapped = layLines(NAME_LAYOUT.Wrapped, lines, seat, field.cell, plane, 0);
    yield;
  }
  const vertical = placeVertical(field, name);
  yield;

  const fontOf = (c: Candidate | null): number => c?.font ?? 0;
  const single = splitGlyphs(name).length === 1;
  const tilted = single ? null : yield* placeTilted(field, name, Math.max(fontOf(level), fontOf(vertical)));
  const straight = [level, wrapped, vertical, tilted];

  const paths = yield* findCenterPaths(field);
  const widths = splitGlyphs(name).map(glyphWidth);
  const above = Math.max(...straight.map(fontOf));
  const largestCurve = yield* findCurvedLine(field, paths, widths, { kind: 'largest', above });
  const largest = Math.max(above, largestCurve?.font ?? 0);
  if (largest === 0) return null;

  if (isSlenderOrBent(field, paths)) {
    const bent = yield* findCurvedLine(field, paths, widths, { kind: 'alongCenter', atLeast: NEAR_LARGEST * largest });
    if (bent !== null) return curvedCandidate(name, bent);
  }
  const simplest = straight.find((c) => fontOf(c) >= NEAR_LARGEST * largest);
  return simplest ?? (largestCurve && curvedCandidate(name, largestCurve));
}

/** どの字も、中心と上下左右の端が土地の中にあるか。 */
function staysOnLand({ font, glyphs }: Candidate, lands: readonly Land[]): boolean {
  const inRing = (ring: readonly PlanePoint[], x: number, y: number): boolean => {
    let odd = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const p = ring[i]!;
      const q = ring[j]!;
      if (p.y > y !== q.y > y && x < p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y)) odd = !odd;
    }
    return odd;
  };
  const onLand = (x: number, y: number): boolean => lands.some(({ rings: [outer, ...holes] }) =>
    outer !== undefined && inRing(outer, x, y) && !holes.some((hole) => inRing(hole, x, y)));
  const reach = GLYPH_REACH * font;
  return glyphs.every(({ x, y }) =>
    [[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]].every(([dx, dy]) => onLand(x + dx!, y + dy!)));
}

/** 置いた字の全部が占める範囲（字の大きさに対する比）。 */
function extentOf(glyphs: readonly PlacedGlyph[]): PlacedName['extent'] {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const g of glyphs) {
    // 回した字の箱の半分の幅。縁取りの分も少し見込む。
    const half = 0.55 * (Math.abs(Math.cos(g.angle)) + Math.abs(Math.sin(g.angle))) + 0.05;
    left = Math.min(left, g.x - half);
    right = Math.max(right, g.x + half);
    top = Math.min(top, g.y - half);
    bottom = Math.max(bottom, g.y + half);
  }
  return { left, right, top, bottom };
}

/** 字の中心を順に結んだ折れ線の、最初の字から各字までの長さ。 */
function lengthsAlong(glyphs: readonly PlanePoint[]): readonly number[] {
  const lengths = [0];
  for (let i = 1; i < glyphs.length; i += 1) {
    lengths.push(lengths[i - 1]! + Math.hypot(glyphs[i]!.x - glyphs[i - 1]!.x, glyphs[i]!.y - glyphs[i - 1]!.y));
  }
  return lengths;
}

/** 字の中心を結んだ折れ線の、長さ `length` の所の位置と向き。 */
function pointAlong(
  glyphs: readonly (PlanePoint & { readonly angle: number })[],
  lengths: readonly number[],
  length: number,
): PlanePoint & { readonly angle: number } {
  let i = 1;
  while (i < glyphs.length - 1 && lengths[i]! < length) i += 1;
  const p = glyphs[i - 1]!;
  const q = glyphs[i] ?? p;
  const ratio = (length - lengths[i - 1]!) / ((lengths[i] ?? 0) - lengths[i - 1]! || 1);
  return { x: p.x + ratio * (q.x - p.x), y: p.y + ratio * (q.y - p.y), angle: p.angle + ratio * (q.angle - p.angle) };
}

/**
 * まん中を基準にした、倍率に左右されない置き方に直す。曲げた名前のまん中は、字の並びの上に取る。囲む長方形の
 * まん中は、弧の国では土地の外になる。
 */
function centered(candidate: Candidate): PlacedName {
  const { font, layout } = candidate;
  const sized = candidate.glyphs.map((g) => ({ ...g, x: g.x / font, y: g.y / font, mirrored: g.mirrored ?? false }));
  let middle: PlanePoint;
  if (layout === NAME_LAYOUT.Curved) {
    const lengths = lengthsAlong(sized);
    middle = pointAlong(sized, lengths, lengths.at(-1)! / 2);
  } else {
    const { left, right, top, bottom } = extentOf(sized);
    middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
  }
  const glyphs = sized.map((g) => ({ ...g, x: g.x - middle.x, y: g.y - middle.y }));
  return {
    layout,
    at: { lon: middle.x * font, lat: -middle.y * font },
    fontDeg: font,
    glyphs,
    extent: extentOf(glyphs),
  };
}

/** 曲げた名前ごとの、最後に求めた {@link cappedName}。止まっている間は同じ参照を返し、描いた絵を使い回せるようにする。 */
const lastCapped = new WeakMap<PlacedName, { readonly shrink: number; readonly name: PlacedName }>();

/**
 * 字の大きさが画面での上限に届き、土地に収まる大きさの `1 / shrink` で描くときの字の並び。
 *
 * まん中へ向けてそのまま縮めると、曲げた名前は弧の内側へ寄り、土地の外へ出る。字を元の曲線の上で寄せる。
 * まっすぐな名前は、縮めても同じ線の上に残るので変えない。
 */
export function cappedName(name: PlacedName, shrink: number): PlacedName {
  if (name.layout !== NAME_LAYOUT.Curved || shrink <= 1) return name;
  const last = lastCapped.get(name);
  if (last?.shrink === shrink) return last.name;
  const lengths = lengthsAlong(name.glyphs);
  const middle = lengths.at(-1)! / 2;
  const glyphs = name.glyphs.map((g, i) => {
    const p = pointAlong(name.glyphs, lengths, middle + (lengths[i]! - middle) / shrink);
    return { ...g, x: p.x * shrink, y: p.y * shrink, angle: p.angle };
  });
  const capped = { ...name, glyphs, extent: extentOf(glyphs) };
  lastCapped.set(name, { shrink, name: capped });
  return capped;
}

/**
 * 土地の大きさを比べるための球。地図の平面で測ると、極に近い島が何倍も大きく数えられ、本土が広い国まで群島に
 * みなされる（B1064）。比にしか使わないので、大きさは問わない。
 */
const COMPARED_ON = createGeoParams(1, 0);

/** 形の各片の面積と範囲。名前の置き方・描く候補の両方で同じ周へ寄せる。 */
interface LandBounds {
  readonly area: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}
interface LandFacts extends LandBounds {
  readonly index: number;
}

interface Land extends LandFacts, LandFieldPart {}

const boundsCache = new WeakMap<GeoMultiPolygon, readonly LandFacts[]>();
const nameBoundsCache = new WeakMap<GeoMultiPolygon, LandBounds>();

function pieceBounds(piece: GeoPolygon, index: number): LandFacts | null {
  const outer = piece[0];
  if (outer === undefined || outer.length < 3) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { lon, lat } of outer) {
    minX = Math.min(minX, lon);
    maxX = Math.max(maxX, lon);
    minY = Math.min(minY, -lat);
    maxY = Math.max(maxY, -lat);
  }
  const area = Math.max(0, multiPolygonAreaKm2(subdivideLongEdges([piece]), COMPARED_ON));
  return { index, area, minX, maxX, minY, maxY };
}

function alignedBounds(shape: GeoMultiPolygon): readonly LandFacts[] {
  const known = boundsCache.get(shape);
  if (known !== undefined) return known;
  const own = shape.map(pieceBounds).filter((bounds): bounds is LandFacts => bounds !== null);
  own.sort((a, b) => b.area - a.area);
  const main = own[0];
  const aligned = main === undefined ? [] : own.map((land) => {
    const delta = Math.round((main.minX + main.maxX - land.minX - land.maxX) / (2 * LONGITUDE_PERIOD)) * LONGITUDE_PERIOD;
    return { ...land, minX: land.minX + delta, maxX: land.maxX + delta };
  });
  boundsCache.set(shape, aligned);
  return aligned;
}

/** 名前の置き場が収まる範囲（島を同じ周へ寄せた状態）。実際に名前を計算せず、描画の候補を残すために使う。 */
export function namePlacementBounds(shape: GeoMultiPolygon): LandBounds | undefined {
  const known = nameBoundsCache.get(shape);
  if (known !== undefined) return known;
  const lands = alignedBounds(shape);
  if (lands.length === 0) return undefined;
  const main = lands[0]!;
  const joined = lands.filter((land) => land === main || meetsAtSeam(main, land));
  // 群島にまとめる余地が無ければ、主な土地と日付変更線でつながる片だけが候補になる。
  const candidates = joined.reduce((sum, land) => sum + land.area, 0) >=
    ARCHIPELAGO_RATIO * lands.reduce((sum, land) => sum + land.area, 0) ? joined : lands;
  const bounds = candidates.slice(1).reduce<LandBounds>((r, b) => ({
    area: r.area + b.area, minX: Math.min(r.minX, b.minX), maxX: Math.max(r.maxX, b.maxX),
    minY: Math.min(r.minY, b.minY), maxY: Math.max(r.maxY, b.maxY),
  }), main);
  nameBoundsCache.set(shape, bounds);
  return bounds;
}

function longitudeRange(ring: GeoRing): { west: number; east: number } {
  let west = Infinity;
  let east = -Infinity;
  for (const { lon } of ring) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return { west, east };
}

/** 一周の外周に掛かる穴を、必要な周だけ戻す。外周からはみ出す穴は塗るときに引く。 */
function toLand(piece: GeoPolygon, bounds: LandFacts, world: WorldPiece | undefined): Land {
  const outer = piece[0]!;
  const { west, east } = longitudeRange(outer);
  const delta = bounds.minX - west;
  const points = (ring: GeoRing, extra = 0): readonly PlanePoint[] =>
    ring.map((c) => ({ x: c.lon + delta + extra, y: -c.lat }));
  const periodicHoles = world?.outer.kind === WORLD_RING_KIND.Circling && piece.length > 1;
  if (periodicHoles) {
    const holes = piece.slice(1).flatMap((ring) => {
      const range = longitudeRange(ring);
      return wholeTurnsOver(range.west, range.east, west, east)
        .filter((shift) => range.east + shift > west && range.west + shift < east)
        .map((shift) => points(ring, shift));
    });
    return { ...bounds, rings: [points(outer), ...holes], holesMayOverhang: true };
  }
  // 世界の輪を持つ地物に含まれる普通の片でも、穴の周の決定は既存の領域演算と同じにする。
  const aligned = world?.outer.kind === WORLD_RING_KIND.Ordinary && piece.length > 1
    ? operandArea([world], (west + east) / 2, (west + east) / 2)[0] ?? piece : piece;
  return { ...bounds, rings: aligned.map((ring) => points(ring)) };
}

/** 大きい順に並べた土地。日付変更線の向こうにある土地は、いちばん大きい土地の側へ寄せる。 */
function landsOf(shape: GeoMultiPolygon, world: WorldArea | undefined): readonly Land[] {
  return alignedBounds(shape).map((bounds) => toLand(shape[bounds.index]!, bounds, world?.[bounds.index]));
}

/** 名前を決めた時の格子で消えた穴を、画面内への一時的な移動で無視できる候補として記録する。
 * 実際の地物の形と名前の形は変えない。薄い土地として測り直した場合は厳密な穴をすべて残す。
 * この計算は名前の計算中にだけ（穴ごとにyield）行い、パンの途中で格子を塗り直さない。
 */
interface HoleCandidate {
  readonly piece: number;
  readonly index: number;
  readonly ring: GeoRing;
  readonly width: number;
}
interface BoundRelocationLand {
  readonly sourceWorld?: WorldArea;
  readonly holes: readonly HoleCandidate[];
  readonly results: Map<string, { readonly shape: GeoMultiPolygon; readonly world?: WorldArea }>;
}
interface RelocationLand {
  readonly ignored: ReadonlyMap<number, ReadonlySet<number>>;
  readonly byShape: WeakMap<GeoMultiPolygon, BoundRelocationLand>;
}
const relocationLand = new WeakMap<PlacedName, RelocationLand>();

function* rememberRelocationLand(
  name: PlacedName, shape: GeoMultiPolygon, world: WorldArea | undefined,
  field: LandField, usedLands: readonly Land[],
): Generator<void, void> {
  if (field.thin === true) return;
  const ignored = new Map<number, Set<number>>();
  for (const land of usedLands) {
    const piece = shape[land.index]!;
    const worldPiece = world?.[land.index];
    for (let i = 1; i < piece.length; i += 1) {
      // 1つの原穴を、名前の土地と同じ周・格子へ展開する。複製がある穴も全て調べる。
      const hole = worldPiece?.holes[i - 1];
      if (worldPiece !== undefined && hole === undefined) continue;
      const single = toLand([piece[0]!, piece[i]!], land,
        worldPiece === undefined ? undefined : { outer: worldPiece.outer, holes: [hole!] });
      if (single.rings.length > 1 && !holeHasLandFieldCell(single.rings.slice(1), field)) {
        const found = ignored.get(land.index) ?? new Set<number>();
        found.add(i);
        ignored.set(land.index, found);
      }
      yield;
    }
  }
  if (ignored.size === 0) return;
  relocationLand.set(name, { ignored, byShape: new WeakMap() });
  bindNameRelocationLand(name, shape, world);
}

/** NamePlanner の同一形・名前のキャッシュが当たったときだけ、新しい参照へ同じ穴判定を結び付ける。
 * 古い名前を暫定表示する経路では呼ばない。形を強参照の鍵にしない。
 */
export function bindNameRelocationLand(name: PlacedName, shape: GeoMultiPolygon, world?: WorldArea): void {
  const remembered = relocationLand.get(name);
  if (remembered === undefined) return;
  const last = remembered.byShape.get(shape);
  if (last !== undefined && last.sourceWorld === world) return;
  const holes: HoleCandidate[] = [];
  for (const [piece, indices] of remembered.ignored) for (const index of indices) {
    const ring = shape[piece]?.[index];
    if (ring === undefined || ring.length < 3) continue;
    const { west, east } = longitudeRange(ring);
    let south = Infinity, north = -Infinity;
    for (const p of ring) { south = Math.min(south, p.lat); north = Math.max(north, p.lat); }
    const width = Math.min(east - west, north - south);
    if (Number.isFinite(width) && width > 0) holes.push({ piece, index, ring, width });
  }
  remembered.byShape.set(shape, {
    ...(world === undefined ? {} : { sourceWorld: world }), holes, results: new Map(),
  });
}

/** 元の名前の格子では消えた穴でも、画面で字に対して太く見える穴と、別の地物が入る穴を保つ。
 * 穴の幅は字の大きさの1/20以下かつ1 CSS px以下。斜めの細い穴を残すことはあるが、大きい穴は消さない。
 * 文字を縮める場合も実際の大きさで判定する。形が変わって暫定的に描く昔の名前には判定を適用しない。
 */
export function nameRelocationLand(
  name: PlacedName, shape: GeoMultiPolygon, world: WorldArea | undefined, zoom: number, fontPx: number,
  occupied: (ring: GeoRing) => boolean = () => false,
): { readonly shape: GeoMultiPolygon; readonly world?: WorldArea } {
  const remembered = relocationLand.get(name)?.byShape.get(shape);
  const original = () => ({ shape, ...(world === undefined ? {} : { world }) });
  if (remembered === undefined || remembered.sourceWorld !== world || !(zoom > 0) || !(fontPx > 0)) return original();
  const limit = Math.min(1, fontPx / 20);
  const thin = remembered.holes.filter(h => h.width * zoom <= limit && !occupied(h.ring));
  if (thin.length === 0) return original();
  const key = thin.map(h => `${h.piece}:${h.index}`).join('/');
  const known = remembered.results.get(key);
  if (known !== undefined) return known;
  const ignored = new Map<number, Set<number>>();
  for (const h of thin) {
    const indices = ignored.get(h.piece) ?? new Set<number>();
    indices.add(h.index);
    ignored.set(h.piece, indices);
  }
  const filtered = {
    shape: shape.map((piece, i) => ignored.has(i) ? piece.filter((_, j) => !ignored.get(i)!.has(j)) : piece),
    ...(world === undefined ? {} : { world: world.map((piece, i) => ignored.has(i)
      ? { ...piece, holes: piece.holes.filter((_, j) => !ignored.get(i)!.has(j + 1)) } : piece) }),
  };
  // 元の大きさと縮小候補だけを覚える。カメラの経路による組合せを蓄積しない。
  if (remembered.results.size >= 4) remembered.results.clear();
  remembered.results.set(key, filtered);
  return filtered;
}

/** 東西の端が同じ経度で接している土地か（日付変更線で切って記録した土地）。 */
function meetsAtSeam(a: LandBounds, b: LandBounds): boolean {
  const touches = Math.abs(a.maxX - b.minX) < SEAM_TOUCH_DEG || Math.abs(b.maxX - a.minX) < SEAM_TOUCH_DEG;
  return touches && a.minY < b.maxY && b.minY < a.maxY;
}

function spanOf(lands: readonly Land[]): number {
  const min = (pick: (l: Land) => number): number => Math.min(...lands.map(pick));
  return Math.max(-min((l) => -l.maxX) - min((l) => l.minX), -min((l) => -l.maxY) - min((l) => l.minY));
}

/** 中心の間の距離でなく、囲む長方形の間の距離で、近い島を順に集める。 */
function nearbyIslands(lands: readonly Land[], reach: number): readonly Land[] {
  const group = [lands[0]!];
  const rest = lands.slice(1);
  for (let grown = true; grown; ) {
    grown = false;
    for (let i = rest.length - 1; i >= 0; i -= 1) {
      const a = rest[i]!;
      const near = group.some((b) => {
        const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
        const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
        return Math.hypot(dx, dy) <= reach;
      });
      if (!near) continue;
      group.push(a);
      rest.splice(i, 1);
      grown = true;
    }
  }
  return group;
}

/**
 * 面情報 1 つの名前の置き方を決める。置く場所は 1 つで、離れた土地があれば、いちばん大きい土地に置く。
 * 小さい島の集まりでは、近い島をまとめて、島の並びに沿わせる。
 * どう置いても字が `minFontDeg` に届かないと分かった時点で、計算をやめて `tooSmall` を返す。
 */
export function* placeName(
  shape: GeoMultiPolygon, name: string, minFontDeg = 0, world?: WorldArea,
): Generator<void, NamePlacement> {
  const lands = landsOf(shape, world);
  const main = lands[0];
  if (main === undefined || isBlankName(name)) return { kind: 'tooSmall', largestFontDeg: 0 };

  // 切れ目の東西の端は同じ経度なので、隙間を埋めなくても格子の上でつながる。埋めると、ほかの国の入る穴まで消える。
  const joined = lands.filter((land) => land === main || meetsAtSeam(main, land));
  const field = yield* buildLandField(joined);
  yield;
  const total = lands.reduce((sum, land) => sum + land.area, 0);
  const joinedArea = joined.reduce((sum, land) => sum + land.area, 0);
  const largestInLand = field === null ? 0 : field.max / GLYPH_CLEARANCE;

  if (joinedArea < ARCHIPELAGO_RATIO * total) {
    const reach = ARCHIPELAGO_GAP_RATIO * spanOf(lands);
    const islands = nearbyIslands(lands, reach);
    const sea = yield* buildLandField(islands, reach);
    yield;
    if (sea !== null) {
      const largestFontDeg = Math.max(largestInLand, sea.max / GLYPH_CLEARANCE);
      if (largestFontDeg < minFontDeg) return { kind: 'tooSmall', largestFontDeg };
      const paths = yield* findCenterPaths(sea);
      const line = yield* findCurvedLine(sea, paths, splitGlyphs(name).map(glyphWidth), { kind: 'acrossIslands' });
      if (line !== null) {
        const placed = centered(curvedCandidate(name, line));
        yield* rememberRelocationLand(placed, shape, world, sea, islands);
        return { kind: 'placed', name: placed, largestFontDeg };
      }
    }
  }
  // 島の並びに置けなかったので、上限はいちばん大きい土地だけで決まる。
  if (field === null || largestInLand < minFontDeg) return { kind: 'tooSmall', largestFontDeg: largestInLand };
  const placed = yield* placeInLand(field, name);
  if (placed === null || (field.thin === true && !staysOnLand(placed, joined))) {
    return { kind: 'tooSmall', largestFontDeg: 0 };
  }
  const result = centered(placed);
  yield* rememberRelocationLand(result, shape, world, field, joined);
  return { kind: 'placed', name: result, largestFontDeg: largestInLand };
}

/** 画面に描く名前。 */
interface DrawnName {
  readonly name: PlacedName;
  readonly at?: WorldPoint;
  readonly fontPx: number;
}

/** 倍率 `zoom`（1 度あたりの CSS px）の画面で、2 つの名前の字が重なるか。経度の 360 度の倍数の違いは無視する。 */
export function placedNamesOverlap(a: DrawnName, b: DrawnName, zoom: number): boolean {
  const atA = a.at ?? a.name.at;
  const atB = b.at ?? b.name.at;
  const lon = atB.lon - atA.lon;
  const dx = (lon - Math.round(lon / LONGITUDE_PERIOD) * LONGITUDE_PERIOD) * zoom;
  const dy = (atA.lat - atB.lat) * zoom;
  const p = a.name.extent;
  const q = b.name.extent;
  if (dx + q.left * b.fontPx > p.right * a.fontPx || dx + q.right * b.fontPx < p.left * a.fontPx) return false;
  if (dy + q.top * b.fontPx > p.bottom * a.fontPx || dy + q.bottom * b.fontPx < p.top * a.fontPx) return false;
  const reach = (a.fontPx + b.fontPx) / 2;
  return a.name.glyphs.some((g) =>
    b.name.glyphs.some(
      (h) =>
        Math.abs(dx + h.x * b.fontPx - g.x * a.fontPx) < reach && Math.abs(dy + h.y * b.fontPx - g.y * a.fontPx) < reach,
    ),
  );
}
