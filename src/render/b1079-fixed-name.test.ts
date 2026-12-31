// B1079 名前の配置と表示資格は、塗る輪の倍率段では変えない。
import { describe, expect, it } from 'vitest';
import type { GeoRing } from '../domain/geometry/types';
import { POINT_LOCATION } from '../domain/geometry/predicates';
import {
  circlingLabelPoint, circlingRing, developedRing, locateInWorldArea, oneTurnRings,
  ordinaryRing, type WorldArea,
} from '../domain/world-ring/world-ring';
import {
  buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES,
  ringCentroid, ringOccupancy, simplifyRing, lodToleranceForZoom, viewportWorldRect, type BuildOptions, type EvaluatedArea,
} from './feature-layer';
import { measureFixedLabel, labelHaloPx } from './label-extent';
import { glyphSeatFitsAt } from './visible-area-name';
import { placeName, type PlacedName } from './name-placement';

const stages = [1, 2, 4, 8, 16] as const;
const style = { fill: '#336699', stroke: '#112233', selectedColor: '#006688' };
const ring = (pairs: readonly (readonly [number, number])[]): GeoRing => pairs.map(([lon, lat]) => ({ lon, lat }));
const settings = (zoom: number, extra: Partial<BuildOptions> = {}): BuildOptions => ({
  camera: { centerLon: 0, centerLat: 0, zoom },
  viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
  sizes: DEFAULT_SCREEN_SIZES,
  thresholds: { ...DEFAULT_LABEL_THRESHOLDS, areaMinOccupancy: 0 },
  clip: false,
  ...extra,
});
const area = (shape: EvaluatedArea['shape'], world?: WorldArea): EvaluatedArea => ({
  kind: 'area', id: 'a', shape, label: 'A', selected: false, style, ...(world === undefined ? {} : { world }),
});
const names = (f: EvaluatedArea, o: BuildOptions) =>
  buildFeaturePrimitives([f], o).filter((p) => p.kind === 'label');
const dense: GeoRing = [
  ...Array.from({ length: 301 }, (_, i) => ({ lon: -15 + i / 10, lat: -10 })),
  { lon: 15, lat: 10 }, { lon: -15, lat: 10 },
];
const hole = ring([[-4,-2],[4,-2],[4,2],[-4,2]]);
const largeViewport = { widthCss: 8000, heightCss: 6000, devicePixelRatio: 1 };


describe('B1079: 固定名の表示資格を現在の倍率・画面高で測る',()=>{
  const thresholdOpts=(zoom:number,height:number,min:number)=>settings(zoom,{
    viewport:{widthCss:200,heightCss:height,devicePixelRatio:1},
    thresholds:{...DEFAULT_LABEL_THRESHOLDS,areaMinOccupancy:min},
  });
  it.each([false,true])('同じ輪の参照のまま倍率だけを変える（大きい倍率から %s）',reverse=>{
    const r=ring([[-40,-20],[40,-20],[0,20]]); // 面積1600度²、外接矩形はその2倍。
    const f=area([[r]]);
    const low=thresholdOpts(1,200,0.05);
    const high=thresholdOpts(1.25,200,0.05);
    const seq=reverse?[high,low,high]:[low,high,low];
    for(const o of seq){
      const expected=1600*o.camera.zoom**2/(o.viewport.widthCss*o.viewport.heightCss);
      expect(names(f,o)).toHaveLength(expected>=0.05?1:0);
      expect(ringOccupancy(r,o.camera,o.viewport)).toBeCloseTo(expected,10);
    }
  });
  it.each([false,true])('同じ輪の参照のまま画面高だけを変える（高い画面から %s）',reverse=>{
    const r=ring([[-40,-20],[40,-20],[0,20]]);
    const f=area([[r]]);
    const low=thresholdOpts(1,200,0.033);
    const high=thresholdOpts(1,300,0.033);
    const seq=reverse?[high,low,high]:[low,high,low];
    for(const o of seq){
      const expected=1600/(o.viewport.widthCss*o.viewport.heightCss);
      expect(names(f,o)).toHaveLength(expected>=0.033?1:0);
      expect(ringOccupancy(r,o.camera,o.viewport)).toBeCloseTo(expected,10);
    }
  });
});

describe('B1079: 固定名は描画の倍率段と離す', () => {
  it.each(stages)('普通の輪、穴、密集した飛び地: 段 %s の両側で元の平均と字の大きさを保つ', (boundary) => {
    const island = dense.map(({ lon, lat }) => ({ lon: lon + 80, lat: lat + 20 }));
    const f = area([[dense, hole], [island]]);
    const anchors = [ringCentroid(dense), ringCentroid(island)];
    const before = JSON.stringify(f);
    for (const zoom of [boundary * (1 - 1e-6), boundary, boundary * (1 + 1e-6)]) {
      const opts = settings(zoom, { viewport: largeViewport });
      const raw = names(f, { ...opts, lod: false });
      expect(raw.map(({ at }) => at)).toEqual(anchors);
      expect(names(f, { ...opts, lod: true })).toEqual(raw);
      expect(raw.map(({ fontPx }) => fontPx)).toEqual([12, 12]);
    }
    expect(JSON.stringify(f)).toEqual(before);
    const opts = settings(boundary, { viewport: largeViewport });
    const drawn = buildFeaturePrimitives([f], opts).find((p) => p.kind === 'shape')!;
    expect(drawn.pieces[0]![0]!.length).toBeLessThan(dense.length);
  });

  it.each(stages)('一周の輪・普通の輪・穴の混在: 段 %s の両側で位置を保つ', (boundary) => {
    const ordinary = ordinaryRing(dense);
    const north: WorldArea[number] = {
      outer: circlingRing(ring([[-150,45],[-30,48],[90,44]]), 'north'),
      holes: [ordinaryRing(ring([[-10,55],[10,55],[10,70],[-10,70]]))],
    };
    const world: WorldArea = [north, { outer: ordinary, holes: [ordinaryRing(hole)] }];
    const f = area(oneTurnRings(world), world);
    const anchors = [circlingLabelPoint(north), ringCentroid(developedRing(ordinary))];
    expect(locateInWorldArea(anchors[0]!, [north])).toBe(POINT_LOCATION.Inside);
    for (const zoom of [boundary * (1 - 1e-6), boundary, boundary * (1 + 1e-6)]) {
      const opts = settings(zoom, { viewport: largeViewport });
      const raw = names(f, { ...opts, lod: false });
      expect(raw.map(({ at }) => at)).toEqual(anchors);
      expect(names(f, { ...opts, lod: true })).toEqual(raw);
      expect(raw.map(({ fontPx }) => fontPx)).toEqual([12, 12]);
    }
  });

  it.each(stages)('段 %s で輪の間引きが占有率のしきい値を跨いでも、元の面積で出すかを決める', (boundary) => {
    const original = ring([[-20,-20],[20,-20],[20,20],[0,20.45],[-20,20]])
      .map(({ lon, lat }) => ({ lon: lon / boundary, lat: lat / boundary }));
    const simplified = simplifyRing(original, lodToleranceForZoom(boundary));
    expect(simplified.length).toBeLessThan(original.length);
    const opts = settings(boundary, { viewport: { widthCss: 200, heightCss: 200, devicePixelRatio: 1 } });
    const rawOccupancy = ringOccupancy(original, opts.camera, opts.viewport);
    const simplifiedOccupancy = ringOccupancy(simplified, opts.camera, opts.viewport);
    expect(rawOccupancy).toBeGreaterThan(simplifiedOccupancy);
    const f = area([[original]]);
    const middle = (rawOccupancy + simplifiedOccupancy) / 2;
    for (const zoom of [boundary * (1 - 1e-6), boundary, boundary * (1 + 1e-6)]) {
      const o = { ...opts, camera: { ...opts.camera, zoom }, thresholds: { ...opts.thresholds, areaMinOccupancy: middle } };
      expect(names(f, { ...o, lod: false })).toHaveLength(1);
      expect(names(f, { ...o, lod: true })).toEqual(names(f, { ...o, lod: false }));
      const tooHigh = { ...o, thresholds: { ...o.thresholds, areaMinOccupancy: rawOccupancy + 0.0001 } };
      expect(names(f, tooHigh)).toHaveLength(0);
    }
  });

  it('画面外の固定名は元の土地から移動先を選び、穴に字を置かない', () => {
    const outer: GeoRing = [
      ...Array.from({ length: 101 }, (_, i) => ({ lon: -40 + i * 0.8, lat: -30 })),
      { lon: 40, lat: 30 }, { lon: 35, lat: 30.25 }, { lon: -40, lat: 30 },
    ];
    const holeNear = ring([[15,-15],[30,-15],[30,15],[15,15]]);
    const f = area([[outer, holeNear]]);
    const atZoom = (zoom: number) => {
      const o = settings(zoom, {
        camera: { centerLon: 37, centerLat: 0, zoom },
        viewport: { widthCss: 60, heightCss: 64, devicePixelRatio: 1 },
      });
      const raw = names(f, { ...o, lod: false });
      expect(raw).toHaveLength(1);
      expect(names(f, { ...o, lod: true })).toEqual(raw);
      const label = raw[0]!;
      expect(label.at).not.toEqual(ringCentroid(outer));
      const measured = measureFixedLabel(f.label, label.fontPx);
      const halo = labelHaloPx(label.fontPx), width = measured.widthPx / 2;
      const height = (label.wrapped?.heightPx ?? label.fontPx) / 2;
      const box = { left: -width - halo, right: width + halo, top: -height - halo, bottom: height + halo };
      expect(glyphSeatFitsAt(label.at, box, [{ x:0,y:0,box }], viewportWorldRect(o.camera, o.viewport), zoom, f.shape)).toBe(true);
    };
    for (const z of [2, 2.000001, 4, 4.000001, 8, 8.000001, 16, 16.000001]) atZoom(z);
  });
});

describe('B1079: 土地に合わせる名前は raw のまま、字の大きさ・角度の決まりも保つ', () => {
  const world: WorldArea = [{
    outer: circlingRing(ring([[100,-55]]), 'south'),
    holes: [circlingRing(ring([[-120,-70]]), 'south')],
  }];
  const ordinary = area([[dense, hole]]);
  const circled = area(oneTurnRings(world), world);
  function place(f: EvaluatedArea): PlacedName {
    const job = placeName(f.shape, f.label, 0, f.world);
    for (;;) {
      const next = job.next();
      if (next.done) {
        if (next.value.kind !== 'placed') throw new Error('名前の配置が無い');
        return next.value.name;
      }
    }
  }
  it.each([ordinary, circled])('実際の名前配置は描画用輪ではなく元のshape/worldを読む (%#)', (f) => {
    const name = place(f);
    for (const zoom of stages.flatMap((b) => [b, b * (1 + 1e-6)])) {
      const opts = settings(zoom, {
        viewport: largeViewport,
        placeAreaName: (request, minFontDeg) => {
          expect(request.shape).toBe(f.shape);
          expect(request.world).toBe(f.world);
          expect(minFontDeg).toBe(11 / zoom);
          return name;
        },
      });
      const fitted = (lod: boolean) => buildFeaturePrimitives([f], { ...opts, lod }).filter((p) => p.kind === 'placedName');
      const raw = fitted(false);
      expect(fitted(true)).toEqual(raw);
      if (name.fontDeg * zoom < 11) expect(raw).toHaveLength(0);
      else {
        expect(raw).toHaveLength(1);
        expect(raw[0]!.name.at).toEqual(name.at);
        expect(raw[0]!.name.glyphs.map((g) => g.angle)).toEqual(name.glyphs.map((g) => g.angle));
        expect(raw[0]!.fontPx).toBe(Math.min(name.fontDeg * zoom, 110));
        expect(raw[0]!.uncapped).toBe(name);
      }
    }
  });
});
