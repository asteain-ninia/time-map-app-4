// 面情報の名前の置き方（FR-17 / FR-86）。

import { describe, expect, it } from 'vitest';

import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';

import { cappedName, NAME_LAYOUT, placeName, type NamePlacement, type PlacedName } from './name-placement';

const ring = (points: readonly (readonly [number, number])[]): GeoRing => points.map(([lon, lat]) => ({ lon, lat }));
const box = (west: number, south: number, east: number, north: number): GeoRing =>
  ring([[west, south], [east, south], [east, north], [west, north]]);

/** 中心線 `line` に沿った、半分の幅が `half` の土地。 */
function band(line: (u: number) => readonly [number, number], half: number): GeoRing {
  const near: [number, number][] = [];
  const far: [number, number][] = [];
  for (let i = 0; i <= 60; i += 1) {
    const [x, y] = line(i / 60);
    const [nx, ny] = line(i / 60 + 1e-3);
    const length = Math.hypot(nx - x, ny - y);
    near.push([x - ((ny - y) / length) * half, y + ((nx - x) / length) * half]);
    far.unshift([x + ((ny - y) / length) * half, y - ((nx - x) / length) * half]);
  }
  return ring([...near, ...far]);
}

const circle = (lon: number, lat: number, radius: number): GeoRing =>
  ring(Array.from({ length: 48 }, (_, i) => {
    const angle = (i * Math.PI) / 24;
    return [lon + radius * Math.cos(angle), lat + radius * Math.sin(angle)] as const;
  }));

function place(shape: GeoMultiPolygon, name: string, minFontDeg = 0): NamePlacement {
  const steps = placeName(shape, name, minFontDeg);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

function placed(shape: GeoMultiPolygon, name: string): PlacedName {
  const result = place(shape, name);
  if (result.kind !== 'placed') throw new Error('名前を置けなかった');
  return result.name;
}

const centers = (name: PlacedName): { lon: number; lat: number }[] =>
  name.glyphs.map((g) => ({ lon: name.at.lon + g.x * name.fontDeg, lat: name.at.lat - g.y * name.fontDeg }));

function inside(piece: readonly GeoRing[], lon: number, lat: number): boolean {
  let odd = false;
  for (const r of piece) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i, i += 1) {
      const a = r[i]!;
      const b = r[j]!;
      if (a.lat > lat !== b.lat > lat && lon < a.lon + ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat)) odd = !odd;
    }
  }
  return odd;
}

/** 字の中心から上下左右へ字の 4 割の点が、どれも土地の中にある。 */
function expectOnLand(name: PlacedName, piece: readonly GeoRing[]): void {
  const reach = 0.4 * name.fontDeg;
  for (const { lon, lat } of centers(name)) {
    for (const [dx, dy] of [[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]] as const) {
      expect(inside(piece, lon + dx, lat + dy)).toBe(true);
    }
  }
}

const angles = (name: PlacedName): number[] => name.glyphs.map((g) => (g.angle * 180) / Math.PI);
const text = (name: PlacedName): string => name.glyphs.map((g) => g.text).join('');

describe('土地の形ごとの置き方', () => {
  it('横に広い四角い土地では、水平の 1 行で大きく書く', () => {
    const land = [box(0, 0, 30, 10)];
    const name = placed([land], 'デーレ国');
    expect(name.layout).toBe(NAME_LAYOUT.Level);
    expect(text(name)).toBe('デーレ国');
    expect(name.fontDeg).toBeGreaterThan(6);
    expect(name.at.lon).toBeCloseTo(15, 0);
    expect(name.at.lat).toBeCloseTo(5, 0);
    expectOnLand(name, land);
  });

  it('丸い土地では曲げない', () => {
    const land = [circle(0, 0, 10)];
    const name = placed([land], 'エテ国');
    expect(name.layout).toBe(NAME_LAYOUT.Level);
    expectOnLand(name, land);
  });

  it('丸い土地の 8 字以上の名前は、語の切れ目で折り返して水平に並べる', () => {
    const land = [circle(0, 0, 10)];
    const name = placed([land], 'ラヴィエンド・ウィル同君王国');
    expect(name.layout).toBe(NAME_LAYOUT.Wrapped);
    expect(new Set(angles(name))).toEqual(new Set([0]));
    expect(new Set(name.glyphs.map((g) => g.y.toFixed(3))).size).toBeGreaterThanOrEqual(2);
    expect(text(name)).toBe('ラヴィエンド・ウィル同君王国');
    expectOnLand(name, land);
  });

  it('南北に長い土地では、字を立てたまま縦に書き、長音符を縦向きにする', () => {
    const land = [box(0, 0, 6, 30)];
    const name = placed([land], 'デーレ国');
    expect(name.layout).toBe(NAME_LAYOUT.Vertical);
    expect(new Set(name.glyphs.map((g) => g.x.toFixed(3))).size).toBe(1);
    expect(name.glyphs.map((g) => g.mirrored)).toEqual([false, true, false, false]);
    expect(angles(name)).toEqual([0, 90, 0, 0]);
    expect(centers(name).map((c) => c.lat)).toEqual(centers(name).map((c) => c.lat).sort((a, b) => b - a));
    expectOnLand(name, land);
  });

  it('細長くはない斜めの土地では、土地の向きに傾ける', () => {
    const land = [band((u) => [17 * u, 10 * u], 6)];
    const name = placed([land], 'デーレ国');
    expect(name.layout).toBe(NAME_LAYOUT.Tilted);
    for (const angle of angles(name)) expect(Math.abs(angle + 31)).toBeLessThanOrEqual(16);
    expectOnLand(name, land);
  });

  it('三日月の土地では、弓なりに曲げる', () => {
    const land = [band((u) => [16 * Math.cos(Math.PI * (0.9 - 0.8 * u)), 16 * Math.sin(Math.PI * (0.9 - 0.8 * u))], 3)];
    const name = placed([land], '三日月王国');
    expect(name.layout).toBe(NAME_LAYOUT.Curved);
    const tilt = angles(name);
    expect(tilt[0]!).toBeLessThan(-15);
    expect(tilt.at(-1)!).toBeGreaterThan(15);
    expectOnLand(name, land);
  });

  it('ゆるく曲がった細長い土地では、大きさが 1 割以内なら曲げる', () => {
    const land = [band((u) => [44 * u, 9 * Math.sin(3 * u)], 1.6)];
    const name = placed([land], '長江沿岸自由州');
    expect(name.layout).toBe(NAME_LAYOUT.Curved);
    expectOnLand(name, land);
  });

  it.each([
    ['L 字', [ring([[0, 0], [30, 0], [30, 8], [8, 8], [8, 26], [0, 26]])]],
    ['S 字', [band((u) => [40 * u, 9 * Math.sin(2 * Math.PI * u)], 3.4)]],
    ['穴のある', [box(0, 0, 30, 24), box(8, 6, 22, 18)]],
  ])('%s土地で、字が境にも穴にも掛からない', (_, land) => {
    const name = placed([land], 'エル大公国');
    expect(text(name)).toBe('エル大公国');
    expectOnLand(name, land);
  });

  it('曲げた名前と傾けた名前は、平均の傾きが 60 度を超えない', () => {
    for (const slope of [1, 2, 4, 8]) {
      const land = [band((u) => [20 * u, 20 * slope * u], 4)];
      const name = placed([land], 'デーレ共和国');
      const tilt = angles(name).reduce((a, b) => a + b, 0) / name.glyphs.length;
      if (name.layout !== NAME_LAYOUT.Vertical) expect(Math.abs(tilt)).toBeLessThanOrEqual(60.5);
    }
  });
});

describe('離れた土地と、世界の端', () => {
  it('離れた土地がある地物の名前は、いちばん大きい土地に 1 つだけ置く', () => {
    const main = [box(0, 0, 30, 20)];
    const name = placed([[box(60, 0, 70, 8)], main], 'デーレ国');
    expectOnLand(name, main);
  });

  it('極に近い離島は、地図の上で大きく見えても、本土を群島にしない（B1064）', () => {
    // 地図の平面では本土が 7 割に満たないが、地球の上では 8 割を超える。
    const main = [band((u) => [5 + 24 * u, 59 + 11 * Math.sqrt(u)], 1.6)];
    const islands = [[box(11, 77, 25, 80)], [box(14, 73, 16, 74)]];
    const name = placed([main, ...islands], 'ノルド国');
    expect(name).toEqual(placed([main], 'ノルド国'));
  });

  it('世界を一周する土地は、360 度の辺があっても、小さい離島より大きいとみなす（B1064）', () => {
    const polar = [box(-180, -90, 180, -70)];
    const name = placed([[box(0, 0, 6, 4)], polar], '南極国');
    expect(name).toEqual(placed([polar], '南極国'));
  });

  it('小さい島の集まりでは、島の並びに沿って、1 つの島に収まる字より大きく書く', () => {
    const islands = Array.from({ length: 7 }, (_, i) => [circle(5 * i, 6 * Math.sin((Math.PI * i) / 6), 2)]);
    const whole = placed(islands, 'クシダ諸島国');
    const single = placed([islands[0]!], 'クシダ諸島国');
    expect(whole.layout).toBe(NAME_LAYOUT.Curved);
    expect(whole.fontDeg).toBeGreaterThan(1.5 * single.fontDeg);
    const reach = 0.35 * whole.fontDeg;
    const touching = centers(whole).filter(({ lon, lat }) =>
      [[0, 0], [reach, reach], [reach, -reach], [-reach, reach], [-reach, -reach]].some(([dx, dy]) =>
        islands.some((piece) => inside(piece, lon + dx!, lat + dy!)),
      ),
    );
    expect(touching.length).toBeGreaterThan(whole.glyphs.length / 2);
  });

  it('日付変更線で切った土地は、つないだ土地と同じように置く', () => {
    const joined = placed([[box(165, 0, 195, 10)]], 'デーレ国');
    const cut = placed([[box(165, 0, 180, 10)], [box(-180, 0, -165, 10)]], 'デーレ国');
    expect(cut.layout).toBe(joined.layout);
    expect(cut.fontDeg / joined.fontDeg).toBeGreaterThan(0.9);
    const lon = ((cut.at.lon % 360) + 360) % 360;
    expect(Math.abs(lon - 180)).toBeLessThan(2);
  });

  /** 東経 180 度から `half` 度ずつ延びる、南北 `width` 度の斜めの国の半分。`turn` は経度のずれ。 */
  const slant = (from: number, to: number, width: number, turn: number): GeoRing =>
    ring([[from, 0.7 * (from - 180)], [to, 0.7 * (to - 180)], [to, 0.7 * (to - 180) + width], [from, 0.7 * (from - 180) + width]]
      .map(([lon, lat]) => [lon! - turn, lat!] as const));

  it.each<[string, GeoMultiPolygon]>([
    ['幅 100 度の国の、4 度四方の穴', [[box(130, 0, 180, 30), box(158, 13, 162, 17)], [box(-180, 0, -130, 30)]]],
    ['幅 60 度の国の、2.3 度四方の穴', [[box(150, 0, 180, 20), box(166.85, 8.85, 169.15, 11.15)], [box(-180, 0, -150, 20)]]],
    ['南北 0.2 度の斜めの国', [[slant(150, 180, 0.2, 0)], [slant(180, 210, 0.2, 360)]]],
  ])('日付変更線で切った国でも、字は穴に掛からず、国の外へ出ない: %s', (_, shape) => {
    const east = shape.flatMap((piece) => piece.map((r) => r.map((c) => ({ lon: c.lon < 0 ? c.lon + 360 : c.lon, lat: c.lat }))));
    const name = placed(shape, 'デーレ連邦');
    const lon = ((name.at.lon % 360) + 360) % 360;
    expectOnLand({ ...name, at: { ...name.at, lon } }, east);
  });

  it.each([0.1, 0.05, 0.01])('ますより細くて字を国の中に置けない国では、外へ出さずに、置かない: 南北 %s 度', (width) => {
    expect(place([[slant(150, 180, width, 0)], [slant(180, 210, width, 360)]], 'デーレ連邦').kind).toBe('tooSmall');
    expect(place([[slant(150, 210, width, 0)]], 'デーレ連邦').kind).toBe('tooSmall');
  });

  it('経度が何周ずれていても、同じ置き方で、その周に置く', () => {
    const here = placed([[box(0, 0, 30, 10)]], 'デーレ国');
    const far = placed([[box(720, 0, 750, 10)]], 'デーレ国');
    expect(far.fontDeg).toBeCloseTo(here.fontDeg, 6);
    expect(far.at.lon - here.at.lon).toBeCloseTo(720, 6);
  });

  it('世界の端まで届く横長の土地（極を囲む面・世界を一周する面の 1 周分）にも置ける', () => {
    const land = [box(-180, -90, 180, -70)];
    const name = placed([land], '南極連邦');
    expect(name.layout).toBe(NAME_LAYOUT.Level);
    expectOnLand(name, land);
  });
});

/** 長さ `length`・幅 `width` の斜めの針を `count` 本並べた地物。格子のます目の中心を通らず、塗れない。 */
const needles = (length: number, width: number, count: number): GeoMultiPolygon =>
  Array.from({ length: count }, (_, i) => [
    ring([[3 * i, 0], [3 * i + length, 0.7 * length], [3 * i + length, 0.7 * length + width], [3 * i, width]]),
  ]);

describe('細すぎて置けない土地', () => {
  it('置けないと分かったら、求めた大きさより小さい上限を返す', () => {
    let tooSmall = 0;
    for (const length of [2, 4, 8, 20, 40]) {
      for (const width of [0.00002, 0.0002, 0.0017, 0.007]) {
        for (const count of [2, 3, 6]) {
          const result = place(needles(length, width, count), 'デーレ国', 0.05);
          if (result.kind !== 'tooSmall') continue;
          tooSmall += 1;
          expect(result.largestFontDeg).toBeLessThan(0.05);
        }
      }
    }
    expect(tooSmall).toBeGreaterThan(0);
  });
});

describe('細長い土地と、穴のある土地', () => {
  it.each([
    ['北', [box(-180, 89.35, 180, 90)]],
    ['南', [box(-180, -90, 180, -89.35)]],
    ['北（2 つの土地に分かれて接する形）', [box(-180, 89.35, -120, 90), box(-120, 89.35, 180, 90)]],
  ])('極を囲む高さ 0.65 度の国の名前も、いちばん大きい倍率で読める大きさで置く: %s', (_, pieces) => {
    const shape = pieces.map((piece) => [piece]);
    const result = place(shape, '燕', 11 / 50);
    if (result.kind !== 'placed') throw new Error('名前を置けなかった');
    expect(result.name.fontDeg).toBeGreaterThanOrEqual(11 / 50);
    expectOnLand(result.name, pieces);
  });

  it('細長い斜めの国の名前も、国の幅に見合う大きさで置く', () => {
    const land = [band((u) => [30 * u, 30 * u], 0.3)];
    const name = placed([land], 'デーレ国');
    expect(name.fontDeg).toBeGreaterThan(0.25);
    expectOnLand(name, land);
  });

  it.each([[60, 0.2], [60, 0.4], [85, 0.3], [30, 0.1], [20, 0.0017]])('ますより細い斜めの国でも、字を国の外へ出さない: 長さ %s 度・幅 %s 度', (length, width) => {
    const land = [ring([[0, 0], [length, length], [length, length + width], [0, width]])];
    const result = place([land], '燕');
    if (result.kind === 'placed') expectOnLand(result.name, land);
  });

  it.each([
    ['ほかの国が入る大きい穴', box(170, -26, 190, -14)],
    ['国のまん中を東西に走る、幅 1 度の穴', box(159, -20.5, 201, -19.5)],
  ])('字は穴に掛からない: %s', (_, hole) => {
    const land = [box(156, -30, 204, -10), hole];
    expectOnLand(placed([land], 'デーレ連邦'), land);
  });
});

describe('字の大きさの上限に届いた後', () => {
  const arc = (radius: number, half: number, reach: number): GeoRing[] =>
    [band((u) => [radius * Math.sin(reach * (2 * u - 1)), radius * Math.cos(reach * (2 * u - 1))], half)];

  it.each([
    [14, 2, 1.2, '弓張島王国'], [20, 3, 1.1, 'デーレ共和国'], [18, 2.5, 1.3, 'アクセル湾岸諸侯領国連邦'],
  ])('半径 %i 度の弧の国を拡大しても、字は土地の中に残る', (radius, half, reach, label) => {
    const land = arc(radius, half, reach);
    const name = placed([land], label);
    expect(name.layout).toBe(NAME_LAYOUT.Curved);
    expect(inside(land, name.at.lon, name.at.lat)).toBe(true);
    for (const zoom of [30, 50, 80, 120, 200, 1000]) {
      const fontDeg = Math.min(name.fontDeg, 110 / zoom);
      const capped = { ...cappedName(name, name.fontDeg / fontDeg), fontDeg };
      expect(text(capped)).toBe(label);
      expectOnLand(capped, land);
    }
  });

  it('まっすぐな名前は、並びを変えない。曲げた名前は、同じ割合なら同じ並びを返す', () => {
    const level = placed([[box(0, 0, 30, 10)]], 'デーレ国');
    expect(cappedName(level, 3)).toBe(level);
    const curved = placed([arc(14, 2, 1.2)], '弓張島王国');
    expect(cappedName(curved, 1)).toBe(curved);
    expect(cappedName(curved, 3)).toBe(cappedName(curved, 3));
  });
});

describe('名前と大きさ', () => {
  it('結合文字・異体字・絵文字を、見た目の 1 字ごとに置く', () => {
    const shapes: GeoMultiPolygon[] = [
      [[box(0, 0, 30, 10)]],
      [[box(0, 0, 6, 30)]],
      [[circle(0, 0, 10)]],
      [[band((u) => [16 * Math.cos(Math.PI * (0.9 - 0.8 * u)), 16 * Math.sin(Math.PI * (0.9 - 0.8 * u))], 3)]],
    ];
    const glyphs = ['葛\u{E0100}', 'か\u3099', '\u{1F1EF}\u{1F1F5}', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', '国'];
    for (const shape of shapes) expect(placed(shape, glyphs.join('')).glyphs.map((g) => g.text)).toEqual(glyphs);
  });

  it('1 字・2 字の名前は曲げない', () => {
    const land = [band((u) => [16 * Math.cos(Math.PI * (0.9 - 0.8 * u)), 16 * Math.sin(Math.PI * (0.9 - 0.8 * u))], 3)];
    for (const label of ['燕', '燕国']) {
      const name = placed([land], label);
      expect(name.layout).not.toBe(NAME_LAYOUT.Curved);
      expect(text(name)).toBe(label);
      expectOnLand(name, land);
    }
  });

  it('22 字の名前は 3 行までに折り返し、字を落とさない', () => {
    const label = 'アルラーク及び東方諸侯領連合王国臨時摂政政府';
    const name = placed([[box(0, 0, 30, 24)]], label);
    expect(name.layout).toBe(NAME_LAYOUT.Wrapped);
    expect(new Set(name.glyphs.map((g) => g.y.toFixed(3))).size).toBe(3);
    expect(text(name)).toBe(label);
  });

  it('字の範囲は、置いた字の全部を含む', () => {
    const { glyphs, extent } = placed([[circle(0, 0, 10)]], 'ラヴィエンド・ウィル同君王国');
    for (const g of glyphs) {
      expect(g.x - 0.5).toBeGreaterThanOrEqual(extent.left);
      expect(g.x + 0.5).toBeLessThanOrEqual(extent.right);
      expect(g.y - 0.5).toBeGreaterThanOrEqual(extent.top);
      expect(g.y + 0.5).toBeLessThanOrEqual(extent.bottom);
    }
  });

  it('どう置いても求めた大きさに届かない土地では、上限だけを返してすぐに終わる', () => {
    const steps = placeName([[box(0, 0, 4, 4)]], 'デーレ国', 10);
    let count = 0;
    let step = steps.next();
    for (; step.done !== true; step = steps.next()) count += 1;
    expect(step.value.kind).toBe('tooSmall');
    expect(step.value.largestFontDeg).toBeGreaterThan(2);
    expect(step.value.largestFontDeg).toBeLessThan(10);
    expect(count).toBeLessThan(5);
  });

  it.each([['半角の空白', '  '], ['全角の空白', '\u3000\u3000'], ['幅の無い空白', '\u200b\u2060\ufeff']])(
    '空白だけの名前は置かない: %s', (_, blank) => {
      expect(place([[box(0, 0, 30, 10)]], blank).kind).toBe('tooSmall');
    });

  it('形の無い面、面積の無い面、空の名前でも落ちない', () => {
    expect(place([], 'デーレ国').kind).toBe('tooSmall');
    expect(place([[]], 'デーレ国').kind).toBe('tooSmall');
    expect(place([[ring([[0, 0], [10, 0], [20, 0]])]], 'デーレ国').kind).toBe('tooSmall');
    expect(place([[box(0, 0, 30, 10)]], '').kind).toBe('tooSmall');
  });
});
