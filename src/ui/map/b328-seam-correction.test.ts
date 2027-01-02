import { expect, it, vi } from 'vitest';
import { buildForest } from '../../domain/hierarchy/forest';
import { createAggregateFeature, withParentId } from '../../domain/feature';
import { createBasicAttributes } from '../../domain/attributes';
import { createGeoParams } from '../../domain/geo/geo-params';
import { multiPolygonAreaKm2 } from '../../domain/geo/geodesy';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { serialize } from '../../domain/persistence/serialize';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { developedRing } from '../../domain/world-ring/world-ring';
import { DrawnLeafCache, resolveDrawnArea } from '../../domain/world-ring/feature-world-area';
import { sameWorldLand, worldAreaOfPlanar } from '../../domain/world-ring/world-land';
import * as joins from '../../domain/world-ring/join-display-seams';
import { box, circle, N, face, oneYear, type LonLat } from '../fixtures-world-circling';
import { project, hist, Y, F } from '../fixtures-vanish-shape';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
import { leafAtPoint, leafShapeAt, leafTargetShapeAt, verticesAt } from '../live-lookup';
import { buildCommittedFeatures } from './committed-features';
import { drawnAreaAt } from './live-hit-test';
import { featureAreaKm2At } from '../property/derived-values';
import { createLiveShapeEditBinding } from '../consistency-binding';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency';
import { asRingId, asVertexId } from '../../domain/ids';
import { UI_COMMAND_LABEL } from '../shell/command-result';

const piece = () => face('A', box(160,0,180,20), [], [box(-180,0,-160,20)]);
const point={lon:180,lat:10};
const geo=createGeoParams(40000,0);
const shapeOf=(root:ReturnType<typeof project>,year:number, id='A') => {
  const f=buildCommittedFeatures(root,Y(year),null,DEFAULT_DISPLAY_CONTROL).find(f=>f.id===id);
  if(f?.kind!=='area') throw new Error('面が無い');
  return f.shape;
};
it('同じ記録の形と頂点なら年・描画・当たり判定・強調をまたいでつなぐ計算は一度、面積は記録の形',()=>{
  const f=piece(), root=project([oneYear(f)]);
  const spy=vi.spyOn(joins,'joinDisplaySeams');
  try {
    const base=multiPolygonAreaKm2(resolveLeafShape(f.feature.shape,createVertexStore(f.vertices))!,geo);
    expect(featureAreaKm2At(root,Y(1000),F('A'),geo)).toBe(base);
    expect(spy).toHaveBeenCalledTimes(0);
    for(const year of [1000,1100,1200,1000,1300]) {
      expect(leafAtPoint(root,Y(year),point)).toBe(F('A'));
      expect(shapeOf(root,year)).toHaveLength(1);
      expect(leafTargetShapeAt(root,Y(year),F('A'))).toHaveLength(1);
      expect(leafShapeAt(root,Y(year),F('A'))).toHaveLength(2);
    }
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {spy.mockRestore();}
});

it('同じ形の参照で頂点だけ異なる錨・実編集・取り消し・やり直しを、旧土地のまま表示しない',()=>{
  const f=piece();
  const changed=f.vertices.map(v=>v.coordinate.lon===180?createVertex(v.id,{lon:179,lat:v.coordinate.lat}):v);
  const root=project([hist('A',[{year:1000,features:[f.feature],vertices:f.vertices},
    {year:1500,features:[f.feature],vertices:changed}])]);
  expect(leafAtPoint(root,Y(1000),point)).toBe(F('A'));
  expect(shapeOf(root,1000)).toHaveLength(1);
  expect(leafAtPoint(root,Y(1500),point)).toBeNull();
  expect(shapeOf(root,1500)).toHaveLength(2);
  expect(leafTargetShapeAt(root,Y(1500),F('A'))).toHaveLength(2);
  expect(leafAtPoint(root,Y(1100),point)).toBe(F('A'));
  expect(shapeOf(root,1100)).toHaveLength(1);
  const original=project([oneYear(f)]);
  const before=shapeOf(original,1000);
  let next=0;
  const result=createLiveShapeEditBinding({getRoot:()=>original,nextVertexId:()=>asVertexId(`new${next++}`),
    nextRingId:()=>asRingId(`new-r${next++}`)},UI_COMMAND_LABEL.VertexMove).startProcess(
    createEditProposal(f.feature.id,Y(1000),{feature:f.feature,vertices:changed}));
  if(result.status!==PROCESS_STATUS.Committed) throw new Error(result.status);
  expect(leafAtPoint(result.state,Y(1000),point)).toBeNull();
  expect(shapeOf(result.state,1000)).toHaveLength(2);
  expect(before).toHaveLength(1);
  const undo=result.command.undo(result.state).state;
  expect(leafAtPoint(undo,Y(1000),point)).toBe(F('A'));
  const redo=result.command.redo(undo).state;
  expect(leafAtPoint(redo,Y(1000),point)).toBeNull();
});

it('国（下位領域の和）の継ぎ目も消え、年替えの頂点の変化で実際の境に戻る',()=>{
  const f=face('W',box(160,0,180,20)),g=face('E',box(-180,0,-160,20));
  const parent=createAggregateFeature(F('N'),createBasicAttributes('国',0,9999),f.feature.color);
  const a=withParentId(f.feature,parent.id),b=withParentId(g.feature,parent.id);
  const moved=f.vertices.map(v=>v.coordinate.lon===180?createVertex(v.id,{lon:179,lat:v.coordinate.lat}):v);
  const root=project([hist('N',[{year:1000,features:[parent],vertices:[]}]),
    hist('W',[{year:1000,features:[a],vertices:f.vertices},{year:1500,features:[a],vertices:moved}]),
    hist('E',[{year:1000,features:[b],vertices:g.vertices}])]);
  expect(shapeOf(root,1000,'N')).toHaveLength(1);
  expect(drawnAreaAt({root,time:Y(1000),displayControl:DEFAULT_DISPLAY_CONTROL},point)).toBe(F('N'));
  expect(shapeOf(root,1500,'N')).toHaveLength(2);
  expect(drawnAreaAt({root,time:Y(1500),displayControl:DEFAULT_DISPLAY_CONTROL},point)).toBeNull();
  expect(shapeOf(root,1100,'N')).toHaveLength(1);
});

// 二周目の土地は一周目の土地と緯度が離れ、地図上で重ならない斜めの帯である。東経 180 度で分けて
// 記録したものをつなぐと 540 度になる。西側の穴を別の周へ寄せない。
function ribbon(w:number,e:number):readonly LonLat[] {
  const count=Math.ceil((e-w)/75);
  const xs=Array.from({length:count+1},(_,i)=>w+(e-w)*i/count);
  const y=(lon:number)=>-60+(lon+170)/7;
  const lower=xs.map((x):LonLat=>[x,y(x)]);
  const upper=[...xs].reverse().map((x):LonLat=>[x,y(x)+6]);
  const wrap=(x:number)=>x===180?(w===180?-180:180):((x+180)%360+360)%360-180;
  return [...lower,...upper].map(([x,y]):LonLat=>[wrap(x),y]);
}
it('幅540度の帯の継ぎ目はつながず、記録の穴を土地に変えない',()=>{
  const hole=box(-153,-56,-146,-54);
  const f=face('A',{at:ribbon(-170,180)},[hole],[{at:ribbon(180,370)}]);
  // 二片の接続面を確認するため東片の開始経度を明示的に -180 にする（別の記録頂点）。
  const west=leafShapeAt(project([oneYear(f)]),Y(1000),F('A'))!;
  expect(west).toHaveLength(2);
  const root=project([oneYear(f)]);
  const a=resolveDrawnArea(buildForest([f.feature]),createVertexStore(f.vertices),f.feature.id);
  expect(a.kind).toBe('planar');
  if(a.kind!=='planar')return;
  expect(leafAtPoint(root,Y(1000),{lon:-150,lat:-55})).toBeNull();
  expect(a.area).toHaveLength(2);
  expect(leafAtPoint(root,Y(1000),{lon:-150,lat:-52})).toBe(F('A'));
  expect(sameWorldLand(worldAreaOfPlanar(west),worldAreaOfPlanar(a.area))).toBe(true);
  for(const {outer} of worldAreaOfPlanar(a.area)) {
    const lons=developedRing(outer).map(p=>p.lon);
    expect(Math.max(...lons)-Math.min(...lons)).toBeLessThanOrEqual(360);
  }
});

it('直接の形解決も、同じ shape 参照＋別の頂点表で、同じ座標の再利用と座標変更の再計算を分ける',()=>{
  const f=piece(),forest=buildForest([f.feature]);
  const spy=vi.spyOn(joins,'joinDisplaySeams');
  try {
    const first=resolveDrawnArea(forest,createVertexStore(f.vertices),f.feature.id);
    const second=resolveDrawnArea(forest,createVertexStore([...f.vertices]),f.feature.id);
    expect(first).toBe(second);
    expect(spy).toHaveBeenCalledTimes(1);
    const moved=f.vertices.map(v=>v.coordinate.lon===180?createVertex(v.id,{lon:179,lat:v.coordinate.lat}):v);
    const other=resolveDrawnArea(forest,createVertexStore(moved),f.feature.id);
    expect(other).not.toBe(first);
    expect(other.kind).toBe('planar');
    if(other.kind==='planar')expect(other.area).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(first.kind).toBe('planar');
    if(first.kind==='planar')expect(first.area).toHaveLength(1);
  } finally {spy.mockRestore();}
});


it('表示用キャッシュの件数と頂点総数を守り、追い出した面は同じ答えを再計算し、巨大材は枠を占有しない',()=>{
  const a=piece(), b=face('B',box(160,-30,180,-10),[],[box(-180,-30,-160,-10)]);
  const c=face('C',box(0,0,1,1));
  const dense=face('H',{at:Array.from({length:40},(_,i):LonLat=>[30+Math.cos(i*Math.PI/20),10+Math.sin(i*Math.PI/20)])});
  const store=(f:ReturnType<typeof face>)=>createVertexStore(f.vertices);
  const bounded=new DrawnLeafCache(2,32);
  const spy=vi.spyOn(joins,'joinDisplaySeams');
  try {
    const first=bounded.resolve(a.feature.shape,store(a));
    const other=bounded.resolve(b.feature.shape,store(b));
    expect(bounded.resolve(a.feature.shape,store(a))).toBe(first);
    expect(spy).toHaveBeenCalledTimes(2);
    bounded.resolve(c.feature.shape,store(c)); // 件数2。最近引かなかったBだけ追い出す。
    expect(bounded.resolve(a.feature.shape,store(a))).toBe(first);
    const returned=bounded.resolve(b.feature.shape,store(b));
    expect(returned).toEqual(other);
    expect(returned).not.toBe(other);
    const before=spy.mock.calls.length;
    const big=bounded.resolve(dense.feature.shape,store(dense));
    expect(bounded.resolve(dense.feature.shape,store(dense))).toEqual(big);
    expect(spy).toHaveBeenCalledTimes(before+2);
    expect(bounded.resolve(b.feature.shape,store(b))).toBe(returned); // 巨大な片で他のキャッシュを追い出さない。
    const bySize=new DrawnLeafCache(10,16); // A/B の元8+結果4の合計24は16を超える。
    const s=bySize.resolve(a.feature.shape,store(a));
    bySize.resolve(b.feature.shape,store(b));
    const reread=bySize.resolve(a.feature.shape,store(a));
    expect(reread).toEqual(s);
    expect(reread).not.toBe(s);
  } finally {spy.mockRestore();}
});


it('一周輪と普通の飛び地の混在も、表示・当たり・強調・年替えで一度だけつなぐ',()=>{
  const f=face('A',circle(50,N),[],[box(160,0,180,20),box(-180,0,-160,20)]);
  const root=project([oneYear(f)]);
  const spy=vi.spyOn(joins,'joinWorldDisplaySeams');
  try {
    for(const year of [1000,1100,1200,1000]) {
      expect(leafAtPoint(root,Y(year),point)).toBe(F('A'));
      const target=leafTargetShapeAt(root,Y(year),F('A'));
      expect(target).toBeDefined();
      expect(target && 'world' in target && target.world.length).toBe(2);
      expect(shapeOf(root,year)).toHaveLength(2);
    }
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {spy.mockRestore();}
});

it('B1286: 共有頂点を同じ座標の別の体で持つ隣の錨をまたいでも、表示用の面を計算し直さない', () => {
  const a = piece();
  const b = face('B', box(160, -10, 180, 0));
  const clone = b.vertices.map(v => createVertex(v.id, { ...v.coordinate }));
  const root = project([oneYear(a), hist('B', [
    { year: 1000, features: [b.feature], vertices: b.vertices },
    { year: 1500, features: [{ ...b.feature, attributes: { ...b.feature.attributes, name: '隣の新しい名' } }], vertices: clone },
  ])]);
  const id = asVertexId('v180/0');
  const firstVertex = verticesAt(root, Y(1000)).byId.get(id);
  const secondVertex = verticesAt(root, Y(1500)).byId.get(id);
  expect(firstVertex).toBeDefined();
  expect(secondVertex).toBeDefined();
  expect(firstVertex).not.toBe(secondVertex);
  expect(firstVertex!.coordinate).toEqual(secondVertex!.coordinate);
  const before = serialize(root);
  const rawArea = multiPolygonAreaKm2(resolveLeafShape(a.feature.shape, createVertexStore(a.vertices))!, geo);
  const spy = vi.spyOn(joins, 'joinDisplaySeams');
  try {
    const first = shapeOf(root, 1000);
    for (const year of [1000, 1500, 1100, 1501, 1101, 1502, 1102, 1503]) {
      expect(shapeOf(root, year)).toEqual(first);
      expect(leafAtPoint(root, Y(year), point)).toBe(F('A'));
      expect(leafTargetShapeAt(root, Y(year), F('A'))).toHaveLength(1);
      expect(leafShapeAt(root, Y(year), F('A'))).toHaveLength(2);
      expect(featureAreaKm2At(root, Y(year), F('A'), geo)).toBe(rawArea);
    }
    expect(spy).toHaveBeenCalledTimes(2);
    expect(serialize(root)).toEqual(before);
  } finally { spy.mockRestore(); }
});

it('B1286: 同じ頂点の体は再利用し、座標の実差と欠けた頂点は別の答えになる', () => {
  const f = piece();
  const cache = new DrawnLeafCache();
  const store = createVertexStore(f.vertices);
  const first = cache.resolve(f.feature.shape, store);
  const clone = f.vertices.map(v => createVertex(v.id, { ...v.coordinate }));
  expect(cache.resolve(f.feature.shape, createVertexStore(clone))).toBe(first);
  const id = f.vertices.find(v => v.coordinate.lon === 180)!.id;
  const changed = clone.map(v => v.id === id ? createVertex(id, { ...v.coordinate, lon: 179 }) : v);
  const result = cache.resolve(f.feature.shape, createVertexStore(changed));
  expect(result).not.toBe(first);
  expect(result).toEqual(new DrawnLeafCache().resolve(f.feature.shape, createVertexStore(changed)));
  const missing = createVertexStore(clone.filter(v => v.id !== id));
  expect(cache.resolve(f.feature.shape, missing)).toEqual(new DrawnLeafCache().resolve(f.feature.shape, missing));
  expect(cache.resolve(f.feature.shape, createVertexStore(clone))).toEqual(first);
  const seam = clone.map(v => v.id === id ? createVertex(id, { ...v.coordinate, lon: -180 }) : v);
  expect(cache.resolve(f.feature.shape, createVertexStore(seam))).toEqual(new DrawnLeafCache().resolve(f.feature.shape, createVertexStore(seam)));
  expect(cache.resolve(f.feature.shape, createVertexStore(clone))).toEqual(first);
});
