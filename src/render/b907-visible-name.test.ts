import { describe, expect, it, vi } from 'vitest';
import { pointInPolygon, POINT_LOCATION } from '../domain/geometry/predicates';
import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';
import { circlingRing, oneTurnRings, ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import { type BuildOptions, buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, type EvaluatedArea, SELECTION_ROLE } from './feature-layer';
import type { LabelPrimitive, PlacedNamePrimitive } from './map-renderer';
import { NAME_LAYOUT, placeName, nameRelocationLand, type PlacedName } from './name-placement';
import { fixedNameHalfVisible, placedNameHalfVisible } from './name-visibility';
import { Canvas2DMapRenderer, type LayerSurface } from './canvas2d-renderer';
import { FakeCanvasSurface } from './fake-canvas';
import { mayHaveVisibleNameLand, visibleNameSeat } from './visible-area-name';
import * as visibleArea from './visible-area-name';
import { NamePlanner } from './name-planner';
import { NameRelocationSession, panNameSeat } from './name-pan-seat';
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
      if (i <= 50) expect(p.at).toEqual(start.at);
      else inScreen(p.at, o, 12, 6);
      expect(p.at.lon - last).toBeGreaterThanOrEqual(-1e-7);
      expect(p.at.lon - last).toBeLessThanOrEqual(0.600001);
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
    // 微小パンの共通領域は2px単位。日付変更線ではその幅より大きく飛ばない。
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(2.00001);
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

function planName(shape: GeoMultiPolygon, label: string, world?: WorldArea): PlacedName {
  const plan = placeName(shape, label, 0, world);
  let next = plan.next();
  while (!next.done) next = plan.next();
  if (next.value.kind !== 'placed') throw new Error('名前が置けない');
  return next.value.name;
}

function ribbon(center: (u: number) => readonly [number, number], half: number, n = 80): GeoRing {
  const banks: [number, number][][] = [[], []];
  for (let i = 0; i <= n; i += 1) {
    const u = i / n;
    const [x, y] = center(u);
    const a = center(Math.max(0, u - 0.0001)), b = center(Math.min(1, u + 0.0001));
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    for (const [j, sign] of [1,-1].entries()) banks[j]!.push([x - sign * half * dy / len, y + sign * half * dx / len]);
  }
  return ring([...banks[0]!, ...banks[1]!.reverse()]);
}
describe('B907: 裁定に沿って字面の半分が見える期間は配置も大きさも変えない', () => {
  it('水平・傾いた字の箱の端、画面の半分、日付変更線を分ける', () => {
    const view = { minLon: 0, maxLon: 5, minLat: -5, maxLat: 5 };
    const one = { ...placed(), glyphs: [{ text:'国', x:0, y:0, angle:Math.PI/4, mirrored:false }] };
    expect(placedNameHalfVisible(one, 40, view, 40)).toBe(true);
    expect(placedNameHalfVisible({ ...one, at:{lon:-0.001,lat:0} }, 40, view, 40)).toBe(false);
    expect(placedNameHalfVisible({ ...one, at:{lon:360,lat:0} }, 40, view, 40)).toBe(true);
    expect(placedNameHalfVisible({ ...one, at:{lon:360.1,lat:10} }, 40, view, 40)).toBe(false);
    expect(fixedNameHalfVisible({lon:0,lat:0},{widthPx:40},40,view,40)).toBe(true);
    expect(fixedNameHalfVisible({lon:-0.001,lat:0},{widthPx:40},40,view,40)).toBe(false);
  });
  const cases = [
    { layout: NAME_LAYOUT.Tilted, label: '傾斜ラ国', shape: [[ribbon(u => [-11+22*u,-7+14*u], 5.7)]] },
    { layout: NAME_LAYOUT.Curved, label: '半月王国', shape: [[ribbon(u => [17*Math.cos(Math.PI*(.88-.76*u)),17*Math.sin(Math.PI*(.88-.76*u))], 3.1)]] },
    { layout: NAME_LAYOUT.Curved, label: '長江沿岸自由州', shape: [[ribbon(u => [-24+48*u,8*Math.sin(3*u)],1.9)]] },
  ];
  it.each(cases)('$label の曲げ・傾きの字を端に1px掛け、0.1度ずつパンする', ({ layout, label, shape }) => {
    const name = planName(shape, label);
    expect(name.layout).toBe(layout);
    const zoom=80/name.fontDeg;
    const left = Math.min(...name.glyphs.map(g => (g.x - (Math.abs(Math.cos(g.angle)) + Math.abs(Math.sin(g.angle))) / 2)*80));
    const feature = { ...land(shape), label };
    const center = name.at.lon + (320 + left + 1)/zoom;
    for (let i=-10; i<=10; i++) {
      const o=opts(center+i*.1,name.at.lat,{camera:{centerLon:center+i*.1,centerLat:name.at.lat,zoom},viewport:{widthCss:640,heightCss:480,devicePixelRatio:1}});
      const p=fit(feature,o,name)[0]!;
      expect(p).toBeDefined();
      expect(p.at).toBeUndefined();
      expect(p.fontPx).toBeCloseTo(80,8);
    }
  });
  it('名前を決めた格子に写らない細穴だけ除き、実際の形は保つ', () => {
    const x=-.112621779128;
    const outer=box(-20,-10,20,10);
    const thin: GeoMultiPolygon=[[outer,box(x-.02,-8,x+.02,8)]];
    const thick: GeoMultiPolygon=[[outer,box(x-.44194173824*.8,-8,x+.44194173824*.8,8)]];
    const small=planName(thin,'王国'), big=planName(thick,'王国');
    const a=nameRelocationLand(small,thin,undefined,20,80);
    expect(a.shape[0]).toHaveLength(1);
    expect(thin[0]).toHaveLength(2);
    expect(nameRelocationLand(big,thick,undefined,20,80).shape[0]).toHaveLength(2);
    expect(nameRelocationLand(small,thick,undefined,20,80).shape[0]).toHaveLength(2);
    const view={minLon:x-3,maxLon:x+3,minLat:-5,maxLat:5};
    const boxPx={left:-60,right:60,top:-20,bottom:20};
    expect(visibleNameSeat({lon:x-12,lat:0},boxPx,view,20,a.shape)).toBeDefined();
    expect(visibleNameSeat({lon:x-12,lat:0},boxPx,view,20,thick)).toBeUndefined();
  });
});

it('元の文字は全体の箱でなく1字ずつなら細い傾斜地に置ける', () => {
  const shape:GeoMultiPolygon=[[ribbon(u=>[-50+100*u,-30+60*u], 4)]];
  const name=planName(shape,'西南連邦王国沿海州');
  expect(name.layout).toBe(NAME_LAYOUT.Tilted);
  const o=opts(37.52220438,22.59162072,{camera:{centerLon:37.52220438,centerLat:22.59162072,zoom:40},
    viewport:{widthCss:960,heightCss:720,devicePixelRatio:1}});
  const p=fit({...land(shape),label:'西南連邦王国沿海州'},o,name)[0]!;
  expect(p.at).toBeDefined();
  expect(p.fontPx).toBe(110);
  // 中心から直線帯までの距離と、各字の回転外接箱を独立に検査する。
  const norm=Math.hypot(100,60);
  for(const g of p.name.glyphs) {
    const x=p.at!.lon+g.x*p.fontPx/40, y=p.at!.lat-g.y*p.fontPx/40;
    const half=(Math.abs(Math.cos(g.angle))+Math.abs(Math.sin(g.angle)))*p.fontPx/80+Math.max(2,p.fontPx/14)/40;
    for(const dx of [-half,half]) for(const dy of [-half,half]) {
      expect(Math.abs(60*(x+dx)-100*(y+dy))/norm).toBeLessThanOrEqual(4);
    }
  }
});
it('縮小する島でも、最小の11pxから大きくできる場所を探し直す', () => {
  const shape:GeoMultiPolygon=[[box(-40,-20,-10,20)],[box(19,-1.7,25,1.7)]];
  const name=planName(shape,'別島国');
  const p=fit({...land(shape),label:'別島国'},opts(22,0,{viewport:{widthCss:360,heightCss:260,devicePixelRatio:1}}),name)[0]!;
  expect(p.at).toBeDefined();
  expect(p.fontPx).toBeGreaterThan(25);
  expect(p.fontPx).toBeLessThan(110);
});
it('小さいパンで同じ内側領域を1度だけ読み、形・倍率・区間が変われば読み直す', () => {
  const name=placed(), shape:GeoMultiPolygon=[[box(-30,-30,30,30)]];
  const search=vi.fn((view:{minLon:number;maxLon:number;minLat:number;maxLat:number})=>({at:{lon:(view.minLon+view.maxLon)/2,lat:(view.minLat+view.maxLat)/2},fontPx:40}));
  const view=(x:number)=>({minLon:x-5,maxLon:x+5,minLat:-4,maxLat:4});
  const a=panNameSeat(name,shape,undefined,40,view(.01),40,search);
  const b=panNameSeat(name,shape,undefined,40,view(.03),40,search);
  expect(a).toEqual(b);expect(search).toHaveBeenCalledTimes(1);
  panNameSeat(name,shape,undefined,40,view(.06),40,search);expect(search).toHaveBeenCalledTimes(2);
  panNameSeat(name,[[box(-31,-30,30,30)]],undefined,40,view(.06),40,search);expect(search).toHaveBeenCalledTimes(3);
  panNameSeat(name,shape,undefined,41,view(.06),40,search);expect(search).toHaveBeenCalledTimes(4);
});

it('置き直した経度を基準に描く周を選び、元の経度が何周も離れていても実描画する', () => {
  const surface=new FakeCanvasSurface();
  const o=opts(1441,0);
  const renderer=new Canvas2DMapRenderer(surface,{camera:o.camera,viewport:o.viewport,createLayer:()=>null});
  const name={...placed(),glyphs:[{text:'国',x:0,y:0,angle:0,mirrored:false}],extent:{left:-.6,right:.6,top:-.6,bottom:.6}};
  const p:PlacedNamePrimitive={kind:'placedName',name,uncapped:name,at:{lon:1441,lat:0},fontPx:30,fill:'#000000',halo:'#ffffff'};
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

describe('B907: 拡大した穴や別の地物の上に名前を置かない', () => {
  const x=-80+74*(160/(64*Math.sqrt(2))), y=40-14*(160/(64*Math.sqrt(2)));
  it.each([40,100,250])('元の格子で消えた島の穴でも倍率%sでは保持する', zoom => {
    const hole=box(x-.704,y-.326,x+.704,y+.326);
    const shape:GeoMultiPolygon=[[box(-80,-40,80,40),hole]];
    const sea=planName(shape,'海域');
    const islandShape:GeoMultiPolygon=[[hole]];
    const island=planName(islandShape,'島');
    const f={...land(shape),label:'海域',selectionRole:SELECTION_ROLE.Selected};
    const g={...land(islandShape),id:'island',label:'島'};
    const o=opts(x,y,{camera:{centerLon:x,centerLat:y,zoom},viewport:{widthCss:960,heightCss:720,devicePixelRatio:1}});
    const visible=buildFeaturePrimitives([f,g],{...o,placeAreaName:a=>a.id===f.id?sea:island});
    const p=visible.find((v):v is PlacedNamePrimitive=>v.kind==='placedName' && v.uncapped===sea);
    expect(p).toBeDefined();
    expect(p!.at).toBeDefined();
    expect(nameRelocationLand(sea,shape,undefined,zoom,110).shape[0]).toHaveLength(2);
    const at=p!.at!;
    // 各字を囲む箱が島の矩形と交差しないことを独立に確認する。
    for(const g of p!.name.glyphs) {
      const font=p!.fontPx/zoom, halo=Math.max(2,p!.fontPx/14)/zoom;
      const half=(Math.abs(Math.cos(g.angle))+Math.abs(Math.sin(g.angle)))*font/2+halo;
      const cx=at.lon+g.x*font,cy=at.lat-g.y*font;
      expect(cx+half<=x-.704+1e-7||cx-half>=x+.704-1e-7||cy+half<=y-.326+1e-7||cy-half>=y+.326-1e-7).toBe(true);
    }
  });
  it('0.8pxの空穴は無視するが、同じ穴に別の面が入ると字を掛けない', () => {
    const x=-20+77*(40/(64*Math.sqrt(2)));
    const hole=box(x-.02,-8,x+.02,8);
    const shape:GeoMultiPolygon=[[box(-20,-10,20,10),hole]];
    const name=planName(shape,'国');
    const f={...land(shape),label:'国',selectionRole:SELECTION_ROLE.Selected};
    const o=opts(x,0,{camera:{centerLon:x,centerLat:0,zoom:20},viewport:{widthCss:200,heightCss:160,devicePixelRatio:1}});
    const empty=fit(f,o,name)[0]!;
    expect(empty.at).toBeDefined();expect(empty.fontPx).toBe(110);
    expect(nameRelocationLand(name,shape,undefined,20,110).shape[0]).toHaveLength(1);
    expect(nameRelocationLand(name,shape,undefined,20,11).shape[0]).toHaveLength(2); // 縮んだ字には太い穴
    const g={...land([[hole]]),id:'island',label:''};
    const p=buildFeaturePrimitives([f,g],{...o,placeAreaName:a=>a.id===f.id?name:null})
      .find((v):v is PlacedNamePrimitive=>v.kind==='placedName');
    expect(p).toBeDefined();expect(p!.at).toBeDefined();
    const n=p!.name.glyphs[0]!, font=p!.fontPx/20;
    const cx=p!.at!.lon+n.x*font;
    const half=(Math.abs(Math.cos(n.angle))+Math.abs(Math.sin(n.angle)))*font/2+Math.max(2,p!.fontPx/14)/20;
    expect(cx+half<=x-.02+1e-7||cx-half>=x+.02-1e-7).toBe(true);
  });
});

describe('B907: 同じ表示の最終座を優先し、半分の境界をまたいで往復しない', () => {
  it('半分の左右1pxの振動では移動を繰り返さず、6割見えたときだけ戻す', () => {
    const f=land([[box(-30,-30,30,30)]]), name=placed();
    const session=new NameRelocationSession();
    const frame=(lon:number, active=session) => {
      active.beginFrame();
      const p=fit(f,opts(lon,0,{nameRelocations:active}),name)[0]!;
      active.endFrame();
      return p;
    };
    expect(frame(4.9875).at).toBeUndefined();
    const moved=frame(5.0125);
    expect(moved.at).toBeDefined();
    for(const lon of [4.9875,5.0125,4.9875,5.0125,4.46]) expect(frame(lon).at).toEqual(moved.at);
    expect(frame(4.9875,new NameRelocationSession()).at).toBeUndefined();
    expect(frame(4.44).at).toBeUndefined();
    expect(frame(5.0125).at).toBeDefined();
    session.clear();
    expect(frame(4.9875).at).toBeUndefined();
  });
  it('1.01倍の連続拡大で、同じ場所の字箱が収まる間は左右に跳ねない', () => {
    const shape:GeoMultiPolygon=[[box(-80,-40,80,40),box(49.41,13,50.61,17)]];
    const name=placed(-50,0), session=new NameRelocationSession(), f=land(shape);
    let first: {lon:number;lat:number}|undefined;
    for(let i=0;i<30;i++){
      const zoom=40*1.01**i;
      session.beginFrame();
      const p=fit(f,opts(50.01,15,{camera:{centerLon:50.01,centerLat:15,zoom},
        viewport:{widthCss:960,heightCss:720,devicePixelRatio:1},nameRelocations:session}),name)[0]!;
      session.endFrame();
      expect(p.at).toBeDefined();
      first??=p.at;
      expect(p.at).toEqual(first);
    }
  });
  it('半面積のメモは小さい境界の移動でも正しく計算し直す', () => {
    const one={...placed(),glyphs:[{text:'国',x:0,y:0,angle:0,mirrored:false}]};
    const view=(left:number)=>({minLon:left,maxLon:left+5,minLat:-2,maxLat:2});
    expect(placedNameHalfVisible(one,40,view(-.025),40)).toBe(true);
    expect(placedNameHalfVisible(one,40,view(.025),40)).toBe(false);
    expect(placedNameHalfVisible(one,40,view(-.125),40,.6)).toBe(true);
    expect(placedNameHalfVisible(one,40,view(-.09),40,.6)).toBe(false);
  });
  it('同じ名前・形でも世界面が違えば前の座を使わない', () => {
    const name=placed(), shape:GeoMultiPolygon=[[box(-20,-20,20,20)]];
    const a:WorldArea=[{outer:ordinaryRing(shape[0]![0]!),holes:[]}];
    const b:WorldArea=[{outer:a[0]!.outer,holes:[ordinaryRing(box(-6,-5,6,5))]}];
    const view={minLon:-5,maxLon:5,minLat:-4,maxLat:4};
    const extent={left:-40,right:40,top:-20,bottom:20};
    const search=(world:WorldArea)=>(v:typeof view)=>{
      const seat=visibleNameSeat(name.at,extent,v,40,shape,world);
      return seat===undefined?undefined:{at:seat,fontPx:40};
    };
    expect(panNameSeat(name,shape,a,40,view,40,search(a))).toBeDefined();
    expect(panNameSeat(name,shape,b,40,view,40,search(b))).toBeUndefined();
  });
});

it('計算済みの名前を同じ形の新しい参照に結び直して細穴の判定を保存する', () => {
  const x=-20+77*(40/(64*Math.sqrt(2)));
  const shape:GeoMultiPolygon=[[box(-20,-10,20,10),box(x-.0025,-8,x+.0025,8)]];
  let scheduled:(()=>void)|undefined;
  const planner=new NamePlanner({schedule:run=>{scheduled=run;return()=>{scheduled=undefined}},now:()=>0,onReady:()=>{}});
  const frame=(area:GeoMultiPolygon)=>{
    planner.beginFrame();
    const value=planner.placementOf({id:'A',shape:area,name:'国'},.1);
    planner.endFrame(false);
    return value;
  };
  expect(frame(shape)).toBeNull();
  while(scheduled!==undefined){ const run=scheduled;scheduled=undefined;run(); }
  const old=frame(shape)!;
  const clone=structuredClone(shape);
  const cached=frame(clone)!;
  expect(cached).toBe(old);
  const f={...land(clone),label:'国'};
  const options=opts(x,0,{camera:{centerLon:x,centerLat:0,zoom:40},viewport:{widthCss:200,heightCss:160,devicePixelRatio:1}});
  expect(nameRelocationLand(cached,clone,undefined,40,110).shape[0]).toHaveLength(1);
  expect(fit(f,options,cached)[0]).toBeDefined();
  const thicker:GeoMultiPolygon=[[shape[0]![0]!,box(x-.36,-8,x+.36,8)]];
  const stale=frame(thicker)!;
  expect(stale).toBe(old);
  expect(nameRelocationLand(stale,thicker,undefined,40,110).shape[0]).toHaveLength(2);
  planner.dispose();
});
it('描画余白には残るが画面外の面に対して、名前の座探索を呼ばない', () => {
  const spy=vi.spyOn(visibleArea,'visibleNameSeat');
  try{
    const a=land([[box(-6.8,-3,-5.2,3)]]), name=planName(a.shape,'王国');
    const o=opts(0,0);
    expect(fit(a,o,name)[0]).toBeDefined();
    expect(spy).not.toHaveBeenCalled();
    const b=land([[box(-6.8,-3,-3,3)]]);
    fit(b,o,placed(-6,0));
    expect(spy).toHaveBeenCalled();
  }finally{spy.mockRestore()}
});

it.each(['国', '王国', '大王国', '西方王国'])('B907: %s が端から広がると名前も育ち、同じ座で小ささを固定しない', (label) => {
  const shape: GeoMultiPolygon = [[box(-30,-20,30,20)]];
  const f = { ...land(shape), label };
  const name = planName(shape, label);
  const session = new NameRelocationSession();
  let compared = 0;
  let grew = false;
  let prior: PlacedNamePrimitive | undefined;
  for (let width = 4; width <= 1420; width += 8) {
    const options = opts(-46 + width / 40, 0, { viewport: { widthCss: 1280, heightCss: 720, devicePixelRatio: 1 } });
    session.beginFrame();
    const hot = fit(f, { ...options, nameRelocations: session }, name)[0];
    session.endFrame();
    const cold = fit(f, options, name)[0];
    if (cold?.at !== undefined) {
      expect(hot?.at).toBeDefined();
      expect(hot!.fontPx + 1e-7).toBeGreaterThanOrEqual(cold.fontPx * .8);
      compared += 1;
    }
    if (prior?.at !== undefined && hot?.at !== undefined && hot.at.lon === prior.at.lon &&
      hot.at.lat === prior.at.lat && hot.fontPx > prior.fontPx) {
      expect(hot.fontPx).toBeGreaterThan(prior.fontPx * 1.1);
      grew = true;
    }
    if (width === 780) expect(hot!.fontPx).toBeGreaterThanOrEqual(88);
    prior = hot;
  }
  expect(compared).toBeGreaterThan(100);
  // 小刻みな成長を避けるため、別の座で大きくなる場合もある。
  if (label === '国') expect(grew).toBe(true);
});
it('B907: 拡大中に 1 割を超える字の大きさの往復を繰り返さない', () => {
  const island = ring([
    [8.409939054399729,0],[9.30873091564002,5.374398299958556],[4.802374462597073,8.31795656618941],
    [5.908296648928822e-16,9.64898067433387],[-5.250608738511798,9.09432110576757],[-6.898078191682442,3.982607300858944],
    [-7.779196361079812,9.52676792353513e-16],[-6.726591014179557,-3.8835991327650823],[-4.318601747974757,-7.480037645148036],
    [-1.8541214832189867e-15,-10.093367244116962],[3.5281428387388596,-6.110922653055991],[7.67434949096899,-4.430787744466219],
  ]);
  const shape: GeoMultiPolygon = [
    [box(-80,-30,-45,30)], [island,box(-2.806438314449042,-3.0385737810749562,2.4958007593639193,3.5343316630925985)],
  ];
  const label='離島王国', name=planName(shape,label), feature={...land(shape),label};
  const session=new NameRelocationSession(), fonts:number[]=[];
  const centerLon=-0.27859727665781975,centerLat=0.8123430339619517;
  for(let i=0;i<100;i+=1){
    const zoom=40*1.01**i;
    session.beginFrame();
    const p=fit(feature,opts(centerLon,centerLat,{
      camera:{centerLon,centerLat,zoom},viewport:{widthCss:640,heightCss:480,devicePixelRatio:1},nameRelocations:session,
    }),name)[0]!;
    session.endFrame();
    expect(p.at).toBeDefined();fonts.push(p.fontPx);
  }
  let turns = 0, largeTurns = 0;
  for (let i = 2; i < fonts.length; i += 1) {
    const a = fonts[i-2]!, b = fonts[i-1]!, c = fonts[i]!;
    if ((b-a)*(c-b)<0) {
      turns += 1;
      if (Math.abs(b-a)>a*.1 || Math.abs(c-b)>b*.1) largeTurns += 1;
    }
  }
  expect(turns).toBeLessThanOrEqual(2);
  expect(largeTurns).toBeLessThanOrEqual(1);
});
