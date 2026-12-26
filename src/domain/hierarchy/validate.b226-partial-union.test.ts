// B226: 形全体の覚えが外れた年も、同じ組の和だけを再利用する。時間でなく実際の和の呼出数を数える。
import { describe, expect, it, vi } from 'vitest';

import { createCoordinate } from '../coordinate';
import { aggregate, fid, leafTile, rng } from '../deletion/fixtures';
import { union, isOk } from '../geometry/boolean-ops';
import { withParentId } from '../feature';
import type { GeoMultiPolygon } from '../geometry/types';
import { asVertexId } from '../ids';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { createAggregateShapeMemo, validateHierarchy } from './validate';
import { createValidationUnionMemo, mergePlacedAreasWithMemo } from './validation-union-memo';
import { mergePairwise } from './resolve-shape';

const calls=vi.hoisted(()=>({n:0}));
vi.mock('../geometry/boolean-ops',async(importOriginal)=>{
  const actual=await importOriginal<typeof import('../geometry/boolean-ops')>();
  return {...actual,union:(a:GeoMultiPolygon,b:GeoMultiPolygon)=>{
    calls.n++;return actual.union(a,b);
  }};
});

function scene(count:number,start=-100){
  // 離れた面と境を共有する面を混ぜる。最外端を動かさない場合は、経度の枠も同じ。
  const tiles:ReturnType<typeof leafTile>[]=[];
  for(let i=0;i<count;i++){
    const x=start+(i%16)*2,y=-20+Math.floor(i/16)*2;
    tiles.push(leafTile('C'+i,x,y,i%4===0?1:2,2,'P',tiles));
  }
  const features=[aggregate('P',tiles.map(t=>String(t.feature.id))),...tiles.map(t=>t.feature)];
  return {features,vertices:[...new Map(tiles.flatMap(t=>t.vertices).map(v=>[v.id,v])).values()]};
}

const changed=(vertices:readonly Vertex[],id:string,dx:number):Vertex[]=>vertices.map(v=>
  v.id===asVertexId(id)?createVertex(v.id,createCoordinate(v.coordinate.lon+dx,v.coordinate.lat)):v);
const work=(run:()=>ReturnType<typeof validateHierarchy>)=>{
  calls.n=0;const verdict=run();return {verdict,calls:calls.n};
};

describe('B226 集約の形が変わった年の途中の和',()=>{
  it('64枚の中で1点を動かす。全体の覚えは外れるが、同じ組を再び計算しない',()=>{
    const {features,vertices}=scene(64);
    const memo=createAggregateShapeMemo();
    const old=work(()=>validateHierarchy(features,{vertexStore:createVertexStore(vertices),aggregateShapeMemo:memo}));
    expect(old.verdict.ok).toBe(true);
    expect(old.calls).toBe(63);
    const vertex=vertices.find(v=>v.coordinate.lon===-90&&v.coordinate.lat===-18)!;
    expect(vertex).toBeDefined();
    const firstChange=changed(vertices,String(vertex.id),0.125);
    const warm=work(()=>validateHierarchy(features,{vertexStore:createVertexStore(firstChange),aggregateShapeMemo:memo}));
    expect(warm.calls).toBe(63); // 類似の区間が見つかってから控えを作る。
    const next=changed(firstChange,String(vertex.id),0.125);
    const reference=work(()=>validateHierarchy(features,{vertexStore:createVertexStore(next)}));
    const candidate=work(()=>validateHierarchy(features,{vertexStore:createVertexStore(next),aggregateShapeMemo:memo}));
    expect(candidate.verdict).toEqual(reference.verdict);
    expect(memo.hits,'集約全体の覚えではない').toBe(0);
    expect(candidate.calls).toBeGreaterThan(0);
    expect(candidate.calls).toBeLessThanOrEqual(16);
    expect(memo.unions.hits).toBe(reference.calls-candidate.calls);
    expect(memo.unions.values).toBeLessThanOrEqual(memo.unions.maxValues);
  });

  it('奇数の組、座標の変化・並び替え・消失・不正な参照が混じった列でも、覚えなしと違反の列が一致',()=>{
    const {features,vertices}=scene(33,-178);
    const memo=createAggregateShapeMemo(), next=rng(226104);
    let last=vertices;
    for(let step=0;step<70;step++){
      // 欠けた頂点、復活、順番の変化、複数の点の動きを同じ覚えに渡す。
      const v=vertices[Math.floor(next()*vertices.length)]!;
      last=step%11===0?vertices:changed(last,String(v.id),(next()-0.5)*0.15);
      const vs=step%9===1?last.filter(x=>x.id!==v.id):last;
      const fs=step%7===0?[...features].reverse():step%13===0?features.filter(f=>f.id!==fid('C3')):features;
      const opts={vertexStore:createVertexStore(vs)};
      const expected=validateHierarchy(fs,opts);
      const actual=validateHierarchy(fs,{...opts,aggregateShapeMemo:memo});
      expect(actual,'step '+step).toEqual(expected);
      expect(memo.unions.values).toBeLessThanOrEqual(memo.unions.maxValues);
    }
    expect(memo.unions.hits).toBeGreaterThan(0);
  });

  it('入れ子の木では、変わらない下の面の控えを共有して途中の和を使う',()=>{
    const {features,vertices}=scene(64);
    const nested=[...features.map(f=>f.id===fid('P')?withParentId(f,fid('N')):f),aggregate('N',['P'])];
    const vertex=vertices.find(v=>v.coordinate.lon===-90&&v.coordinate.lat===-18)!;
    const memo=createAggregateShapeMemo();
    for(const dx of [0,0.1]){
      const opts={vertexStore:createVertexStore(changed(vertices,String(vertex.id),dx)),aggregateShapeMemo:memo};
      expect(validateHierarchy(nested,opts).ok).toBe(true);
    }
    const opts={vertexStore:createVertexStore(changed(vertices,String(vertex.id),0.2))};
    const reference=work(()=>validateHierarchy(nested,opts));
    const actual=work(()=>validateHierarchy(nested,{...opts,aggregateShapeMemo:memo}));
    expect(actual.verdict).toEqual(reference.verdict);
    expect(memo.unions.hits).toBeGreaterThan(0);
    expect(actual.calls).toBeLessThan(reference.calls);
  });

  it('同じ形の繰り返しと全座標が変わる形には途中の控えを作らない',()=>{
    const {features,vertices}=scene(64);
    const memo=createAggregateShapeMemo();
    const opts={vertexStore:createVertexStore(vertices),aggregateShapeMemo:memo};
    expect(work(()=>validateHierarchy(features,opts)).calls).toBe(63);
    expect(work(()=>validateHierarchy(features,opts)).calls).toBe(0);
    expect(memo.unions.trees.size).toBe(0);
    const shifted=vertices.map(v=>createVertex(v.id,createCoordinate(v.coordinate.lon+0.25,v.coordinate.lat)));
    const result=work(()=>validateHierarchy(features,{vertexStore:createVertexStore(shifted),aggregateShapeMemo:memo}));
    expect(result.calls).toBe(63);
    expect(memo.unions.trees.size).toBe(0);
  });

  it('下位1枚でも空との和を通す。変わった入力を省略しない',()=>{
    const {features,vertices}=scene(1);
    const memo=createAggregateShapeMemo();
    expect(work(()=>validateHierarchy(features,{vertexStore:createVertexStore(vertices),aggregateShapeMemo:memo})).calls).toBe(1);
    const next=changed(vertices,'v-C0-0',0.25);
    expect(work(()=>validateHierarchy(features,{vertexStore:createVertexStore(next),aggregateShapeMemo:memo})).calls).toBe(1);
  });
});

const box=(x:number,y=0):GeoMultiPolygon=>[[[
  createCoordinate(x,y),createCoordinate(x+1,y),createCoordinate(x+1,y+1),createCoordinate(x,y+1),
]]];
const merge=(a:GeoMultiPolygon,b:GeoMultiPolygon)=>{const r=union(a,b);return isOk(r)?r.result:undefined;};

describe('B226 途中の和の控えの範囲',()=>{
  it('上限を超える木は残さず、小さな木の古い控えを捨てても出力は一致',()=>{
    const memo=createValidationUnionMemo(90,1);
    const a=[box(0),box(3)], b=[box(6),box(9)];
    expect(mergePlacedAreasWithMemo(a,fid('A'),merge,memo)).toEqual(mergePairwise(a,merge));
    expect(memo.trees.size).toBe(1);
    expect(mergePlacedAreasWithMemo(b,fid('B'),merge,memo)).toEqual(mergePairwise(b,merge));
    expect(memo.trees.has(fid('A'))).toBe(false);
    expect(memo.trees.has(fid('B'))).toBe(true);
    const big=Array.from({length:8},(_,i)=>box(i*3));
    expect(mergePlacedAreasWithMemo(big,fid('big'),merge,memo)).toEqual(mergePairwise(big,merge));
    expect(memo.trees.has(fid('big'))).toBe(false);
    expect(memo.values).toBeLessThanOrEqual(memo.maxValues);
    expect(memo.trees.size).toBeLessThanOrEqual(memo.maxTrees);
  });

  it('同じ組と異なる組が混じる。異なる組の拒否を、前の成功で隠さない',()=>{
    // 実際の和を呼ぶ前に、特定の入力を断る純粋な対照を用意する。
    const bad=(a:GeoMultiPolygon,b:GeoMultiPolygon)=>
      b[0]?.[0]?.[0]?.lon===30?undefined:merge(a,b);
    const memo=createValidationUnionMemo();
    const safe=[box(0),box(3),box(6),box(9)];
    expect(mergePlacedAreasWithMemo(safe,fid('X'),bad,memo)).toBeDefined();
    const broken=[box(0),box(3),box(6),box(30)];
    expect(mergePlacedAreasWithMemo(broken,fid('X'),bad,memo)).toBeUndefined();
    expect(memo.hits).toBe(1);
    expect(memo.trees.has(fid('X'))).toBe(false);
    expect(mergePlacedAreasWithMemo(broken,fid('X'),bad,memo)).toBeUndefined();
    expect(mergePlacedAreasWithMemo(safe,fid('X'),bad,memo)).toEqual(mergePairwise(safe,bad));
  });

  it('左右の片方だけ変えても、どちらの変更も必ず再計算する。空の面も従来と同じ組で通す',()=>{
    const memo=createValidationUnionMemo(),id=fid('L');
    for(const areas of [[box(0),box(3),[]],[box(1),box(3),[]],[box(1),box(4),[]]]){
      const actual=mergePlacedAreasWithMemo(areas,id,merge,memo);
      expect(actual).toEqual(mergePairwise(areas,merge));
    }
    expect(memo.hits).toBe(0);
  });

  it('別の和関数の答えは再利用しない',()=>{
    const memo=createValidationUnionMemo(),areas=[box(0),box(3)];
    expect(mergePlacedAreasWithMemo(areas,fid('A'),merge,memo)).toBeDefined();
    expect(mergePlacedAreasWithMemo(areas,fid('A'),()=>undefined,memo)).toBeUndefined();
    expect(memo.hits).toBe(0);
  });

  it('場所が同じでも経度の枝が異なる入力は、以前の出力を流用しない',()=>{
    const memo=createValidationUnionMemo();
    const a=[box(-170),box(-160),box(130),box(140)];
    expect(mergePlacedAreasWithMemo(a,fid('S'),merge,memo)).toEqual(mergePairwise(a,merge));
    const b=[box(190),box(200),box(130),box(140)];
    const hits=memo.hits;
    expect(mergePlacedAreasWithMemo(b,fid('S'),merge,memo)).toEqual(mergePairwise(b,merge));
    // 後半だけ以前と同じ。経度を1周ずらした前半と上の段は計算し直す。
    expect(memo.hits-hits).toBe(1);
  });
});
