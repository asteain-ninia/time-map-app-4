// 画面に入っている部分だけで測った大きさで、名前を出すかどうかを決める（FR-86 の「可視長」と「画面占有率」。B896）。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../domain/coordinate';
import type { GeoRing } from '../domain/geometry/types';
import { circlingRing, oneTurnRings, WHOLE_WORLD_RING, type WorldArea } from '../domain/world-ring/world-ring';

import type { Camera, Viewport } from './camera';
import {
  buildFeaturePrimitives,
  DEFAULT_LABEL_THRESHOLDS,
  DEFAULT_SCREEN_SIZES,
  pointsRect,
  type EvaluatedArea,
  type EvaluatedFeature,
  type EvaluatedLine,
} from './feature-layer';
import { visibleLengthPx, visibleRingAreaPx } from './visible-extent';
import { screenToWorld, type WorldPoint } from './vtransform';

const VP: Viewport = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };
const STYLE = { fill: '#3366cc', stroke: '#123456', selectedColor: '#00e5ff' };
type Pair = readonly [number, number];
const at = (list: readonly Pair[]): GeoRing => list.map(([lon, lat]) => createCoordinate(lon, lat));
const box = (west: number, south: number, east: number, north: number): GeoRing =>
  at([[west, south], [east, south], [east, north], [west, north]]);
const line = (...list: Pair[]): EvaluatedLine =>
  ({ kind: 'line', id: 'l', points: at(list), style: STYLE, label: '川', selected: false });
const area = (...rings: GeoRing[]): EvaluatedArea =>
  ({ kind: 'area', id: 'a', shape: rings.map((ring) => [ring]), style: STYLE, label: '国', selected: false });
const world = (land: WorldArea): EvaluatedArea => ({ ...area(), shape: oneTurnRings(land), world: land });
const names = (feature: EvaluatedFeature, camera: Camera, viewport = VP): number =>
  buildFeaturePrimitives([feature], {
    camera, viewport, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS,
  }).filter((p) => p.kind === 'label').length;

// 1 度 10px。画面は経度 -40〜40・緯度 -30〜30。線は 40px（4 度）、面は 1%（48 平方度）から名前を出す。
const CAM: Camera = { centerLon: 0, centerLat: 0, zoom: 10 };

describe('画面に入っている部分で、名前を出すかどうかを決める（FR-86）', () => {
  it('長い線でも、画面に入っている部分が短ければ名前を出さない', () => {
    expect(names(line([37, 0], [80, 0]), CAM)).toBe(0);
    expect(names(line([35, 0], [80, 0]), CAM)).toBe(1);
    // 両端とも画面の外で、間が画面を横切る線。
    expect(names(line([-80, 0], [80, 0]), CAM)).toBe(1);
  });

  it('広い面でも、画面に入っている部分が狭ければ名前を出さない', () => {
    expect(names(area(box(39.5, -100, 90, 100)), CAM)).toBe(0); // 0.5 × 60 = 30 平方度。
    expect(names(area(box(39, -100, 90, 100)), CAM)).toBe(1); // 60 平方度。
    // 頂点が 1 つも画面に無く、画面の全部を覆う面。
    expect(names(area(box(-100, -80, 100, 80)), CAM)).toBe(1);
  });

  it('外周と飛び地を別々に測る', () => {
    const feature = area(box(39.5, -60, 100, 60), box(0, 0, 10, 10));
    const [name] = buildFeaturePrimitives([feature], {
      camera: CAM, viewport: VP, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS,
    }).flatMap((p) => (p.kind === 'label' ? [p] : []));
    expect(names(feature, CAM)).toBe(1);
    expect(name!.at).toEqual({ lon: 5, lat: 5 });
  });

  it('地図を何周動かしても、日付変更線をまたいでも、答えは同じ', () => {
    const across = area(box(170, -10, 200, 10));
    const river = line([170, 0], [200, 0]);
    for (const turns of [-3, -1, 0, 1, 2]) {
      const camera: Camera = { ...CAM, centerLon: 185 + turns * 360 };
      expect([names(across, camera), names(river, camera)]).toEqual([1, 1]);
      const edge: Camera = { ...CAM, centerLon: 130.5 + turns * 360 }; // 右の端に 0.5 度だけ入る。
      expect([names(across, edge), names(river, edge)]).toEqual([0, 0]);
    }
  });

  it('世界を一周する土地は、画面のどの経度でも、周の境目でも、見えている分で決める', () => {
    const cap: WorldArea = [{ outer: circlingRing(at([[37, 60]]), 'north'), holes: [] }];
    for (const centerLon of [0, 37, 100, -143, 217, 400]) {
      expect(names(world(cap), { centerLon, centerLat: 80, zoom: 40 })).toBe(1);
      // 海岸線が画面の上の端から 0.5px だけ入る（1% は 6px）。
      expect(names(world(cap), { centerLon, centerLat: 60 - 7.5 + 0.0125, zoom: 40 })).toBe(0);
      expect(names(world([{ outer: WHOLE_WORLD_RING, holes: [] }]), { centerLon, centerLat: 0, zoom: 40 })).toBe(1);
    }
  });

  it('同じ土地が何周分も見えていても、1 度しか数えない', () => {
    // 1 度 0.5px。画面に 1600 度分（4 周半）が入る。面は 60 × 60 度で 900px²（0.19%）、線は 60 度で 30px。
    const far: Camera = { ...CAM, zoom: 0.5 };
    expect(names(area(box(-30, -30, 30, 30)), far)).toBe(0);
    expect(names(line([-30, 0], [30, 0]), far)).toBe(0);
  });
});

/** 画面の矩形の 1 辺ずつで切る（Sutherland–Hodgman）。本体と別の方法で面積を出す。 */
function clippedArea(ring: readonly WorldPoint[], west: number, east: number, south: number, north: number): number {
  const cut = (points: WorldPoint[], depth: (p: WorldPoint) => number): WorldPoint[] =>
    points.flatMap((b, i) => {
      const a = points[(i + points.length - 1) % points.length]!;
      const [da, db] = [depth(a), depth(b)];
      const t = da / (da - db);
      const crossing = { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t };
      if (db >= 0) return da >= 0 ? [b] : [crossing, b];
      return da >= 0 ? [crossing] : [];
    });
  let points = [...ring];
  points = cut(points, (p) => p.lon - west);
  points = cut(points, (p) => east - p.lon);
  points = cut(points, (p) => p.lat - south);
  points = cut(points, (p) => north - p.lat);
  return Math.abs(points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length]!;
    return sum + p.lon * q.lat - q.lon * p.lat;
  }, 0)) / 2;
}

/** 自分と交わらないリング（中心から見た角度の順に頂点を置き、隣の頂点までの角度は半周より小さい）。 */
const ringArb = fc
  .array(fc.record({ radius: fc.double({ min: 1, max: 60, noNaN: true }), step: fc.double({ min: 0.5, max: 1, noNaN: true }) }), { minLength: 4, maxLength: 12 })
  .chain((corners) => fc.record({ lon: fc.integer({ min: -180, max: 180 }), lat: fc.integer({ min: -60, max: 60 }) }).map((center) => {
    const total = corners.reduce((sum, { step }) => sum + step, 0);
    let angle = 0;
    return corners.map(({ radius, step }): WorldPoint => {
      angle += (step / total) * Math.PI * 2;
      return { lon: center.lon + radius * Math.cos(angle), lat: center.lat + radius * Math.sin(angle) };
    });
  }));
const cameraArb = fc.record({
  centerLon: fc.double({ min: -800, max: 800, noNaN: true }),
  centerLat: fc.double({ min: -90, max: 90, noNaN: true }),
  zoom: fc.double({ min: 0.5, max: 60, noNaN: true }),
});

/** 画面に見えている世界座標。1 周以上見えているときは 1 周分に限る。 */
function screen(camera: Camera): { west: number; east: number; south: number; north: number } {
  const nw = screenToWorld({ x: 0, y: 0 }, camera, VP);
  const se = screenToWorld({ x: VP.widthCss, y: VP.heightCss }, camera, VP);
  return { west: nw.lon, east: Math.min(se.lon, nw.lon + 360), south: se.lat, north: nw.lat };
}
const TURNS = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6];

describe('画面に入っている部分の長さと面積', () => {
  it('画面に収まる形では、全体の長さと面積になり、頂点の向きに依存しない', () => {
    const ring = box(-10, -10, 10, 10);
    const bounds = pointsRect(ring)!;
    for (const points of [ring, [...ring].reverse()]) expect(visibleRingAreaPx(points, bounds, CAM, VP)).toBeCloseTo(40000, 6);
    expect(visibleLengthPx(ring, bounds, CAM, VP)).toBeCloseTo(600, 6);
    expect(visibleLengthPx(ring, bounds, { ...CAM, zoom: 20 }, VP)).toBeCloseTo(1200, 6);
  });

  it('面積は、周ごとに画面の矩形で切った多角形の面積の合計と同じ', () => {
    let partial = 0;
    fc.assert(
      fc.property(ringArb, cameraArb, (ring, camera) => {
        const { west, east, south, north } = screen(camera);
        const expected = TURNS.reduce((sum, turn) =>
          sum + clippedArea(ring.map((p) => ({ ...p, lon: p.lon + turn * 360 })), west, east, south, north), 0) * camera.zoom ** 2;
        const whole = clippedArea(ring, -1e6, 1e6, -1e6, 1e6) * camera.zoom ** 2;
        const actual = visibleRingAreaPx(ring, pointsRect(ring)!, camera, VP);
        expect(Math.abs(actual - expected)).toBeLessThan(1e-6 * Math.max(1, whole));
        expect(actual).toBeLessThanOrEqual(whole * (1 + 1e-9));
        if (expected > whole * 0.01 && expected < whole * 0.99) partial += 1;
      }),
      { numRuns: 3000 },
    );
    // 部分的に見える例は3000試行で平均約318件しか出ない。下限は平均のすぐ下に置かず、シードを
    // 変えても下回りにくい所に置く（240件でも十分に通ったことの確認になる）。
    expect(partial).toBeGreaterThan(240);
  });

  it('長さは、線を細かく割って画面の中にある点の割合で測った長さとほぼ同じ', () => {
    let partial = 0;
    fc.assert(
      fc.property(ringArb, cameraArb, (points, camera) => {
        const { west, east, south, north } = screen(camera);
        const STEPS = 2000;
        let expected = 0;
        let whole = 0;
        for (let i = 1; i < points.length; i += 1) {
          const [a, b] = [points[i - 1]!, points[i]!];
          const length = Math.hypot(b.lon - a.lon, b.lat - a.lat);
          whole += length;
          for (let k = 0; k < STEPS; k += 1) {
            const t = (k + 0.5) / STEPS;
            const lat = a.lat + (b.lat - a.lat) * t;
            const lon = a.lon + (b.lon - a.lon) * t;
            const seen = west + ((((lon - west) % 360) + 360) % 360);
            if (lat >= south && lat <= north && seen <= east) expected += length / STEPS;
          }
        }
        const actual = visibleLengthPx(points, pointsRect(points)!, camera, VP) / camera.zoom;
        expect(Math.abs(actual - expected)).toBeLessThan(0.005 * whole + 1e-9);
        if (expected > whole * 0.02 && expected < whole * 0.98) partial += 1;
      }),
      { numRuns: 600 },
    );
    expect(partial).toBeGreaterThan(30);
  });

  it('まだ計測されていない画面・カメラと、つぶれた形では 0', () => {
    const ring = box(-10, -10, 10, 10);
    const bounds = pointsRect(ring)!;
    for (const zoom of [0, -1, Number.NaN]) expect(visibleRingAreaPx(ring, bounds, { ...CAM, zoom }, VP)).toBe(0);
    expect(visibleRingAreaPx(ring, bounds, { ...CAM, centerLon: Number.NaN }, VP)).toBe(0);
    expect(visibleRingAreaPx(ring, bounds, CAM, { ...VP, widthCss: 0 })).toBe(0);
    expect(visibleRingAreaPx(ring.slice(0, 2), bounds, CAM, VP)).toBe(0);
    expect(visibleLengthPx(ring.slice(0, 1), bounds, CAM, VP)).toBe(0);
  });
});
