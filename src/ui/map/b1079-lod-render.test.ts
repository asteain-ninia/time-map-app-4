// B1079: 共有する境を別の順で間引いても、線で覆えない隙間・重なりや 1px 以上の形のずれを作らない。
import { describe, expect, it } from 'vitest';
import type { GeoRing } from '../../domain/geometry/types';
import type { Camera } from '../../render/camera';
import { buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, type EvaluatedArea } from '../../render/feature-layer';
import { distanceToSegment, rendererPair } from '../../render/ledger-canvas';
import type { PolygonShapePrimitive } from '../../render/map-renderer';
import { screenToWorld, worldToScreen, type WorldPoint } from '../../render/vtransform';
import { face, oneYear } from '../fixtures-world-circling';
import { F, issues, project, Y } from '../fixtures-vanish-shape';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
import { buildCommittedFeatures } from './committed-features';
import { drawnAreaAt } from './live-hit-test';

const viewport = { widthCss: 65, heightCss: 65, devicePixelRatio: 1 };
const time = Y(1000);

/** CSS px 上で最大径 0.2px 以下の実在する小面。2点に縮む距離でも、塗れる三角形は残す。 */
const tinyPentagon: GeoRing = [
  {lon:-0.08,lat:-0.04},{lon:-0.01,lat:-0.09},{lon:0.10,lat:0},
  {lon:-0.01,lat:0.09},{lon:-0.08,lat:0.04},
];
const tinySquare: GeoRing = [
  {lon:-0.07,lat:-0.07},{lon:0.07,lat:-0.07},
  {lon:0.07,lat:0.07},{lon:-0.07,lat:0.07},
];
const tinyTriangle: GeoRing = [
  {lon:-0.09,lat:-0.02},{lon:0.08,lat:-0.03},{lon:0,lat:0.085},
];
const onMap=(ring:GeoRing,zoom:number,lat=0):GeoRing=>ring.map(p=>({lon:p.lon/zoom,lat:p.lat/zoom+lat}));
const centerPixel=(viewport.heightCss>>1)*viewport.widthCss+(viewport.widthCss>>1);
const shoelace=(ring:GeoRing):number=>{
  const base=ring[0]!;
  return Math.abs(ring.reduce((sum,p,i)=>{
    const q=ring[(i+1)%ring.length]!;
    return sum+(p.lon-base.lon)*(q.lat-base.lat)-(p.lat-base.lat)*(q.lon-base.lon);
  },0))/2;
};
const asShape=(features:readonly EvaluatedArea[],camera:Camera,lod:boolean):PolygonShapePrimitive=>{
  const shapes=buildFeaturePrimitives(features,opts(camera,lod)).filter((p):p is PolygonShapePrimitive=>p.kind==='shape');
  expect(shapes).toHaveLength(1);
  return shapes[0]!;
};
function checkedTinyTriangle(raw:GeoRing,drawn:GeoRing,zoom:number) {
  expect(Math.max(...raw.flatMap(a=>raw.map(b=>Math.hypot(a.lon-b.lon,a.lat-b.lat)*zoom)))).toBeLessThanOrEqual(0.2000001);
  expect(drawn).toHaveLength(3);
  expect(new Set(drawn.map(p=>`${p.lon}/${p.lat}`)).size).toBe(3);
  expect(drawn[0]).toEqual(raw[0]);
  expect(drawn[2]).toEqual(raw.at(-1));
  const first=raw[0]!,last=raw.at(-1)!;
  const coordinate=(p:WorldPoint)=>[p.lon,p.lat] as const;
  const dist=(p:WorldPoint)=>distanceToSegment(coordinate(p),coordinate(first),coordinate(last));
  const offLine=raw.slice(1,-1).filter(p=>shoelace([first,p,last])>0);
  expect(dist(drawn[1]!)).toBeCloseTo(Math.max(...offLine.map(dist)),9);
  expect(shoelace(drawn)).toBeGreaterThan(0);
  expect(shoelace(drawn)).toBeLessThanOrEqual(shoelace(raw)+1e-12);
}
describe('B1079 小さな輪を塗れる3点以上にする',()=>{
  it.each([0.75,1,2,3,4,8,16])('倍率 %s: 直径0.2pxの島も最遠の第三点を残して塗る',zoom=>{
    for(const [ring,center] of [
      [tinyPentagon,{lon:0,lat:0}],
      [tinySquare,{lon:-0.04,lat:0}],
      [tinyTriangle,{lon:0,lat:0}],
    ] as const){
      const source=onMap(ring,zoom);
      const features=areas([source]);
      const camera={centerLon:center.lon/zoom,centerLat:center.lat/zoom,zoom};
      const raw=asShape(features,camera,false).pieces[0]![0]!;
      const drawn=asShape(features,camera,true).pieces[0]![0]!;
      checkedTinyTriangle(raw,drawn,zoom);
      const rawPixels=drawnPixels(features,camera,false),lodPixels=drawnPixels(features,camera,true);
      expect(fillCount(rawPixels[centerPixel]!)).toBe(1);
      expect(fillCount(lodPixels[centerPixel]!)).toBe(1);
      // 画素中心が間引いた三角形の外へ来ても、元の島が丸ごと消えたのではなく輪郭が残る。
      for(const y of [-0.04,0.04]){
        const edgeCamera={...camera,centerLon:0.04/zoom,centerLat:y/zoom};
        if(ring!==tinySquare)continue;
        const edgeRaw=drawnPixels(features,edgeCamera,false),edgeLod=drawnPixels(features,edgeCamera,true);
        expect(fillCount(edgeRaw[centerPixel]!)).toBe(1);
        expect(edgeLod[centerPixel]!).toContain('|stroke:');
      }
    }
  });
  it('4000点の直径0.2pxの島は、画素中心の並びをずらしても輪郭ごと消えない',()=>{
    const zoom=3;
    const ring:GeoRing=Array.from({length:4000},(_,i)=>{
      const t=2*Math.PI*i/4000;
      return {lon:0.1*Math.cos(t)/zoom,lat:0.075*Math.sin(t)/zoom};
    });
    const features=areas([ring]), smallViewport={widthCss:5,heightCss:5,devicePixelRatio:1};
    const camera={centerLon:0,centerLat:0,zoom};
    const drawn=asShape(features,camera,true).pieces[0]![0]!;
    expect(drawn.length).toBeGreaterThanOrEqual(3);
    expect(drawn.length).toBeLessThanOrEqual(4);
    expect(drawn[0]).toEqual(ring[0]);
    expect(drawn.at(-1)).toEqual(ring.at(-1));
    expect(shoelace(drawn)).toBeGreaterThan(0);
    // この楕円では、隣り合う始終点と反対側の一点の三角形だけだと、面積の約0.05%しか残らない。
    // 画面全体の面積下限ではなく、この退化に近い形の改善を検査する。
    expect(shoelace(drawn)).toBeGreaterThan(shoelace(ring)/8);
    const pixel=(centerLon:number,centerLat:number,lod:boolean):string=>{
      const p=rendererPair(smallViewport);
      const camera={centerLon,centerLat,zoom};
      p.draw(camera,buildFeaturePrimitives(features,{...opts(camera,lod),viewport:smallViewport}));
      expect(p.reused.cells).toEqual(p.plain.cells);
      return p.plain.cells[12]!;
    };
    let sourceFills=0,keptFills=0;
    for(const x of [-0.12,-0.08,-0.04,0,0.04,0.08,0.12]){
      for(const y of [-0.12,-0.08,-0.04,0,0.04,0.08,0.12]){
        const raw=pixel(x/zoom,y/zoom,false), lod=pixel(x/zoom,y/zoom,true);
        if(fillCount(raw)>0){
          sourceFills++;
          if(fillCount(lod)>0)keptFills++;
          expect(lod).not.toBe('');
        }
      }
    }
    expect(sourceFills).toBeGreaterThan(0);
    // 塗りの画素中心は変わり得る。残った凸多角形の頂点の平均なら、正面積の塗りも読める。
    const center=drawn.reduce((a,p)=>({lon:a.lon+p.lon/drawn.length,lat:a.lat+p.lat/drawn.length}),{lon:0,lat:0});
    expect(fillCount(pixel(center.lon,center.lat,true))).toBe(1);
    expect(keptFills).toBeLessThanOrEqual(sourceFills);
  });
  it('端の延長線上に最遠点があっても塗れる点を選ぶ',()=>{
    const ring:GeoRing=[{lon:0,lat:0},{lon:-0.1,lat:0},{lon:0.01,lat:0.01},{lon:0.02,lat:0}];
    const camera={centerLon:0.01/3,centerLat:0.003/3,zoom:3};
    const source=onMap(ring,3), features=areas([source]);
    const raw=asShape(features,camera,false).pieces[0]![0]!;
    const drawn=asShape(features,camera,true).pieces[0]![0]!;
    checkedTinyTriangle(raw,drawn,3);
    expect(drawn[1]).toEqual(raw[2]);
    expect(fillCount(drawnPixels(features,camera,false)[centerPixel]!)).toBe(1);
    expect(fillCount(drawnPixels(features,camera,true)[centerPixel]!)).toBe(1);
  });
  it.each([1,-1])('極に触れる小さな普通の面 %s も輪郭を失わない',sign=>{
    for(const zoom of [1,3,16]){
      const centerLat=sign*(90-0.09/zoom);
      const source=tinyPentagon.map(p=>[p.lon/zoom,centerLat+sign*p.lat/zoom] as const);
      const root=project([oneYear(face('A',{at:source}))]);
      expect(issues(root)).toEqual([]);
      const features=buildCommittedFeatures(root,time,null,DEFAULT_DISPLAY_CONTROL).filter((f):f is EvaluatedArea=>f.kind==='area').map(f=>({...f,label:''}));
      expect(features).toHaveLength(1);
      const camera={centerLon:0,centerLat,zoom};
      const raw=asShape(features,camera,false), drawn=asShape(features,camera,true);
      const drawnRing=drawn.world?.rings[0]??drawn.pieces[0]![0]!;
      expect(drawnRing.length).toBeGreaterThanOrEqual(3);
      expect(shoelace(drawnRing)).toBeGreaterThan(0);
      expect(fillCount(drawnPixels(features,camera,false)[centerPixel]!)).toBe(1);
      expect(drawnPixels(features,camera,true)[centerPixel]!).toContain('|stroke:');
      expect(directedGap(raw.world?.rings[0]??raw.pieces[0]![0]!,drawnRing,camera)).toBeLessThan(0.5);
    }
  });
  it.each([1,-1])('極側 %s: 一周する土地とごく小さな飛び地でも描く輪は3点',sign=>{
    for(const zoom of [1,3,16]){
      const island=onMap(tinyPentagon,zoom);
      const at=island.map(p=>[p.lon,p.lat] as const);
      const cap={at:[[0,sign*60],[120,sign*60.004],[-120,sign*60.009]] as const,side:sign===1?'north' as const:'south' as const};
      const f=face('A',cap,[],[{at}]);
      const root=project([oneYear(f)]);
      expect(issues(root)).toEqual([]);
      const features=buildCommittedFeatures(root,time,null,DEFAULT_DISPLAY_CONTROL).filter((f):f is EvaluatedArea=>f.kind==='area').map(f=>({...f,label:''}));
      expect(features).toHaveLength(1);
      const camera={centerLon:0,centerLat:0,zoom};
      const raw=asShape(features,camera,false);
      const drawn=asShape(features,camera,true);
      expect(raw.world).toBeDefined();
      expect(drawn.world).toBeDefined();
      const rawIsland=raw.world!.rings[0]!,drawnIsland=drawn.world!.rings[0]!;
      checkedTinyTriangle(rawIsland,drawnIsland,zoom);
      expect(fillCount(drawnPixels(features,camera,false)[centerPixel]!)).toBe(1);
      // 遠い一周の土地ではなく、飛び地の塗りが残ること。
      expect(fillCount(drawnPixels(features,camera,true)[centerPixel]!)).toBe(1);
      const coast=drawn.world!.bands[0]!.coast;
      expect(coast).toHaveLength(3);
      const sourceCoast=raw.world!.bands[0]!.coast;
      expect(coast[0]).toEqual(sourceCoast[0]);
      expect(coast[2]).toEqual(sourceCoast.at(-1));
      const bandCamera={...camera,centerLat:sign*75};
      expect(fillCount(drawnPixels(features,bandCamera,false)[centerPixel]!)).toBe(1);
      expect(fillCount(drawnPixels(features,bandCamera,true)[centerPixel]!)).toBe(1);
    }
  });
});

const styles = [{fill:'#844',stroke:'#111',selectedColor:'#844'}, {fill:'#448',stroke:'#111',selectedColor:'#448'}] as const;
const rotate = <T,>(ring: readonly T[], start: number): readonly T[] => [...ring.slice(start), ...ring.slice(0, start)];

// 隣の角との距離 < t、次の角までの距離 > t。反対向きから読めば旧方式では互いに違う角を残す。
function adjacent(t: number): readonly [GeoRing, GeoRing] {
  const seam = Array.from({ length: 32 }, (_, i) => ({ lon: i % 2 === 0 ? 0 : 0.75 * t, lat: (i - 15.5) * 0.6 * t }));
  const lo = seam[0]!.lat, hi = seam[seam.length - 1]!.lat;
  return [
    [{ lon: -8 * t, lat: lo }, ...seam, { lon: -8 * t, lat: hi }],
    [{ lon: 8 * t, lat: hi }, ...[...seam].reverse(), { lon: 8 * t, lat: lo }],
  ];
}

function areas(rings: readonly GeoRing[]): EvaluatedArea[] {
  return rings.map((ring, i) => ({ kind:'area', id: String(i), shape: [[ring]], label:'', selected:false, style: styles[i % styles.length]! }));
}

const opts = (camera: Camera, lod: boolean) => ({
  camera, viewport, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod,
});
const fillCount = (pixel: string): number => [...pixel.matchAll(/\|fill:/g)].length;
function drawnPixels(features: readonly EvaluatedArea[], camera: Camera, lod: boolean) {
  const pair = rendererPair(viewport);
  pair.draw(camera, buildFeaturePrimitives(features, opts(camera, lod)));
  expect(pair.reused.cells).toEqual(pair.plain.cells);
  return pair.plain.cells;
}

describe('B1079 共有境の画素', () => {
  it.each([2, 3, 8, 16])('倍率 %s: 頂点の先頭・向きで、線の外に隙間と重なりが現れない', (zoom) => {
    const bare = { gaps: 0, overlaps: 0 };
    let compared = 0;
    // 旧の段に加え、新しい段で実際に共有境を間引く細かい形も試す。
    const fine = zoom <= 2 ? 0.25 : zoom <= 4 ? 0.125 : zoom <= 8 ? 0.0625 : 0.03125;
    for (const t of new Set([2, 0.25, fine])) {
      const [a, b] = adjacent(t);
      const variants = [
        areas([a,b]), areas([[...a].reverse(), [...b].reverse()]),
        areas([rotate(a, 7), rotate(b, 12)]),
      ];
      for (const features of variants) {
        const camera = { centerLon: 0.375 * t, centerLat: 0, zoom };
        const raw = drawnPixels(features, camera, false);
        const lod = drawnPixels(features, camera, true);
        for(let i=0;i<raw.length;i++){
          if(fillCount(raw[i]!)!==1)continue; // 元の共有境ではどちらか一方だけが塗る所。
          compared++;
          if(lod[i]!.includes('|stroke:'))continue; // 線で覆われるものは裸の隙間・重なりではない。
          const actual=fillCount(lod[i]!);
          if(actual===0)bare.gaps++;
          if(actual>1)bare.overlaps++;
        }
      }
    }
    expect(compared).toBeGreaterThan(1000);
    expect(bare).toEqual({ gaps: 0, overlaps: 0 });
  });
});

function screenRing(ring: readonly WorldPoint[], camera: Camera): readonly (readonly [number, number])[] {
  return ring.map((p) => {
    const s = worldToScreen(p, camera, viewport);
    return [s.x,s.y] as const;
  });
}

// 輪の角だけではなく、辺の途中も両方向から測る。間引いた輪の角だけなら元の輪までの距離は常に0になる。
function directedGap(from: GeoRing, to: GeoRing, camera: Camera): number {
  const p = screenRing(from, camera), q = screenRing(to, camera);
  let max = 0;
  for(let i=0;i<p.length;i++){
    const a=p[i]!, b=p[(i+1)%p.length]!;
    for(let j=0;j<=8;j++){
      const u=j/8;
      const spot=[a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u] as const;
      const d=Math.min(...q.map((x,k)=>distanceToSegment(spot,x,q[(k+1)%q.length]!)));
      max=Math.max(max,d);
    }
  }
  return max;
}

describe('B1079 段の前後の輪郭と選択', () => {
  it.each([1,2,4,8,16])('段の境 %s の両側で輪郭のずれは 1px 未満、間引きも行う', (boundary) => {
    // この段でも 0.5px 弱の局所的な曲がりを持つ境を作り、間引かれる角が実在することを確かめる。
    let removed=0;
    let max=0;
    for(const t of [0.5/boundary, 2, 0.25]){
      const shapes=areas(adjacent(t));
      for(const zoom of [boundary*(1-1e-6),boundary,boundary*(1+1e-6)]){
        const camera={centerLon:0,centerLat:0,zoom};
        const prims=buildFeaturePrimitives(shapes,opts(camera,true)).filter((p):p is PolygonShapePrimitive=>p.kind==='shape');
        expect(prims).toHaveLength(2);
        for(const [i,prim] of prims.entries()){
          const source=shapes[i]!.shape[0]![0]!, drawn=prim.pieces[0]![0]!;
          removed+=source.length-drawn.length;
          max=Math.max(max,directedGap(source,drawn,camera),directedGap(drawn,source,camera));
        }
      }
    }
    expect(removed).toBeGreaterThan(0);
    expect(max).toBeLessThan(1);
  });

  it.each([0,1,-1])('極の符号 %s (0は普通): 塗りと元の面の当たり判定の差は線に収まる', (pole) => {
    let count=0;
    const misses: unknown[]=[];
    const cases=[
      ...[2,0.25].map((t)=>({ t, zooms:[2,3,8,16,16.000001] })),
      ...[1,2,4,8,16].map((z)=>({ t:0.5/z, zooms:[z*(1-1e-6),z,z*(1+1e-6)] })),
    ];
    for(const {t,zooms} of cases) {
      const source=adjacent(t)[0].map(({lon,lat})=>[lon,pole===0?lat:pole*(lat+70)] as const);
      if(pole!==0)source[source.length-1]=[source[source.length-1]![0],pole*90];
      const f=face('A',{at:source});
      const root=project([oneYear(f)]);
      expect(issues(root)).toEqual([]);
      const features=buildCommittedFeatures(root,time,null,DEFAULT_DISPLAY_CONTROL)
        .filter((f):f is EvaluatedArea=>f.kind==='area').map(f=>({...f,label:''}));
      expect(features).toHaveLength(1);
      for(const zoom of zooms){
        const camera={centerLon:0.375*t,centerLat:pole*70,zoom};
        const pixels=drawnPixels(features,camera,true);
        for(let i=0;i<pixels.length;i++){
          const pos=screenToWorld({x:i%viewport.widthCss+0.5,y:Math.floor(i/viewport.widthCss)+0.5},camera,viewport);
          if(Math.abs(pos.lat)>=90||pixels[i]!.includes('|stroke:'))continue;
          const actual=drawnAreaAt({root,time,wrap:{camera,viewport}},pos);
          const expected=fillCount(pixels[i]!)>0?F('A'):null;
          if(actual!==expected)misses.push({pos,zoom,t,actual,expected});
          count++;
        }
      }
    }
    expect(count).toBeGreaterThan(1000);
    expect(misses.slice(0,5)).toEqual([]);
  });
});
