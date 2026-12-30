// B328: 普通の輪の地図の継ぎ目は、土地が両側にある場合だけ消す。描画・選択・当たり判定は同じ形を使う。
import { expect, it } from 'vitest';
import { buildForest } from '../../domain/hierarchy/forest';
import { resolveDrawnArea } from '../../domain/world-ring/feature-world-area';
import { resolveWorldArea } from '../../domain/world-ring/recorded-shape';
import { createVertexStore } from '../../domain/vertex';
import { sameWorldLand, worldAreaOfPlanar } from '../../domain/world-ring/world-land';
import { serialize } from '../../domain/persistence';
import { createColorInfo } from '../../domain/attributes';
import { buildCommittedFeatures } from './committed-features';
import { leafAtPoint, leavesAtPointIncludingBoundary, leafTargetShapeAt } from '../live-lookup';
import { targetShapePrimitive, DEFAULT_MARKED_TARGET_STYLE } from '../../render/reaffiliation-batch';
import { drawnAreaAt } from './live-hit-test';
import { box, circle, N, face, oneYear, seamToSeam, type LonLat } from '../fixtures-world-circling';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
import { project, Y, F } from '../fixtures-vanish-shape';
import { buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES } from '../../render/feature-layer';
import { rendererPair } from '../../render/ledger-canvas';
import { worldToScreen } from '../../render/vtransform';

const viewport={widthCss:101,heightCss:101,devicePixelRatio:1};
const makeColor = (f:ReturnType<typeof face>,fill='#336699',stroke='#ff0000') => ({...f,feature:{...f.feature,color:createColorInfo(false,fill,'#884488',stroke)}});
const shapesOf=(fs:readonly ReturnType<typeof face>[],sel?:string) => {
 const root=project(fs.map((f)=>oneYear(makeColor(f))));
 return {root,drawn:buildCommittedFeatures(root,Y(1000),sel===undefined?null:F(sel),DEFAULT_DISPLAY_CONTROL)};
};
const assertHit=(root:ReturnType<typeof project>,lon:number,lat:number,id:string|undefined)=>{
 const camera={centerLon:lon,centerLat:lat,zoom:5};
 const got=drawnAreaAt({root,time:Y(1000),wrap:{camera,viewport}},{lon,lat});
 expect(got).toBe(id===undefined?null:F(id));
 expect(leafAtPoint(root,Y(1000),{lon,lat})).toBe(id===undefined?null:F(id));
 if(id!==undefined) expect(leavesAtPointIncludingBoundary(root,Y(1000),{lon,lat})[0]).toEqual({featureId:F(id),onBoundary:false});
};
const testMaterial=(f:ReturnType<typeof face>,inner:readonly LonLat[],outside:readonly LonLat[])=>{
 const {root,drawn}=shapesOf([f]);
 const saved=serialize(root);
 const idsBefore=f.feature.shape.rings.map(r=>Array.from(r.vertexIds));
 const forest=buildForest([f.feature]);const store=createVertexStore(f.vertices);
 const area=resolveDrawnArea(forest,store,f.feature.id);
 if (area.kind === 'failed') throw new Error('描画できない');
 expect(sameWorldLand(resolveWorldArea(f.feature.shape,store)!,area.kind==='world'?area.area:worldAreaOfPlanar(area.area))).toBe(true);
 for(const [x,y] of inner)assertHit(root,x,y,'A');
 for(const [x,y] of outside)assertHit(root,x,y,undefined);
 expect(serialize(root)).toEqual(saved);
 expect(f.feature.shape.rings.map(r=>Array.from(r.vertexIds))).toEqual(idsBefore);
 return {root,drawn,area};
};

it('普通の輪の南極側の輪郭：両端が一致する線の途中も面を選べる',()=>{
 const f=seamToSeam(-90);
 testMaterial(f,[[180,-80],[-180,-80],[540,-80]],[[180,-65],[-180,-65]]);
});

it('同じ地物の一部の東西の端だけが接するとき、重なる線の途中は土地だが残りの端は境のまま',()=>{
 const f=face('A',box(170,0,180,20),[],[box(-180,5,-170,30)]);
 testMaterial(f,[[180,10],[-180,19],[540,6],[175,3],[-175,25]],[[180,3],[180,25],[180,-1]]);
});

it('別の国の境界・実際の海岸・点で接するだけの島を同じ土地とは読まない',()=>{
 const a=face('A',box(170,0,180,10)),b=face('B',box(-180,0,-170,10));
 const {root}=shapesOf([a,b]);
 assertHit(root,179,5,'A');assertHit(root,-179,5,'B');
 assertHit(root,180,5,undefined);
 const touch=face('A',box(170,-10,180,0),[],[box(-180,0,-170,10)]);
 testMaterial(touch,[[179,-5],[-179,5]],[[180,0],[180,5]]);
});


/** 実際の描画器の 1 画素で、塗り・境界のどちらがあるかを見る。名前はここで調べない。 */
function pixels(fs:readonly ReturnType<typeof face>[], sel:string | undefined, centerLat:number, points:readonly LonLat[]) {
 const {drawn}=shapesOf(fs,sel);
 const camera={centerLon:180,centerLat,zoom:3};
 const primitives=buildFeaturePrimitives(drawn.map(f=>({...f,label:''})),{
  camera,viewport,sizes:DEFAULT_SCREEN_SIZES,thresholds:DEFAULT_LABEL_THRESHOLDS,lod:false,
 });
 const pair=rendererPair(viewport);
 pair.draw(camera,primitives);
 expect(pair.reused.cells).toEqual(pair.plain.cells);
 return points.map(([lon,lat])=>{
  const {x,y}=worldToScreen({lon,lat},camera,viewport);
  return pair.plain.cells[Math.floor(y)*viewport.widthCss+Math.floor(x)]!;
 });
}
it.each([undefined,'A'])('通常色・選択色のどちらでも、内側の継ぎ目は塗りだけで外側の岸に線がある（選択 %s）',(sel)=>{
 const band=seamToSeam(-90);
 const got=pixels([band],sel,-78,[[180,-80],[177,-80],[183,-80],[180,-70]]);
 got.slice(0,3).forEach(p=>{expect(p).toContain('fill:');expect(p).not.toContain('stroke:');});
 expect(got[3]).toContain('stroke:');
 const partial=face('A',box(170,0,180,20),[],[box(-180,5,-170,30)]);
 const [inside,left,right]=pixels([partial],sel,15,[[180,12],[180,3],[180,25]]);
 expect(inside).toContain('fill:');expect(inside).not.toContain('stroke:');
 expect(left).toContain('stroke:');expect(right).toContain('stroke:');
});
it.each([undefined,'A','B'])('両側が別国なら同色であっても本当の境界が描かれる（選択 %s）',(sel)=>{
 const a=face('A',box(170,0,180,20)),b=face('B',box(-180,0,-170,20));
 const [at,west,east]=pixels([a,b],sel,10,[[180,10],[178,10],[182,10]]);
 expect(at).toContain('stroke:');expect(west).not.toContain('stroke:');expect(east).not.toContain('stroke:');
});
it.each([179.9999999,179.99999999999997])('境に届いていない飛び地に線を残す（西側の端 %f）',(east)=>{
 const f=face('A',box(170,0,east,10),[],[box(-180,0,-170,10)]);
 testMaterial(f,[[178,5],[-178,5]],[[180,5]]);
});
it('日付変更線から離れた飛び地は、他の片がつながっても元の形を保つ',()=>{
 const unrelated=box(10,5,20,15);
 const f=face('A',box(170,0,180,20),[],[box(-180,5,-170,30),unrelated]);
 const {area}=testMaterial(f,[[180,10],[15,10]],[[180,3],[30,10]]);
 expect(area.kind).toBe('planar');
 if(area.kind==='planar') expect(area.area).toContainEqual([unrelated.at.map(([lon,lat])=>({lon,lat}))]);
});

it.each([undefined,'A'])('一周の輪と普通の飛び地が同居していても、その飛び地の継ぎ目を消す (選択 %s)',sel=>{
 const f=face('A',circle(50,N),[],[box(170,0,180,20),box(-180,5,-170,30)]);
 testMaterial(f,[[180,12],[180,60]],[[180,3],[180,25],[180,40]]);
 const [inside,left,right]=pixels([f],sel,15,[[180,12],[180,3],[180,25]]);
 expect(inside).toContain('fill:');expect(inside).not.toContain('stroke:');
 expect(left).toContain('stroke:');expect(right).toContain('stroke:');
});

it.each([
 [seamToSeam(-90),-80],
 [face('A',box(170,0,180,20),[],[box(-180,5,-170,30)]),12],
 [face('A',circle(50,N),[],[box(170,0,180,20),box(-180,5,-170,30)]),12],
] as const)('道具の対象・一覧の印にも、同じ面の内側に縦線がないけれど土地は当たる', (f, lat)=>{
 const {root}=shapesOf([f]);
 const shape=leafTargetShapeAt(root,Y(1000),F('A'));
 const prim=targetShapePrimitive(shape, DEFAULT_MARKED_TARGET_STYLE);
 expect(prim).toBeDefined();
 const camera={centerLon:180,centerLat:lat,zoom:3};
 const pair=rendererPair(viewport); pair.draw(camera,[prim!]);
 const at=pair.plain.cells[50*viewport.widthCss+50]!;
 expect(at).toContain('fill:');expect(at).not.toContain('stroke:');
});
