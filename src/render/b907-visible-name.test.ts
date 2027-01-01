import { describe, expect, it } from 'vitest';
import { pointInPolygon, POINT_LOCATION } from '../domain/geometry/predicates';
import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';
import { circlingRing, oneTurnRings, ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import { type BuildOptions, buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, type EvaluatedArea } from './feature-layer';
import type { LabelPrimitive, PlacedNamePrimitive } from './map-renderer';
import { NAME_LAYOUT, type PlacedName } from './name-placement';
import { fixedNameHalfVisible } from './name-visibility';
import { Canvas2DMapRenderer } from './canvas2d-renderer';
import { FakeCanvasSurface } from './fake-canvas';
import { NameRelocationSession } from './name-pan-seat';
import { mayHaveVisibleNameLand, visibleNameSeat } from './visible-area-name';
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
  });
  it('中心の名前はそのままで、パンの境目を滑らかに通る', () => {
    const start = fixed(country, opts(0, 0))[0]!;
    expect(start.at).toEqual({ lon: 0, lat: 0 });
    let last = start.at.lon;
    for (let i = 0; i <= 100; ++i) {
      const o = opts(i * 0.1, 0);
      const p = fixed(country, o)[0]!;
      if (i <= 50) expect(p.at).toEqual(start.at);
      else inScreen(p.at, o, 12, 6);
      expect(p.at.lon - last).toBeGreaterThanOrEqual(-1e-7);
      expect(p.at.lon - last).toBeLessThanOrEqual(0.600001);
      last = p.at.lon;
    }
  });
  it('日付変更線の両側で同じように置く', () => {
    const seam = land([[box(150, -30, 210, 30)]]);
    for (const lon of [205, -155, 565]) {
      const o = opts(lon, 0);
      inScreen(fixed(seam, o)[0]!.at, o, 12, 6);
    }
  });
  it('占有率、字の最小サイズ、空名の規則は変えない', () => {
    const o = opts(0, 0);
    expect(fixed(land([[box(0, 0, 0.1, 0.1)]]), o)).toHaveLength(0);
    expect(fit(country, o, { ...placed(), fontDeg: 0.1 })).toHaveLength(0);
    expect(fixed({ ...country, label: '' }, o)).toHaveLength(0);
  });
});

describe('B907: 探索の裏取り', () => {
  it.each([[0, 10], [-90, 90]])('B1063: 緯線の間だけ広がる土地に名前を置く（%i〜%i 度）', (minLat, maxLat) => {
    const outer = ring([[0,minLat],[1,minLat],[1,3.23],[6,3.23],[6,4.24],[1,4.24],[1,maxLat],[0,maxLat]]);
    const view = { minLon: 0, maxLon: 10, minLat, maxLat };
    const extent = { left: -40, right: 40, top: -10, bottom: 10 };
    const at = visibleNameSeat({ lon: -30, lat: 8 }, extent, view, 20, [[outer]]);
    expect(at?.lat).toBeGreaterThan(3.73);
    expect(at?.lat).toBeLessThan(3.74);
    expect(at?.lon).toBeGreaterThanOrEqual(2);
    expect(at?.lon).toBeLessThanOrEqual(4);
  });

  it('B1063: 斜めの辺の間でだけ名前が入る場所を、隣の周で見つける', () => {
    const outer = ring([[0,0],[5.68,3.73],[0,10]]);
    const view = { minLon: 360, maxLon: 370, minLat: 0, maxLat: 10 };
    const extent = { left: -25, right: 25, top: -5, bottom: 5 };
    const at = visibleNameSeat({ lon: -30, lat: 8 }, extent, view, 10, [[outer]]);
    expect(at).toBeDefined();
    expect(at!.lon).toBeGreaterThanOrEqual(362.5);
    expect(at!.lon + 2.5 - 360).toBeLessThanOrEqual(5.68 * (at!.lat - 0.5) / 3.73 + 1e-10);
    expect(at!.lon + 2.5 - 360).toBeLessThanOrEqual(5.68 * (9.5 - at!.lat) / 6.27 + 1e-10);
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

describe('B907: 一定の大きさの名前は、字の半分が見えていれば動かさない', () => {
  it('端・画面の半分・日付変更線を分ける', () => {
    const view = { minLon: 0, maxLon: 5, minLat: -5, maxLat: 5 };
    expect(fixedNameHalfVisible({lon:0,lat:0},{widthPx:40},40,view,40)).toBe(true);
    expect(fixedNameHalfVisible({lon:-0.001,lat:0},{widthPx:40},40,view,40)).toBe(false);
  });
});

it('名前の経度を基準に描く周を選び、何周も離れていても実描画する', () => {
  const surface=new FakeCanvasSurface();
  const o=opts(1441,0);
  const renderer=new Canvas2DMapRenderer(surface,{camera:o.camera,viewport:o.viewport,createLayer:()=>null});
  const name={...placed(1441),glyphs:[{text:'国',x:0,y:0,angle:0,mirrored:false}],extent:{left:-.6,right:.6,top:-.6,bottom:.6}};
  const p:PlacedNamePrimitive={kind:'placedName',name,uncapped:name,fontPx:30,fill:'#000000',halo:'#ffffff'};
  renderer.drawBatch({primitives:[p]});
  expect(surface.ctx.fillTexts).toHaveLength(1);
  const transforms=surface.ctx.setTransforms.filter(t=>t[4]!==0);
  expect(transforms.some(t=>Math.abs((t[4] ?? Infinity)-200)<1e-8&&Math.abs((t[5] ?? Infinity)-160)<1e-8)).toBe(true);
});

it('画面外の余白だけにある面は名前を探索しないが、日付変更線の複製は残す', () => {
  const shape:GeoMultiPolygon=[[box(175,0,185,10)]];
  expect(mayHaveVisibleNameLand(shape,{minLon:-181,maxLon:-179,minLat:2,maxLat:8})).toBe(true);
  expect(mayHaveVisibleNameLand(shape,{minLon:530,maxLon:540,minLat:2,maxLat:8})).toBe(true);
  expect(mayHaveVisibleNameLand(shape,{minLon:-174,maxLon:-170,minLat:2,maxLat:8})).toBe(false);
  expect(mayHaveVisibleNameLand(shape,{minLon:-181,maxLon:-179,minLat:11,maxLat:15})).toBe(false);
});

describe('動かした面情報の名前が、行き来しない', () => {
  /** 上下の海岸が波打つ、横に長い国。元の位置は、見ている所の西にある。 */
  const coast = Array.from({ length: 241 }, (_, i) => {
    const lon = -60 + i / 2;
    return [lon, 3 + 1.2 * Math.sin(lon * 1.7) + 0.8 * Math.sin(lon * 4.1)] as const;
  });
  const wavy = land([[ring([...coast, ...[...coast].reverse().map(([lon, lat]) => [lon, lat - 5 - Math.cos(lon * 2.3)] as const)])]]);
  /** カメラを順に動かしたときの、名前の位置。1 コマごとに履歴を引き継ぐ。 */
  const seats = (cameras: readonly (readonly [number, number, number])[]) => {
    const nameRelocations = new NameRelocationSession();
    return cameras.map(([centerLon, centerLat, zoom]) => {
      nameRelocations.beginFrame();
      const at = fixed(wavy, { ...opts(0, 0), camera: { centerLon, centerLat, zoom }, nameRelocations })[0]!.at;
      nameRelocations.endFrame();
      return at;
    });
  };

  it('少しずつ縮小しても、3px より大きく動いてから 6 コマのうちに引き返さない', () => {
    const zooms = Array.from({ length: 160 }, (_, i) => 60 / 1.01 ** i);
    let moved = 0;
    const back: string[] = [];
    for (let lon = 15; lon <= 45; lon += 1.5) for (const lat of [-2, -1, 0, 1, 2]) {
      const at = seats(zooms.map((zoom) => [lon, lat, zoom] as const));
      const px = (i: number, j: number): number => Math.hypot(at[i]!.lon - at[j]!.lon, at[i]!.lat - at[j]!.lat) * zooms[j]!;
      for (let i = 1; i < at.length; i += 1) {
        const step = px(i - 1, i);
        if (step > 0) moved += 1;
        if (step <= 3) continue;
        for (let j = i + 1; j <= i + 6 && j < at.length; j += 1) {
          if (px(i - 1, j) < step / 2) { back.push(`中心 ${lon}, ${lat} の ${i} コマ目`); break; }
        }
      }
    }
    expect(back).toEqual([]);
    expect(moved).toBeGreaterThan(100);
  });

  it('地図を動かして画面から出た名前は、画面の端に付けたままにせず、履歴の無いときと同じ所へ置き直す', () => {
    const cameras = Array.from({ length: 120 }, (_, i) => [10 + i * 0.2, 0, 40] as const);
    const at = seats(cameras);
    let replaced = 0;
    at.forEach((p, i) => {
      if (i === 0 || p === at[i - 1]) return;
      replaced += 1;
      expect(p).toEqual(fixed(wavy, opts(cameras[i]![0], 0))[0]!.at);
    });
    expect(replaced).toBeGreaterThan(3);
  });
});
