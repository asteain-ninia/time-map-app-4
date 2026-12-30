import { describe, expect, it, vi } from 'vitest';
import { pointInPolygon, POINT_LOCATION } from '../domain/geometry/predicates';
import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';
import { circlingRing, oneTurnRings, ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import { type BuildOptions, buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, type EvaluatedArea, SELECTION_ROLE } from './feature-layer';
import type { LabelPrimitive, PlacedNamePrimitive } from './map-renderer';
import { NAME_LAYOUT, type PlacedName } from './name-placement';
import { Canvas2DMapRenderer, type LayerSurface } from './canvas2d-renderer';
import { FakeCanvasSurface } from './fake-canvas';
import { visibleNameSeat } from './visible-area-name';
import { worldToScreen } from './vtransform';

const ring = (points: readonly (readonly [number, number])[]): GeoRing => points.map(([lon, lat]) => ({ lon, lat }));
const box = (w: number, s: number, e: number, n: number) => ring([[w,s],[e,s],[e,n],[w,n]]);
const land = (shape: GeoMultiPolygon, world?: WorldArea): EvaluatedArea => ({
  kind: 'area', id: 'A', shape, ...(world ? { world } : {}), label: '王国', selected: false,
  style: { fill: '#ccccee', stroke: '#112233', selectedColor: '#00eeee' },
});
const opts = (lon: number, lat: number, extra: Partial<BuildOptions> = {}): BuildOptions => ({
  camera: { centerLon: lon, centerLat: lat, zoom: 40 },
  viewport: { widthCss: 400, heightCss: 320, devicePixelRatio: 1 },
  sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: false, ...extra,
});
const fixed = (feature: EvaluatedArea, options: BuildOptions) =>
  buildFeaturePrimitives([feature], options).filter((p): p is LabelPrimitive => p.kind === 'label');
const fit = (feature: EvaluatedArea, options: BuildOptions, name: PlacedName) =>
  buildFeaturePrimitives([feature], { ...options, placeAreaName: () => name })
    .filter((p): p is PlacedNamePrimitive => p.kind === 'placedName');
const placed = (lon = 0, lat = 0): PlacedName => ({
  layout: NAME_LAYOUT.Level, at: { lon, lat }, fontDeg: 4,
  glyphs: [{ text: '王', x: -0.5, y: 0, angle: 0, mirrored: false }, { text: '国', x: 0.5, y: 0, angle: 0, mirrored: false }],
  extent: { left: -1.1, right: 1.1, top: -0.55, bottom: 0.55 },
});

function inScreen(at: { lon: number; lat: number }, options: BuildOptions, halfWidth: number, halfHeight: number): void {
  const lon = at.lon + 360 * Math.round((options.camera.centerLon - at.lon) / 360);
  const screen = worldToScreen({ ...at, lon }, options.camera, options.viewport);
  expect(screen.x + 1e-7).toBeGreaterThanOrEqual(halfWidth);
  expect(screen.x - 1e-7).toBeLessThanOrEqual(options.viewport.widthCss - halfWidth);
  expect(screen.y + 1e-7).toBeGreaterThanOrEqual(halfHeight);
  expect(screen.y - 1e-7).toBeLessThanOrEqual(options.viewport.heightCss - halfHeight);
}

describe('B907: 画面内の土地に面情報の名前を残す', () => {
  const country = land([[box(-30, -30, 30, 30)]]);
  it.each([[20, 0], [-20, 0], [0, 20], [0, -20], [20,20]])('画面の端 (%s, %s)', (lon, lat) => {
    const options = opts(lon!, lat!);
    const [ordinary] = fixed(country, options);
    expect(ordinary).toBeDefined();
    inScreen(ordinary!.at, options, 12, 6);
    const name = placed();
    const [shaped] = fit(country, options, name);
    expect(shaped).toBeDefined();
    inScreen(shaped!.at ?? shaped!.name.at, options, 1.1 * shaped!.fontPx, 0.55 * shaped!.fontPx);
    expect(shaped!.name.glyphs).toBe(name.glyphs);
    expect(shaped!.uncapped).toBe(name);
  });
  it('中心の名前はそのままで、パンの境目を滑らかに通る', () => {
    const start = fixed(country, opts(0, 0))[0]!;
    expect(start.at).toEqual({ lon: 0, lat: 0 });
    let last = start.at.lon;
    for (let i = 0; i <= 100; ++i) {
      const o = opts(i * 0.1, 0);
      const p = fixed(country, o)[0]!;
      inScreen(p.at, o, 12, 6);
      expect(p.at.lon - last).toBeGreaterThanOrEqual(-1e-7);
      expect(p.at.lon - last).toBeLessThanOrEqual(0.300001);
      last = p.at.lon;
    }
  });
  it('見える飛び地から選び、大きな穴や海に移さない', () => {
    const country = land([[box(-45, -20, 5, 20)], [box(18, -8, 30, 8), box(21, -3, 27, 3)]]);
    const o = opts(24, 0);
    const name = placed(-20, 0);
    const p = fit(country, o, name)[0]!;
    expect(p).toBeDefined();
    const at = p.at ?? p.name.at;
    inScreen(at, o, 1.1 * p.fontPx, 0.55 * p.fontPx);
    const dx = 1.1 * p.fontPx / o.camera.zoom;
    const dy = 0.55 * p.fontPx / o.camera.zoom;
    expect(at.lon - dx >= 18 && at.lon + dx <= 30 && at.lat - dy >= -8 && at.lat + dy <= 8).toBe(true);
    expect(at.lon + dx <= 21 || at.lon - dx >= 27 || at.lat + dy <= -3 || at.lat - dy >= 3).toBe(true);
  });
  it('通常の輪と一周の輪は日付変更線の両側で同じように置く', () => {
    const seam = land([[box(150, -30, 210, 30)]]);
    for (const lon of [205, -155, 565]) {
      const o = opts(lon, 0);
      inScreen(fixed(seam, o)[0]!.at, o, 12, 6);
      const p = fit(seam, o, placed(180))[0]!;
      inScreen(p.at ?? p.name.at, o, 1.1 * p.fontPx, 0.55 * p.fontPx);
    }
    const world: WorldArea = [{ outer: circlingRing(ring([[100, 30]]), 'north'),
      holes: [ordinaryRing(ring([[170, 42], [-170, 42], [-170, 52], [170, 52]]))] }];
    const feature = land(oneTurnRings(world), world);
    const o = opts(180, 60);
    const name = placed(0, 60);
    const p = fit(feature, o, name)[0]!;
    expect(p).toBeDefined();
    inScreen(p.at ?? p.name.at, o, 1.1 * p.fontPx, 0.55 * p.fontPx);
  });

  it('世界一周の輪の真裏とその両側でも、わずかなパンで名前が飛ばない', () => {
    const world: WorldArea = [{ outer: circlingRing(ring([[0, 30]]), 'north'), holes: [] }];
    const feature = land(oneTurnRings(world), world);
    const name = placed(0, 60);
    const xs = [179.9, 180, 180.1, -179.9].map((lon) => {
      const o = opts(lon, 60);
      const p = fit(feature, o, name)[0]!;
      const at = p.at ?? p.name.at;
      inScreen(at, o, 1.1 * p.fontPx, 0.55 * p.fontPx);
      return worldToScreen({ lon: at.lon + 360 * Math.round((lon - at.lon) / 360), lat: at.lat }, o.camera, o.viewport).x;
    });
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1e-5);
  });
  it('凹形の半島は四隅だけが土地でも、文字の内部に海がある場所を避ける', () => {
    const piece = ring([[-30,-15], [30,-15], [30,15], [22,15], [22,-1], [21,-1], [21,15], [-30,15]]);
    // 右端に幅1°の細長い湾があり、画面の四隅は土地だが中央の文字は海に掛かる。
    const o = opts(21.5, 0);
    const f = land([[piece]]);
    const name = placed(0);
    const p = fit(f, o, name)[0]!;
    const at = p.at ?? p.name.at;
    const dx = 1.1 * p.fontPx / o.camera.zoom, dy = 0.55 * p.fontPx / o.camera.zoom;
    expect(at.lon + dx <= 21 || at.lon - dx >= 22 || at.lat + dy <= -1).toBe(true);
    inScreen(at, o, 1.1 * p.fontPx, 0.55 * p.fontPx);
  });
  it('占有率、字の最小サイズ、空名と選択の重なりの規則は変えない', () => {
    const o = opts(0, 0);
    expect(fixed(land([[box(0, 0, 0.1, 0.1)]]), o)).toHaveLength(0);
    expect(fit(country, o, { ...placed(), fontDeg: 0.1 })).toHaveLength(0);
    expect(fixed({ ...country, label: '' }, o)).toHaveLength(0);
    const child = { ...country, id: 'child', label: '州', selectionRole: SELECTION_ROLE.Selected };
    const parent = { ...country, selectionRole: SELECTION_ROLE.Ancestor };
    const moved = opts(20, 0);
    const out = buildFeaturePrimitives([parent, child], { ...moved, placeAreaName: (a) => placed(a.id === 'child' ? 0 : -10) })
      .filter((p) => p.kind === 'placedName');
    expect(out).toHaveLength(1);
  });
});

describe('B907: 描画と探索の裏取り', () => {
  it('実際に書く座標と周回も移し、名前の絵はパンで作り直さない', () => {
    const country = land([[box(150, -30, 210, 30)]]);
    const name = placed(180);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const first = opts(-155, 0);
      const target = new FakeCanvasSurface();
      const layers: FakeCanvasSurface[] = [];
      const renderer = new Canvas2DMapRenderer(target, {
        camera: first.camera, viewport: first.viewport,
        createLayer: () => { const s = new FakeCanvasSurface(); layers.push(s); return s as unknown as LayerSurface; },
      });
      const p = fit(country, first, name)[0]!;
      renderer.drawBatch({ primitives: [p] });
      expect(target.ctx.drawImages).toHaveLength(1);
      expect(layers).toHaveLength(1);
      expect(layers[0]!.ctx.fillTexts.map((t) => t.text)).toEqual(['王', '国']);
      const next = opts(-154.8, 0);
      const q = fit(country, next, name)[0]!;
      expect(q.name).toBe(p.name);
      expect(q.uncapped).toBe(p.uncapped);
      renderer.setCamera(next.camera);
      renderer.drawBatch({ primitives: [q] });
      expect(target.ctx.drawImages).toHaveLength(2);
      expect(layers[0]!.ctx.fillTexts).toHaveLength(2);
      const plain = new FakeCanvasSurface();
      const direct = new Canvas2DMapRenderer(plain, { camera: next.camera, viewport: next.viewport, createLayer: () => null });
      direct.drawBatch({ primitives: [q] });
      expect(plain.ctx.fillTexts.map((t) => t.text)).toEqual(['王', '国']);
      // 文字ごとの変換が移動後の画面中心付近かを確認する（元の経度180は画面外）。
      const transforms = plain.ctx.setTransforms.filter((t) => t[4] !== 0);
      expect(transforms.length).toBeGreaterThan(0);
      for (const t of transforms) {
        expect(t[4]).toBeGreaterThan(0);
        expect(t[4]).toBeLessThan(next.viewport.widthCss);
      }
    } finally { clock.mockRestore(); }
  });

  it('矩形の穴・凹みと不規則な画面を360通り計り、移した文字が海や穴に出ない', () => {
    let seed = 290;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    let found = 0;
    for (let i = 0; i < 360; i += 1) {
      const shift = i % 3 === 0 ? 360 : i % 3 === 1 ? -360 : 0;
      const notch = -6 + rnd() * 12;
      const outer = ring([[-20,-20],[20,-20],[20,20],[notch+1,20],[notch+1,2],[notch,2],[notch,20],[-20,20]]);
      const hole = box(-10, -9, -2, -5);
      const view = { minLon: shift - 16 + rnd()*30, maxLon: 0, minLat: -16 + rnd()*30, maxLat: 0 };
      view.maxLon = view.minLon + 2 + rnd()*15;
      view.maxLat = view.minLat + 2 + rnd()*15;
      const px = 10 + rnd()*60, py = 8 + rnd()*25;
      const at = visibleNameSeat({ lon: -35, lat: 25 }, { left: -px, right: px, top: -py, bottom: py }, view, 30, [[outer,hole]]);
      if (at === undefined) continue;
      found += 1;
      expect(at.lon - px / 30).toBeGreaterThanOrEqual(view.minLon - 1e-9);
      expect(at.lon + px / 30).toBeLessThanOrEqual(view.maxLon + 1e-9);
      expect(at.lat - py / 30).toBeGreaterThanOrEqual(view.minLat - 1e-9);
      expect(at.lat + py / 30).toBeLessThanOrEqual(view.maxLat + 1e-9);
      // 元の座標系に戻し、余白の内側の全81点を独立したドメイン内外判定で調べる。
      for (let x = -4; x <= 4; x += 1) for (let y = -4; y <= 4; y += 1) {
        const q = { lon: at.lon - shift + x * px / 150, lat: at.lat + y * py / 150 };
        expect(pointInPolygon(q, [outer, hole])).toBe(POINT_LOCATION.Inside);
      }
    }
    expect(found).toBeGreaterThan(300);
  });
});

it('B907: 緯度帯の索引は同じ帯のパンで全輪を読まず、帯を外れたら更新する', () => {
  const points = box(-40,-30,40,30).flatMap((a,i,all) =>
    Array.from({ length: 1250 }, (_,k) => {
      const b = all[(i+1)%all.length]!;
      return { lon: a.lon + (b.lon-a.lon)*k/1250, lat: a.lat+(b.lat-a.lat)*k/1250 };
    }));
  let reads = 0;
  const counted = new Proxy(points, { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/u.test(key)) reads += 1;
    return Reflect.get(target, key, receiver);
  } });
  const extent = { left:-25, right:25, top:-12, bottom:12 };
  const view = (lat: number) => ({ minLon: 22, maxLon: 32, minLat: lat-4, maxLat: lat+4 });
  const preferred = { lon:0, lat:0 };
  const first = visibleNameSeat(preferred, extent, view(0), 40, [[counted]]);
  expect(first).toBeDefined();
  expect(reads).toBeGreaterThanOrEqual(points.length);
  reads = 0;
  for (const lat of [0.1,0.3,-0.2,0.2]) {
    const seat = visibleNameSeat(preferred, extent, view(lat),40,[[counted]]);
    expect(seat).toEqual(visibleNameSeat(preferred, extent, view(lat),40,[[[...points]]]));
  }
  expect(reads).toBe(0);
  const seat = visibleNameSeat(preferred, extent, view(18),40,[[counted]]);
  expect(reads).toBeGreaterThanOrEqual(points.length);
  expect(seat).toEqual(visibleNameSeat(preferred,extent,view(18),40,[[[...points]]]));
  expect(visibleNameSeat(preferred,extent,view(18),40,[[box(0,0,2,2)]])).toBeUndefined();
});

it('B907: 世界の展開の索引を使い回しても、穴・極・周回をまたぐ画面は冷たい計算と一致する', () => {
  const world = (): WorldArea => [{ outer: circlingRing(ring([[100,40],[-140,34],[-20,45]]),'north'),
    holes: [circlingRing(ring([[-120,82]]),'north'), ordinaryRing(ring([[172,50],[-172,50],[-172,62],[172,62]]))] }];
  const original=world();
  const extent={left:-80,right:60,top:-20,bottom:25};
  for (const lon of [169,171,173,177,179,180,-179,181,185,189,210,570,-550,0,179]) {
    for (const lat of [49,49.1,50,60,62,70,80,83]) {
      const view={minLon:lon-5,maxLon:lon+5,minLat:lat-4,maxLat:lat+4};
      const preferred={lon:0,lat:65};
      const cached=visibleNameSeat(preferred,extent,view,40,oneTurnRings(original),original);
      const cold=world();
      expect(cached).toEqual(visibleNameSeat(preferred,extent,view,40,oneTurnRings(cold),cold));
    }
  }
});
