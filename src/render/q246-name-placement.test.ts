// 第246キュー: 描画経路へ渡る輪と名前の位置を実際に比較する。
import { describe, expect, it } from 'vitest';
import { POINT_LOCATION } from '../domain/geometry/predicates';
import { circlingRing, locateInWorldArea, oneTurnRings, ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';
import { placeName, type PlacedName } from './name-placement';
import { NamePlanner } from './name-planner';
import { buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, type EvaluatedArea } from './feature-layer';

const ring = (points: readonly (readonly [number, number])[]): GeoRing => points.map(([lon, lat]) => ({ lon, lat }));
const box = (west: number, south: number, east: number, north: number): GeoRing =>
  ring([[west, south], [east, south], [east, north], [west, north]]);

function placed(shape: GeoMultiPolygon, label: string, world?: WorldArea): PlacedName {
  const steps = placeName(shape, label, 0, world);
  for (;;) {
    const step = steps.next();
    if (step.done) {
      if (step.value.kind !== 'placed') throw new Error('名前を置けなかった');
      return step.value.name;
    }
  }
}

function onLand(name: PlacedName, area: WorldArea): void {
  for (const g of name.glyphs) {
    const at = { lon: name.at.lon + g.x * name.fontDeg, lat: name.at.lat - g.y * name.fontDeg };
    expect(locateInWorldArea(at, area)).toBe(POINT_LOCATION.Inside);
    const reach = name.fontDeg * 0.4;
    for (const [dx, dy] of [[reach, 0], [-reach, 0], [0, reach], [0, -reach]] as const) {
      expect(locateInWorldArea({ lon: at.lon + dx, lat: at.lat + dy }, area)).not.toBe(POINT_LOCATION.Outside);
    }
  }
}

describe('B1126（第246 N1）: 一周する土地の穴', () => {
  it.each(['燕', '南極国', '南極の王国'] as const)('外周と経度の周が異なる普通の穴をよける（%s）', (label) => {
    const area: WorldArea = [{
      outer: circlingRing(ring([[100, -85], [-20, -60], [-140, -60]]), 'south'),
      holes: [ordinaryRing(ring([[-120, -62], [-40, -62], [-40, -88], [-120, -88]]))],
    }];
    const shape = oneTurnRings(area);
    const name = placed(shape, label, area);
    onLand(name, area);
  });

  it.each(['燕', '南極国'] as const)('一周する穴の始点が外周と違う場合も穴へ字を置かない（%s）', (label) => {
    const area: WorldArea = [{
      outer: circlingRing(ring([[100, -55]]), 'south'),
      holes: [circlingRing(ring([[-120, -70]]), 'south')],
    }];
    onLand(placed(oneTurnRings(area), label, area), area);
  });
});

describe('B1127（第246 N2）: 土地の面積', () => {
  it('穴の大きい片でなく、実際に大きい離れた土地へ置く', () => {
    const shape = [[box(0, 0, 20, 20), box(0.5, 0.5, 19.5, 19.5)], [box(30, 0, 40, 10)]];
    const name = placed(shape, '国');
    expect(name.at.lon).toBeGreaterThan(30);
    expect(name.at.lon).toBeLessThan(40);
  });
});

describe('B1128（第246 N3）: 位置が画面内の名前を残す', () => {
  const rendered = (shape: GeoMultiPolygon, centerLon: number, centerLat: number, zoom: number, label: string, clip: boolean) => {
    const f: EvaluatedArea = { kind: 'area', id: 'a', shape, label, selected: false,
      style: { fill: '#556677', stroke: '#113344', selectedColor: '#113344' } };
    const name = placed(shape, f.label);
    const camera = { centerLon, centerLat, zoom };
    return {
      name,
      primitives: buildFeaturePrimitives([f], {
        clip, camera, viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
        sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, placeAreaName: () => name,
      }).filter((p) => p.kind === 'placedName'),
    };
  };
  it.each([180, 0])('実計算で島の間に置かれた名前を拡大時も残す（経度%s）', (centerLon) => {
    const shape = centerLon === 180 ? [[box(174.5, 0, 179.5, 4)], [box(-179.5, 0, -174.5, 4)]]
      : [[box(-5.5, 0, -0.5, 4)], [box(0.5, 0, 5.5, 4)]];
    const label = 'クシダ諸島国';
    const name = placed(shape, label);
    const offset = name.at.lon - centerLon;
    expect(Math.abs(offset - Math.round(offset / 360) * 360)).toBeLessThan(0.2);
    const centerLat = name.at.lat;
    const full = rendered(shape, centerLon, centerLat, 2000, label, false);
    expect(full.primitives).toHaveLength(1);
    expect(rendered(shape, centerLon, centerLat, 2000, label, true).primitives).toEqual(full.primitives);
  });

  it('報告の2島・間隔24度では、実際は名前が島の上に置かれ、中央から離れている', () => {
    const shape = [[box(140, 0, 168, 15)], [box(-168, 0, -140, 15)]];
    const name = placed(shape, '国');
    const offset = name.at.lon - 180;
    expect(Math.abs(offset - Math.round(offset / 360) * 360)).toBeGreaterThan(12);
  });
});

describe('第246: 周のずれと面積の追加対照', () => {
  const fold = (lon: number): number => ((lon + 180) % 360 + 360) % 360 - 180;
  const moved = (r: GeoRing, offset: number, sign: number): GeoRing =>
    r.map(({ lon, lat }) => ({ lon: fold(lon + offset), lat: lat * sign }));

  it.each([1, -1] as const)('極側の穴と、外周を閉じる経線をまたぐ普通の穴を含む配置（極 %s）', (sign) => {
    const side = sign > 0 ? 'north' : 'south';
    for (const offset of [-170, -100, -1, 0, 60, 179]) {
      const outer = circlingRing(moved(ring([[100, 50]]), offset, sign), side);
      const seamHole = ordinaryRing(moved(box(72, 55, 128, 76), offset, sign));
      const poleHole = circlingRing(moved(ring([[-120, 80]]), offset, sign), side);
      const area: WorldArea = [{ outer, holes: [seamHole, poleHole] }];
      const shape = oneTurnRings(area);
      const snapshot = JSON.stringify(shape);
      for (const label of ['国', '諸島連邦']) onLand(placed(shape, label, area), area);
      expect(JSON.stringify(shape)).toBe(snapshot);
    }
  });

  it('世界の全部の外周の切れ目にまたがる穴があっても、土地でない所を増やさない', () => {
    const area: WorldArea = [{
      outer: circlingRing([], 'north'),
      holes: [ordinaryRing(ring([[170, -65], [-170, -65], [-170, 65], [170, 65]])),
        ordinaryRing(box(-30, -35, 30, 35))],
    }];
    const shape = oneTurnRings(area);
    onLand(placed(shape, '世界の国', area), area);
  });

  it('穴の輪の向きを逆にしても、土地の面積順で大きな島を選ぶ', () => {
    const outer = box(0, 0, 20, 20);
    const hole = box(0.5, 0.5, 19.5, 19.5);
    const island = box(30, 0, 40, 10);
    const a = placed([[outer, hole], [island]], '国');
    const b = placed([[island], [[...outer].reverse(), [...hole].reverse()]], '国');
    expect(a).toEqual(b);
  });

  it('形を合わせる名前を使わない場合、日付変更線の空白の島を描画候補に増やさない', () => {
    const f: EvaluatedArea = { kind: 'area', id: 'a', label: '島', selected: false,
      shape: [[box(174.5, 0, 179.5, 4)], [box(-179.5, 0, -174.5, 4)]],
      style: { fill: '#556677', stroke: '#113344', selectedColor: '#113344' } };
    const out = buildFeaturePrimitives([f], {
      camera: { centerLon: 180, centerLat: 2, zoom: 2000 },
      viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
      sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS,
    });
    expect(out).toEqual([]);
  });
});

it('世界の輪を持つ面の名前を予約し、その形で描いた字が穴に入らない', () => {
  const area: WorldArea = [{
    outer: circlingRing(ring([[100, -55]]), 'south'),
    holes: [circlingRing(ring([[-120, -70]]), 'south')],
  }];
  const f: EvaluatedArea = {
    kind: 'area', id: 'a', shape: oneTurnRings(area), world: area, label: '南極国', selected: false,
    style: { fill: '#556677', stroke: '#113344', selectedColor: '#113344' },
  };
  const pending: (() => void)[] = [];
  let clock = 0;
  const planner = new NamePlanner({
    schedule: (fn) => { pending.push(fn); return () => {}; },
    now: () => ++clock, onReady: () => {},
  });
  const draw = () => {
    planner.beginFrame();
    const prims = buildFeaturePrimitives([f], {
      camera: { centerLon: 0, centerLat: -65, zoom: 50 },
      viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
      sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS,
      placeAreaName: (a, min) => planner.placementOf({ id: a.id, shape: a.shape, name: a.label,
        ...(a.world === undefined ? {} : { world: a.world }) }, min),
    });
    planner.endFrame(false);
    return prims.filter((p) => p.kind === 'placedName');
  };
  expect(draw()).toHaveLength(0);
  for (let n = 0; pending.length > 0 && n < 1000; n += 1) pending.shift()!();
  expect(pending).toHaveLength(0);
  const names = draw();
  expect(names).toHaveLength(1);
  onLand(names[0]!.uncapped, area);
  planner.dispose();
});

it('B1128: 画面外の通常の島群は配置の計算を頼まない', () => {
  const shape = [[box(30, 0, 35, 4)], [box(36, 0, 41, 4)]];
  const features = Array.from({ length: 1000 }, (_, i): EvaluatedArea => ({
    kind: 'area', id: String(i), shape, label: '島群', selected: false,
    style: { fill: '#556677', stroke: '#113344', selectedColor: '#113344' },
  }));
  let requests = 0;
  const out = buildFeaturePrimitives(features, {
    camera: { centerLon: 180, centerLat: 2, zoom: 2000 },
    viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
    sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS,
    placeAreaName: () => { requests += 1; return null; },
  });
  expect(requests).toBe(0);
  expect(out).toEqual([]);
});
