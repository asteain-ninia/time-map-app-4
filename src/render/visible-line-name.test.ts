// 線情報の名前を、画面に見えている部分の中へ動かす（FR-86。B907）。
import { describe, expect, it } from 'vitest';

import { type BuildOptions, buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, type EvaluatedLine } from './feature-layer';
import type { LabelPrimitive } from './map-renderer';
import { NameRelocationSession } from './name-pan-seat';
import type { WorldPoint } from './vtransform';

type Pair = readonly [number, number];
const VP = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };
const line = (list: readonly Pair[], label = '大運河'): EvaluatedLine => ({
  kind: 'line', id: 'L', points: list.map(([lon, lat]) => ({ lon, lat })), label, selected: false,
  style: { fill: '#ccccee', stroke: '#112233', selectedColor: '#00eeee' },
});
const opts = (centerLon: number, centerLat: number, zoom = 20, extra: Partial<BuildOptions> = {}): BuildOptions => ({
  camera: { centerLon, centerLat, zoom }, viewport: VP,
  sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, ...extra,
});
const nameOf = (feature: EvaluatedLine, o: BuildOptions): LabelPrimitive | undefined =>
  buildFeaturePrimitives([feature], o).find((p): p is LabelPrimitive => p.kind === 'label');

/** 描かれる字の四辺（画面の px）。左寄せで、字の下端の線が基準。画面の中央に最も近い周で数える。 */
function boxOnScreen(name: LabelPrimitive, { camera }: BuildOptions) {
  const lon = name.at.lon + 360 * Math.round((camera.centerLon - name.at.lon) / 360);
  const x = 400 + (lon - camera.centerLon) * camera.zoom;
  const y = 300 - (name.at.lat - camera.centerLat) * camera.zoom;
  const pitch = name.wrapped?.pitchPx ?? 0;
  const width = name.wrapped?.widthPx ?? name.text.length * name.fontPx;
  return { x, y, left: x, right: x + width, top: y - pitch / 2 - name.fontPx, bottom: y + pitch / 2 };
}
function expectWhole(name: LabelPrimitive, o: BuildOptions): void {
  const b = boxOnScreen(name, o);
  expect(b.left).toBeGreaterThanOrEqual(-1e-6);
  expect(b.right).toBeLessThanOrEqual(VP.widthCss + 1e-6);
  expect(b.top).toBeGreaterThanOrEqual(-1e-6);
  expect(b.bottom).toBeLessThanOrEqual(VP.heightCss + 1e-6);
}
/** 字を囲む長方形（縁取りと字の下の余白で 6px 広げる）に、線のどれかの周が入っているか。 */
function touchesLine(name: LabelPrimitive, feature: EvaluatedLine, o: BuildOptions): boolean {
  const b = boxOnScreen(name, o);
  for (let i = 1; i < feature.points.length; i += 1) {
    const p = feature.points[i - 1]!, q = feature.points[i]!;
    for (let k = -5; k <= 5; k += 1) for (let s = 0; s <= 2000; s += 1) {
      const x = 400 + (p.lon + (q.lon - p.lon) * s / 2000 + 360 * k - o.camera.centerLon) * o.camera.zoom;
      const y = 300 - (p.lat + (q.lat - p.lat) * s / 2000 - o.camera.centerLat) * o.camera.zoom;
      if (x >= b.left - 6 && x <= b.right + 6 && y >= b.top - 6 && y <= b.bottom + 6) return true;
    }
  }
  return false;
}
function expectSeated(feature: EvaluatedLine, o: BuildOptions): LabelPrimitive {
  const name = nameOf(feature, o)!;
  expect(name).toBeDefined();
  expectWhole(name, o);
  expect(touchesLine(name, feature, o)).toBe(true);
  return name;
}

// 画面は経度 40 度・緯度 30 度分。
const RIVER = line([[-100, -40], [0, 0], [100, 40]]);

describe('B907: 線情報の名前を、見えている部分の中へ動かす', () => {
  it('中央の頂点が画面の外なら、画面に見えている線のそばへ、名前の全体を入れる', () => {
    for (const lon of [-70, -30, 30, 70]) expectSeated(RIVER, opts(lon, lon * 0.4));
  });

  it('元の位置で名前の全体が入る間は動かさず、端で切れたら少しだけ寄せる', () => {
    for (const [lon, lat] of [[0, 0], [19, 0], [-17, 0], [0, 14], [0, -14]] as const) {
      expect(nameOf(RIVER, opts(lon, lat))!.at).toEqual({ lon: 0, lat: 0 });
    }
    // 右端で 1 字分切れる。
    const o = opts(-18.8, 0);
    const moved = expectSeated(RIVER, o);
    expect(moved.at).not.toEqual({ lon: 0, lat: 0 });
    expect(Math.abs(moved.at.lon) * 20).toBeLessThan(30);
  });

  it('画面の端に沿う線でも、名前を画面の中へ寄せる', () => {
    expectSeated(line([[-100, 14.9], [0, 14.9], [100, 14.9]]), opts(50, 0));
    expectSeated(line([[-100, -14.95], [0, -14.95], [100, -14.95]]), opts(50, 0));
    expectSeated(line([[19.5, -80], [19.5, 0], [19.5, 80]]), opts(0, 40));
    expectSeated(line([[-19.95, -80], [-19.95, 0], [-19.95, 80]]), opts(0, 40));
  });

  it('2 行に分けた名前も、全体を入れる', () => {
    const o = opts(60, 24);
    const name = expectSeated({ ...RIVER, label: 'シベリア鉄道の本線と支線とバイカル湖の岸を回る古い線路' }, o);
    expect(name.wrapped?.lines).toHaveLength(2);
  });

  it('画面に少しだけ入っている線は、しきい値から出し、その近くに置く', () => {
    const corner = line([[-60, 14], [-40, 14], [-17.9, 14]]);
    expectSeated(corner, opts(0, 0));
    expect(nameOf(line([[-60, 14], [-40, 14], [-18.1, 14]]), opts(0, 0))).toBeUndefined();
  });

  it('日付変更線をまたぐ線は、どの周から見ても同じ所に置く', () => {
    const seam = line([[150, 0], [160, 2], [210, 0]]);
    const seats = [195, -165, 555, -525].map((lon) => {
      const o = opts(lon, 0);
      const b = boxOnScreen(expectSeated(seam, o), o);
      return [b.x, b.y];
    });
    for (const seat of seats) {
      expect(seat[0]).toBeCloseTo(seats[0]![0]!, 6);
      expect(seat[1]).toBeCloseTo(seats[0]![1]!, 6);
    }
  });

  it('経度を一周する線は、どこを見ても名前が読め、同じ線が何周分も見える画面でも全体を入れる', () => {
    const circle = line([[-180, 10], [-90, 20], [0, 10], [90, -20], [180, 10]]);
    for (let lon = -540; lon <= 540; lon += 30) {
      const turned = ((lon + 180) % 360 + 360) % 360 - 180;
      const lat = turned < -90 ? 20 - (-90 - turned) / 9 : turned < 0 ? 20 - (turned + 90) / 9
        : turned < 90 ? 10 - turned / 3 : -20 + (turned - 90) / 3;
      expectSeated(circle, opts(lon, lat));
    }
    // 画面は 800 度分。中央の頂点は画面の上に出ていて、線の低い所だけが見える。
    expectSeated(line([[-180, 80], [-90, -80], [0, 80], [90, -80], [180, 80]]), opts(30, -300, 1));
  });

  it('名前が画面より大きいときは、元の位置に描く', () => {
    const o = { ...opts(50, 20), viewport: { widthCss: 45, heightCss: 600, devicePixelRatio: 1 } };
    expect(nameOf({ ...RIVER, label: '大運河線' }, o)!.at).toEqual({ lon: 0, lat: 0 });
  });
});

describe('B907: 動かした線情報の名前が、行き来しない', () => {
  const MEANDER = line(Array.from({ length: 401 }, (_, i): Pair => {
    const t = i / 400;
    return [-60 + 120 * t + 4 * Math.sin(t * 90), 12 * Math.sin(t * 25) + 3 * Math.cos(t * 160)];
  }));
  /** カメラを順に動かしたときの、名前の位置（地図の座標）。1 コマごとに履歴を引き継ぐ。 */
  function seats(feature: EvaluatedLine, cameras: readonly (readonly [number, number, number])[]): (WorldPoint | undefined)[] {
    const nameRelocations = new NameRelocationSession();
    return cameras.map(([lon, lat, zoom]) => {
      nameRelocations.beginFrame();
      const at = nameOf(feature, opts(lon, lat, zoom, { nameRelocations }))?.at;
      nameRelocations.endFrame();
      return at;
    });
  }
  /** 3px より大きく離れてから、6 コマ以内に 1px 以内へ戻った回数。 */
  function returns(at: readonly (WorldPoint | undefined)[], zoomOf: (i: number) => number): number {
    const px = (i: number, j: number): number => {
      const a = at[i], b = at[j];
      return a === undefined || b === undefined ? NaN : Math.hypot(a.lon - b.lon, a.lat - b.lat) * zoomOf(j);
    };
    let count = 0;
    for (let i = 1; i < at.length; i += 1) {
      if (!(px(i - 1, i) > 3)) continue;
      for (let j = i + 1; j <= i + 6 && j < at.length; j += 1) if (px(i - 1, j) <= 1) { count += 1; break; }
    }
    return count;
  }

  it('蛇行する川を少しずつ拡大・縮小しても、動かした所へすぐに戻らない', () => {
    let moved = 0;
    for (let lon = -50; lon <= 50; lon += 5) for (const lat of [-8, 0, 8]) {
      const zooms = Array.from({ length: 300 }, (_, i) => 10 * 1.01 ** i);
      for (const list of [zooms, [...zooms].reverse()]) {
        const at = seats(MEANDER, list.map((z) => [lon, lat, z] as const));
        moved += at.filter((p, i) => i > 0 && p !== undefined && at[i - 1] !== undefined && p !== at[i - 1]).length;
        expect(returns(at, (i) => list[i]!)).toBe(0);
      }
    }
    expect(moved).toBeGreaterThan(100);
  });

  it('端の近くで地図を行き来させても、一度動かした名前は全体が入る間そのまま置く', () => {
    const at = seats(MEANDER, [[30, 0, 20], [30.1, 0, 20], [30, 0.1, 20], [30.1, 0, 20], [30, 0, 20]]);
    for (const p of at) expect(p).toEqual(at[0]);
    expect(at[0]).not.toEqual(MEANDER.points[200]);
  });

  it('端で寄せた名前は、拡大して線から離れたら置き直す', () => {
    const edge = line([[-100, 14.95], [0, 14.95], [100, 14.95]]);
    const nameRelocations = new NameRelocationSession();
    const draw = (o: BuildOptions): LabelPrimitive => {
      nameRelocations.beginFrame();
      const name = nameOf(edge, o)!;
      nameRelocations.endFrame();
      return name;
    };
    const first = draw(opts(50, 0, 20, { nameRelocations })).at;
    const near = opts(first.lon, first.lat, 200, { nameRelocations });
    expect(touchesLine(draw(near), edge, near)).toBe(true);
  });

  it('元の位置で全体が入ったら、元の位置へ戻す', () => {
    const at = seats(MEANDER, [[30, 0, 20], [5, 0, 20]]);
    expect(at[1]).toEqual(MEANDER.points[200]);
  });
});
