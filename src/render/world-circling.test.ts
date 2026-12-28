// 世界を一周する輪を持つ面（技術方針 §6.27）の描画を、描いた画素で確かめる。
//
// 塗り: 画素の中心が土地の中なら 1 度だけ塗られ、外なら塗られない。輪郭線: 記録した頂点を結ぶ海岸線の上だけにある。
//
//   npx vitest run src/render/world-circling.test.ts

import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { POINT_LOCATION } from '../domain/geometry/predicates';
import {
  circlingRing,
  locateInWorldArea,
  oneTurnRings,
  ordinaryRing,
  WHOLE_WORLD_RING,
  WORLD_RING_KIND,
  type WorldArea,
  type WorldRing,
} from '../domain/world-ring/world-ring';

import type { Camera, Viewport } from './camera';
import {
  buildFeaturePrimitives,
  DEFAULT_LABEL_THRESHOLDS,
  selectVisibleFeatures,
  type EvaluatedArea,
} from './feature-layer';
import { distanceToSegment, rendererPair } from './ledger-canvas';
import type { DrawPrimitive } from './map-renderer';
import { screenToWorld, worldToScreen } from './vtransform';

type Pair = readonly [number, number];
const points = (...list: Pair[]): WorldCoordinate[] => list.map(([lon, lat]) => createCoordinate(lon, lat));
const SIZES = { pointRadiusPx: 5, strokeWidthPx: 1.5, labelFontPx: 12 };
const VIEWPORT: Viewport = { widthCss: 60, heightCss: 36, devicePixelRatio: 1 };

/** 途中で経度が戻る入り江のある海岸線。入り江は経度 180 度をまたぐ。 */
const BAY = points([-20, 45], [90, 40], [170, 42], [170, 50], [140, 50], [140, 55], [-160, 55], [-120, 42]);
const MANY = Array.from({ length: 90 }, (_, i) => createCoordinate(((i * 4 + 540) % 360) - 180, -55 + 6 * Math.sin(i * 1.7)));

/** 形。`coast` は、記録した頂点を続きの経度で書いた海岸線（一周の線は 1 周先の始点で終わる）。 */
interface Case {
  readonly area: WorldArea;
  readonly coast: readonly (readonly Pair[])[];
}
const closed = (ring: readonly Pair[]): Pair[] => [...ring, ring[0]!];
const circleAt = (lat: number): Pair[] => [[0, lat], [360, lat]];
const piece = (outer: WorldRing, ...holes: WorldRing[]) => ({ outer, holes });
const HOLE: Pair[] = [[170, 58], [190, 58], [190, 63], [170, 63]];
const BAY_COAST: Pair[] = [[-20, 45], [90, 40], [170, 42], [170, 50], [140, 50], [140, 55], [200, 55], [240, 42], [340, 45]];
const manyCoast: Pair[] = [...MANY.map((p, i): Pair => [i * 4, p.lat]), [360, MANY[0]!.lat]];

const CASES: Record<string, Case> = {
  '北極側・1 点': { area: [piece(circlingRing(points([37, 60]), 'north'))], coast: [circleAt(60)] },
  '南極側・1 点': { area: [piece(circlingRing(points([-170, -60]), 'south'))], coast: [circleAt(-60)] },
  '北極側・2 点': {
    area: [piece(circlingRing(points([-100, 50], [100, 65]), 'north'))],
    coast: [[[100, 65], [260, 50], [460, 65]]],
  },
  '北極側・3 点': {
    area: [piece(circlingRing(points([0, 60], [120, 50], [-120, 55]), 'north'))],
    coast: [[[0, 60], [120, 50], [240, 55], [360, 60]]],
  },
  '北極側・3 点（西回りの並び）': {
    area: [piece(circlingRing(points([-120, 55], [120, 50], [0, 60]), 'north'))],
    coast: [[[0, 60], [120, 50], [240, 55], [360, 60]]],
  },
  '南極側・多数の点': { area: [piece(circlingRing(MANY, 'south'))], coast: [manyCoast] },
  '入り江・一周の穴・普通の穴・穴の中の飛び地': {
    area: [
      piece(circlingRing(BAY, 'north'), circlingRing(points([5, 70]), 'north'), ordinaryRing(points([170, 58], [-170, 58], [-170, 63], [170, 63]))),
      piece(ordinaryRing(points([-30, 75], [30, 75], [30, 82], [-30, 82]))),
      piece(circlingRing(points([5, 86]), 'north')),
    ],
    coast: [BAY_COAST, circleAt(70), closed(HOLE), closed([[-30, 75], [30, 75], [30, 82], [-30, 82]]), circleAt(86)],
  },
  '世界の全部': { area: [piece(WHOLE_WORLD_RING)], coast: [] },
  '世界の全部・経度 180 度をまたぐ海と、その中の島': {
    area: [
      piece(WHOLE_WORLD_RING, ordinaryRing(points([170, 58], [-170, 58], [-170, 63], [170, 63])), ordinaryRing(points([-30, -75], [30, -75], [30, -20], [-30, -20]))),
      piece(ordinaryRing(points([-10, -60], [10, -60], [10, -40], [-10, -40]))),
    ],
    coast: [closed(HOLE), closed([[-30, -75], [30, -75], [30, -20], [-30, -20]]), closed([[-10, -60], [10, -60], [10, -40], [-10, -40]])],
  },
  '南側へ広い土地': { area: [piece(circlingRing(points([0, 20]), 'south'), circlingRing(points([9, -70]), 'south'))], coast: [circleAt(20), circleAt(-70)] },
};

/** 本番の形のキャッシュと同じく、変わらない面には同じ参照を渡す。 */
const SHAPES = new Map(Object.values(CASES).map(({ area }) => [area, oneTurnRings(area)]));
const feature = (area: WorldArea): EvaluatedArea => ({
  kind: 'area', id: 'A', shape: SHAPES.get(area)!, world: area, label: '', selected: false,
  style: { fill: '地', stroke: '岸', selectedColor: '選' },
});
const primitives = (area: WorldArea, camera: Camera, lod: boolean): DrawPrimitive[] =>
  buildFeaturePrimitives([feature(area)], { camera, viewport: VIEWPORT, sizes: SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod });
const coastLats = (area: WorldArea): number[] => {
  const lats = area.flatMap(({ outer, holes }) => [outer, ...holes].flatMap((ring) => ring.points.map((p) => p.lat)));
  return lats.length === 0 ? [0] : lats;
};

function camerasFor(area: WorldArea): Camera[] {
  const out: Camera[] = [];
  for (const centerLon of [0, 90, 180, -179.7, 365]) {
    // 何周分も見える縮小・全体・海岸だけ・極だけ・地図の端の外まで。
    for (const [zoom, lat] of [[0.05, 0], [0.17, 0], [0.4, 10], [3, coastLats(area)[0]!], [25, coastLats(area)[0]!], [25, 89.6], [25, -89.6]] as const) {
      out.push({ centerLon, centerLat: lat + 0.013, zoom });
    }
  }
  return out;
}

/**
 * 画素の中心ごとに、塗られたかどうかのフラグと、土地の内外・海岸線からの距離（画素）を渡し、`ok` が偽の
 * 画素を集める。
 */
function wrongPixels(
  cells: readonly string[], shown: Case, camera: Camera,
  ok: (cell: string, inside: boolean, fromCoast: number) => boolean,
): string[] {
  const wrong: string[] = [];
  const segments = shown.coast.flatMap((line) =>
    line.slice(1).flatMap((to, i) => {
      const project = (lon: number, lat: number): Pair => {
        const { x, y } = worldToScreen({ lon, lat }, camera, VIEWPORT);
        return [x, y];
      };
      const from = line[i]!;
      const halfSpan = VIEWPORT.widthCss / 2 / camera.zoom;
      const first = Math.floor((camera.centerLon - halfSpan) / 360) - 2;
      const last = Math.ceil((camera.centerLon + halfSpan) / 360) + 2;
      return Array.from({ length: last - first + 1 }, (_, k) => (first + k) * 360).map((turn) =>
        [project(from[0] + turn, from[1]), project(to[0] + turn, to[1])] as const);
    }));
  for (let y = 0; y < VIEWPORT.heightCss; y += 1) {
    for (let x = 0; x < VIEWPORT.widthCss; x += 1) {
      const world = screenToWorld({ x: x + 0.5, y: y + 0.5 }, camera, VIEWPORT);
      const inside = locateInWorldArea(createCoordinate(world.lon, world.lat), shown.area) === POINT_LOCATION.Inside;
      const fromCoast = Math.min(...segments.map(([a, b]) => distanceToSegment([x + 0.5, y + 0.5], a, b)));
      const cell = cells[y * VIEWPORT.widthCss + x]!;
      if (!ok(cell, inside, fromCoast)) wrong.push(`${String(x)},${String(y)} 「${cell}」 ${JSON.stringify(camera)}`);
    }
  }
  return wrong;
}

describe('一周の輪を持つ面の塗りと輪郭線', () => {
  it.each(Object.entries(CASES))('%s', (_, shown) => {
    for (const camera of camerasFor(shown.area)) {
      const { plain, draw } = rendererPair(VIEWPORT);
      draw(camera, primitives(shown.area, camera, false));
      expect(wrongPixels(plain.cells, shown, camera, (cell, inside, fromCoast) =>
        // 画素の中心が海岸線の真上にあるときは、内外が丸めで決まるので見ない。
        (fromCoast <= 1e-3 || cell.split('|fill:地').length - 1 === (inside ? 1 : 0)) &&
        (Math.abs(fromCoast - SIZES.strokeWidthPx / 2) <= 1e-3 ||
          cell.includes('|stroke:岸') === fromCoast < SIZES.strokeWidthPx / 2),
      )).toEqual([]);
    }
  });

  it('縮小表示で頂点を間引いても、海岸から離れた所の塗りは変わらない', () => {
    for (const shown of Object.values(CASES)) {
      for (const centerLon of [0, 90, 180]) {
        const camera: Camera = { centerLon, centerLat: 0.013, zoom: 0.4 };
        const { plain, draw } = rendererPair(VIEWPORT);
        draw(camera, primitives(shown.area, camera, true));
        expect(wrongPixels(plain.cells, shown, camera, (cell, inside, fromCoast) =>
          fromCoast <= 3 || cell === (inside ? '|fill:地' : ''))).toEqual([]);
      }
    }
  });
});

describe('一周の輪を持つ面と、描いた面のずらし描き', () => {
  it('地図を続けて動かしても、毎回描き直した絵と同じになる', () => {
    for (const shown of Object.values(CASES)) {
      for (const zoom of [0.17, 0.4, 3]) {
        const { plain, reused, layers, draw } = rendererPair(VIEWPORT);
        let camera: Camera = { centerLon: 3.21, centerLat: coastLats(shown.area)[0]! + 0.37, zoom };
        for (const [dx, dy] of [[0, 0], [1, 0], [17, 0], [17, 3], [-25, -9], [31, 0], [31, 5], [29, 0], [-7, 11]] as const) {
          camera = { ...camera, centerLon: camera.centerLon - dx / zoom, centerLat: camera.centerLat + dy / zoom };
          draw(camera, primitives(shown.area, camera, true));
          expect(reused.cells).toEqual(plain.cells);
        }
        expect(layers.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('一周の輪を持つ面の間引きと名前', () => {
  it('頂点が 1 つも画面に無くても、土地が見えていれば描く。土地の側に無ければ描かない', () => {
    const cap = feature(CASES['北極側・3 点']!.area);
    const visible = (centerLat: number): number =>
      selectVisibleFeatures([cap], { centerLon: 60, centerLat, zoom: 40 }, VIEWPORT, SIZES).length;
    expect([visible(89), visible(75), visible(20), visible(-80)]).toEqual([1, 1, 0, 0]);
  });

  it('名前は、どの形でも土地の中に置く', () => {
    for (const { area } of Object.values(CASES)) {
      const camera: Camera = { centerLon: 0, centerLat: 0, zoom: 1 };
      const labels = buildFeaturePrimitives([{ ...feature(area), label: '極地' }], {
        camera, viewport: VIEWPORT, sizes: SIZES, thresholds: { ...DEFAULT_LABEL_THRESHOLDS, areaMinOccupancy: 0 },
      }).flatMap((p) => (p.kind === 'label' ? [p] : []));
      expect(labels).toHaveLength(area.length);
      for (const { at } of labels) {
        expect(locateInWorldArea(createCoordinate(at.lon, at.lat), area)).toBe(POINT_LOCATION.Inside);
      }
    }
  });

  it('検査の形は、どれも一周の輪を持つ', () => {
    for (const { area } of Object.values(CASES)) {
      expect(area.some(({ outer }) => outer.kind === WORLD_RING_KIND.Circling)).toBe(true);
    }
  });
});
