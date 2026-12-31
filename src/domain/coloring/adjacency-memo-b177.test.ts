// B177: 現行の全構築を独立の答えとして、前の断面を使う処理を照合する。
import { describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createAggregateFeature, createLeafFeature, createPointFeature, withAttributes, withLeafShape, withParentId, type Feature, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing, createHoleRing } from '../ring';
import {
  adjacencyBeforeFromDelta, buildAdjacencyFromLeaves, createLeafAdjacencyMemo,
} from './adjacency-from-features';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const f = asFeatureId;
const v = asVertexId;
function leaf(id: string, ids: string[], parent?: string, circling?: 'north' | 'south'): LeafFeature {
  return createLeafFeature(f(id), createBasicAttributes(id, 0, 0), color,
    createShape([createTerritoryRing(asRingId('r-' + id), ids.map(v), undefined, circling)]),
    parent === undefined ? {} : { parentId: f(parent) });
}
const group = (id: string) => createAggregateFeature(f(id), createBasicAttributes(id, 0, 0), color);
const point = (id: string) => createPointFeature(f(id), createBasicAttributes(id, 0, 0), pointLineColorOf(color), v('point-' + id));
type Transition = ReturnType<ReturnType<typeof createLeafAdjacencyMemo>>;
function compare(before: readonly Feature[], after: readonly Feature[], actual: Transition) {
  const a = buildAdjacencyFromLeaves(before), b = buildAdjacencyFromLeaves(after);
  expect(actual.current).toEqual(b);
  expect([...actual.current.neighbors]).toEqual([...b.neighbors]);
  const previous = typeof actual.previous === 'function' ? actual.previous() : actual.previous;
  expect(previous !== null && previous.signature === actual.current.signature).toBe(a.signature === b.signature);
}

function grid(width: number, height: number): LeafFeature[] {
  const id = (x: number, y: number) => `v-${x}-${y}`;
  const out: LeafFeature[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    out.push(leaf(`face-${x}-${y}`, [id(x,y), id(x+1,y), id(x+1,y+1), id(x,y+1)]));
  }
  return out;
}
function replaceShape(feature: LeafFeature, ids: string[]): LeafFeature {
  return withLeafShape(feature, createShape([createTerritoryRing(feature.shape.rings[0]!.id, ids.map(v))]));
}

describe('B177 前の断面を使っても全構築と同じ隣接グラフ', () => {
  it('共有頂点の片方だけを離す・最後を離す・追加・削除・形状同じ改名・所属の不在と復帰', () => {
    const a = leaf('A', ['one','two','a'], 'G');
    const b = leaf('B', ['one','two','b']);
    const c = leaf('C', ['two','c','c2']);
    const first: Feature[] = [a,b,c];
    const edited = replaceShape(b,['one','new','b']);
    const detached = replaceShape(b,['fresh','new','b']);
    const name = withAttributes(c,{...c.attributes,name:'renamed'});
    const stages: readonly Feature[][] = [
      first, [a,edited,c], [a,detached,c], [a,detached,name],
      [a,detached,name,group('G')], [a,detached,name,group('G'),leaf('D',['two','d','d2'])],
      [a,name,group('G'),leaf('D',['two','d','d2'])],
      [a,name,leaf('D',['two','d','d2'])], first,
    ];
    const full = vi.fn(buildAdjacencyFromLeaves), memo = createLeafAdjacencyMemo();
    compare([],first,memo([],first,full));
    const start = memo(first, first, full).current;
    expect(memo(first,first,full).current).toBe(start);
    for(let i=1;i<stages.length;i++){
      const before=stages[i-1]!,after=stages[i]!;
      compare(before,after,memo(before,after,full));
    }
    expect(full).toHaveBeenCalledTimes(1);
  });

  it('別ファイル・年の断面・同じIDでも別の形・コンテナの衝突・大半が変わる形は古いグラフを使わない', () => {
    const a=leaf('A',['x','a','b']),b=leaf('B',['x','c','d']);
    const before=[a,b], after=[a,leaf('B',['y','c','d'])], memo=createLeafAdjacencyMemo();
    const full=vi.fn(buildAdjacencyFromLeaves);
    compare([],before,memo([],before,full));
    compare(before,after,memo(before,after,full));
    // 開いた別の記録。同じ id だが形状の参照を共有しない。
    const reopened=[leaf('A',['m','a','b']),leaf('B',['m','c','d'])];
    compare(reopened,reopened,memo(reopened,reopened,full));
    expect(full).toHaveBeenCalledTimes(2);
    const malformed=[leaf('A:part',['x','a','b']),leaf('B',['x','c','d'])];
    compare(reopened,malformed,memo(reopened,malformed,full));
    expect(full).toHaveBeenCalledTimes(3);
    const many=grid(10,10);
    compare(malformed,many,memo(malformed,many,full));
    const allChanged=many.map((x,i)=>replaceShape(x,[`new-${i}`,`a-${i}`,`b-${i}`]));
    compare(many,allChanged,memo(many,allChanged,full));
    expect(full).toHaveBeenCalledTimes(5);
  });

  it('影響しない節点の正規化済み一覧をそのまま使い、旧グラフを変えず、別の前断面で同じ後断面を引いても正しい',()=>{
    const a=leaf('A',['one','two','a']),b=leaf('B',['one','two','b']);
    const c=leaf('C',['c','shared','c2']),d=leaf('D',['d','shared','d2']);
    const before=[a,b,c,d],after=[a,replaceShape(b,['x','y','b']),c,d];
    const memo=createLeafAdjacencyMemo(),full=vi.fn(buildAdjacencyFromLeaves);
    const old=memo([],before,full).current;
    const saved=structuredClone(old);
    const result=memo(before,after,full);
    compare(before,after,result);
    expect(old).toEqual(saved);
    expect(result.current.neighbors.get(c.id)).toBe(old.neighbors.get(c.id));
    expect(result.current.neighbors.get(d.id)).toBe(old.neighbors.get(d.id));
    const another=[leaf('A',['x','y','a']),b,c,d];
    compare(another,after,memo(another,after,full)); // current の再利用、previous は差分を引く
    expect(full).toHaveBeenCalledTimes(1);
  });
  it('コンテナキーの実際の衝突・同じ地物の重複・同名輪の重複では全構築へ戻る',()=>{
    const a=withLeafShape(leaf('A:part',['x','a','b']),createShape([createTerritoryRing(asRingId('tail'),['x','a','b'].map(v))]));
    const b=withLeafShape(leaf('A',['x','m','n']),createShape([createTerritoryRing(asRingId('part:tail'),['z','m','n'].map(v))]));
    const c=leaf('C',['x','c','c2']),d=leaf('D',['x','d','d2']);
    const ring= c.shape.rings[0]!;
    const duplicate=withLeafShape(c,createShape([ring,createTerritoryRing(ring.id,['z','c','c2'].map(v))]));
    const cases:readonly Feature[][]=[[a,b,c],[b,a,c],[a,b,d,c],[c,c,d],[duplicate,d],[c,d]];
    const full=vi.fn(buildAdjacencyFromLeaves),memo=createLeafAdjacencyMemo();
    compare([],cases[0]!,memo([],cases[0]!,full));
    for(let i=1;i<cases.length;i++)compare(cases[i-1]!,cases[i]!,memo(cases[i-1]!,cases[i]!,full));
    expect(full).toHaveBeenCalledTimes(cases.length);
  });

  it('固定種の追加・削除・分割・結合・所属・多輪・一周輪郭を含む操作後の断面の列', () => {
    let seed=177101;
    const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
    let serial=0;
    const choose=(n:number)=>Math.floor(rnd()*n);
    const refs=()=>Array.from({length:3+choose(5)},()=>`v${choose(32)}`);
    const make=(id:string)=>{
      const outer=leaf(id,refs(),[undefined,'G','H'][choose(3)],rnd()<0.2?(rnd()<0.5?'north':'south'):undefined);
      if(rnd()>=0.3)return outer;
      return withLeafShape(outer,createShape([...outer.shape.rings,
        createHoleRing(asRingId('hole-'+id),refs().map(v),outer.shape.rings[0]!.id)]));
    };
    const history: Feature[][]=[];
    const memo=createLeafAdjacencyMemo(), full=vi.fn(buildAdjacencyFromLeaves);
    let prior: Feature[]=Array.from({length:36},()=>make(`f${serial++}`));
    compare([],prior,memo([],prior,full));
    for(let step=0;step<700;step++){
      const next=[...prior];
      const leaves=next.filter((x):x is LeafFeature=>x.kind==='leaf');
      const selected=leaves[choose(leaves.length)];
      const remove=(id:string)=>next.splice(next.findIndex(x=>x.id===f(id)),1);
      if(selected===undefined || step%8===0) next.push(make(`f${serial++}`));
      else if(step%8===1) {
        const changed = withAttributes(selected,{...selected.attributes,name:`rename-${step}`});
        next[next.indexOf(selected)] = changed;
      } else if(step%8===2) remove(selected.id);
      else if(step%8===3) {
        // 旧IDを保つ片と、新IDの片に共引用される分割境を付ける。
        const seam=`split-${step}`;
        next[next.indexOf(selected)] = leaf(selected.id,[...refs(),seam],selected.parentId);
        next.push(leaf(`f${serial++}`,[...refs(),seam],selected.parentId));
      } else if(step%8===4 && leaves.length>1) {
        const other=leaves.find(x=>x!==selected)!;
        const ids=[...selected.shape.rings.flatMap(r=>r.vertexIds),...other.shape.rings.flatMap(r=>r.vertexIds)];
        remove(selected.id);remove(other.id);next.push(leaf(`f${serial++}`,ids));
      } else if(step%8===5) {
        const id=rnd()<0.5?'G':'H';
        if(next.some(x=>x.id===f(id))) remove(id);else next.push(group(id));
        const i=next.indexOf(selected);if(i>=0)next[i]=withParentId(selected,rnd()<0.5?f(id):undefined);
      } else if(step%8===6) {
        next[next.indexOf(selected)]=make(selected.id);
        if(step%16===6)next.push(point(`p${serial++}`));
      } else {
        // 別の年に移った断面を挟む。その次の確定に古いグラフを使わない。
        if(history.length>0)next.splice(0,next.length,...history[choose(history.length)]!);
      }
      if(rnd()<0.2)next.reverse();
      compare(prior,next,memo(prior,next,full));
      history.push(prior);
      prior=next;
    }
    expect(full.mock.calls.length).toBeLessThan(700);
  });
});

if(process.env.GIMOZA_Q101_BENCH==='1'){
  it('5000面の確定前後を、同じ実行で交互に測る（時間を成功条件にはしない）',()=>{
    const base=grid(100,50), center=base[2500]!;
    const changed=[...base]; changed[2500]=replaceShape(center,['new1','new2','new3','new4']);
    const renamed=[...base]; renamed[2500]=withAttributes(center,{...center.attributes,name:'rename'});
    const deleted=base.filter(f=>f!==center);
    const cases=[{name:'改名',after:renamed,compareBefore:true},{name:'共有解除',after:changed,compareBefore:true},
      {name:'削除/再追加',after:deleted,compareBefore:false}];
    const median=(xs:number[])=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)]!;
    for(const {name,after,compareBefore} of cases){
      const memo=createLeafAdjacencyMemo();
      memo(base,base,buildAdjacencyFromLeaves);
      const times={stock:[] as number[],memo:[] as number[]};
      for(let i=0;i<24;i++){
        for(const mode of (i%2===0?['stock','memo']:['memo','stock']) as ('stock'|'memo')[]){
          const before=i%2===0?base:after,to=i%2===0?after:base;
          const start=performance.now();
          if(mode==='stock'){
            const current=buildAdjacencyFromLeaves(to);
            if(compareBefore)adjacencyBeforeFromDelta(before,to,current);
          }else{
            const t=memo(before,to,buildAdjacencyFromLeaves);
            if(compareBefore&&typeof t.previous==='function')t.previous();
          }
          const ms=performance.now()-start;
          if(i>=4)times[mode].push(ms);
        }
      }
      console.log(`B177 ${name}: stock ${median(times.stock).toFixed(3)} ms, memo ${median(times.memo).toFixed(3)} ms`);
    }
  },60000);
}
