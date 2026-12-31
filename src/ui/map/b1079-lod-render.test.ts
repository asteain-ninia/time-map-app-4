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
