// B1215: 書き換え後の狭い検査の仕事量。実時間の上限は既存 rewrite-breaks.test.ts に残す。
import { describe, expect, it, vi } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import * as splitGeometry from '../knife/split-geometry';
import { tJunctionSlices } from '../persistence/consistency-seams';
import type { FeatureHistory } from '../persistence/serialize';
import { CAL } from '../persistence/fixtures';
import { createShape, createTerritoryRing } from '../ring';
import * as overlap from '../spatial/overlap';
import { timePointYear } from '../time/time-point';
import * as vertex from '../vertex';
import type { Vertex } from '../vertex';
import * as rewrite from './rewrite-breaks';
import { LEFTOVER, insertCollinearVertex } from './shape-neutral-vertex';

// 既存の名前付きエクスポートだけを数える。永続化の他のエクスポートを名前空間で取り込まない。
vi.mock('../persistence/consistency-seams', async (load) => {
  const actual = await load<typeof import('../persistence/consistency-seams')>();
  return { ...actual, tJunctionSlices: vi.fn(actual.tJunctionSlices) };
});

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);
const v = (id: string, lon: number, lat: number): Vertex => vertex.createVertex(asVertexId(id), createCoordinate(lon, lat));
const years = [0,300,600,900,1200,1500,2500,3000,3500,4000];
function wovenPair(index: number, n: number) {
  const x = -140 + index * 60;
  const y = -20;
  const prefix = 'pair' + String(index) + '-';
  const border = Array.from({ length: n + 1 }, (_, i) =>
    v(prefix+'b'+String(i), x + 10 + (i===0||i===n?0:Math.round(Math.sin(i)*1e6)/1e7), y + Math.round(i*40/n*1e7)/1e7));
  function history(name: string, outer: readonly Vertex[], reverse: boolean): FeatureHistory {
    const id = prefix+name;
    const featureId = asFeatureId(id);
    const ring = [...outer,...(reverse?[...border].reverse():border)].map(p=>p.id);
    return {featureId,series:{entries:years.map((year,k)=>{
      const f = createLeafFeature(featureId,createBasicAttributes(id+String(year),0,9999),COLOR,createShape([createTerritoryRing(asRingId('r-'+id),ring)]));
      return createAnchorEntry(createAnchor(asAnchorId(id+'-'+String(year)),createAnchorSnapshot([f],vertex.createVertexStore([...outer,...border]))),timePointYear(year),years[k+1]===undefined?null:timePointYear(years[k+1]!));
    })}};
  }
  const a=history('A',[v(prefix+'a1',x,y+40),v(prefix+'a0',x,y)],false);
  const b=history('B',[v(prefix+'c0',x+20,y),v(prefix+'c1',x+20,y+40)],true);
  const p=border[n/2]!,q=border[n/2+1]!;
  const middle=v(prefix+'m',(p.coordinate.lon+q.coordinate.lon)/2,(p.coordinate.lat+q.coordinate.lat)/2);
  return {histories:[a,b],p,q,middle};
}
function measured(input: readonly FeatureHistory[], pair: ReturnType<typeof wovenPair>) {
  const tj = vi.mocked(tJunctionSlices);
  const original = tj.getMockImplementation()!;
  tj.mockClear();
  let edges = 0, points = 0, edgeAccepted = 0, pointAccepted = 0, nearHistories = 0, slices = 0;
  tj.mockImplementation((...args)=>{
    const [histories,times,,near] = args;
    nearHistories += histories.length; slices += times.length;
    if (near !== undefined) args[3] = {
      edge: (a,b)=>{edges++;const yes=near.edge(a,b);if(yes)edgeAccepted++;return yes;},
      point: (a)=>{points++;const yes=near.point(a);if(yes)pointAccepted++;return yes;},
    };
    return original(...args);
  });
  const rewriteChecks=vi.spyOn(rewrite,'newBreakWithin');
  const overlapChecks=vi.spyOn(overlap,'detectTerminalOverlaps');
  const mid=vi.spyOn(splitGeometry,'liesMidEdge');
  const reads=vi.spyOn(vertex,'getVertex');
  const box=vi.spyOn(rewrite.BoxBuilder.prototype,'add');
  try {
    const out=insertCollinearVertex(input,{a:new Set([pair.p.id]),b:new Set([pair.q.id])},[pair.middle],timePointYear(2000),CAL);
    expect([out.applied,out.leftover]).toEqual([true,LEFTOVER.None]);
    for (const [side,h] of out.histories.slice(0,2).entries()) {
      const previous = input[side]!;
      expect(h.series.entries).toHaveLength(years.length);
      for (const [index, entry] of h.series.entries.entries()) {
        const old = previous.series.entries[index]!;
        expect([entry.anchor.id,entry.start,entry.end]).toEqual([old.anchor.id,old.start,old.end]);
        const oldFeature = old.anchor.snapshot.features[0]!;
        const nextFeature = entry.anchor.snapshot.features[0]!;
        if (oldFeature.kind !== 'leaf' || nextFeature.kind !== 'leaf') throw new Error('Expected two leaf faces');
        const oldRing = oldFeature.shape.rings[0]!;
        const ids = oldRing.vertexIds;
        const [from,to] = side === 0 ? [pair.p.id,pair.q.id] : [pair.q.id,pair.p.id];
        const at = ids.indexOf(from);
        expect(ids[at+1]).toBe(to);
        const expectedIds = [...ids.slice(0,at+1),pair.middle.id,...ids.slice(at+1)];
        expect(nextFeature).toEqual({...oldFeature,shape:{...oldFeature.shape,rings:[{...oldRing,vertexIds:expectedIds}]}});
        expect(entry.anchor.snapshot.vertices.byId.get(pair.middle.id)).toEqual(pair.middle);
        expect(entry.anchor.snapshot.vertices.byId.size).toBe(old.anchor.snapshot.vertices.byId.size+1);
        expect([...entry.anchor.snapshot.vertices.byId].filter(([id])=>id!==pair.middle.id))
          .toEqual([...old.anchor.snapshot.vertices.byId]);
      }
    }
    expect(out.histories.slice(2)).toEqual(input.slice(2));
    return { rewrite:rewriteChecks.mock.calls.length, seam: tj.mock.calls.length, overlap:overlapChecks.mock.calls.length,
      nearHistories,slices,edges,edgeAccepted,points,pointAccepted,mid:mid.mock.calls.length,reads:reads.mock.calls.length,boxes:box.mock.calls.length };
  } finally {
    tj.mockImplementation(original); tj.mockClear(); rewriteChecks.mockRestore();overlapChecks.mockRestore();mid.mockRestore();reads.mockRestore();box.mockRestore();
  }
}
describe('B1215: 4,000角×10錨の境界・調査回数',()=>{
  it.each([1,2,4])('独立した境界の組 %i（1 箇所だけ編集）',pairs=>{
    const worlds=Array.from({length:pairs},(_,i)=>wovenPair(i,4000));
    const all=worlds.flatMap(x=>x.histories);
    const result=measured(all,worlds[0]!);
    // #661 と #688 の処理を通る実際の確定。2 回の書き換え判定のうち、狭い T 字検査の前後は 1 組だけ。
    expect(result.rewrite).toBeGreaterThanOrEqual(1);
    expect(result.rewrite).toBeLessThanOrEqual(2);
    expect(result.seam).toBe(2);
    expect(result.overlap).toBe(0);
    expect(result.nearHistories).toBe(4); // 前後とも近い2面。遠い面を足しても増やさない。
    expect(result.slices).toBe(12);
    // #688: 同じ地物の歴史の錨が持つ同じ辺・頂点は1度だけ近接判定する。ただし変更された辺・頂点と
    // 異なる年は保つ。候補、通過、直線の照合を別々に検証する。
    expect(result.edges).toBeGreaterThan(0);
    expect(result.edges).toBeLessThanOrEqual(16014);
    expect(result.points).toBeGreaterThan(0);
    expect(result.points).toBeLessThanOrEqual(16014);
    expect(result.edgeAccepted).toBeGreaterThan(0);
    expect(result.edgeAccepted).toBeLessThanOrEqual(14);
    expect(result.pointAccepted).toBeGreaterThan(0);
    expect(result.pointAccepted).toBeLessThanOrEqual(10);
    expect(result.mid).toBeGreaterThan(0);
    expect(result.mid).toBeLessThanOrEqual(81);
    // 遠い面は全10個の歴史の錨の外接矩形だけを1度ずつ用意する。追加1面あたり 4,003頂点×10個の
    // 歴史の錨。近い面は最初の歴史の錨で範囲に掛かるので、その基準費用と混ぜて倍数だけで上限を
    // 決めない。
    expect(result.boxes).toBeLessThanOrEqual(8066 + (all.length - 2) * 40030);
    expect(result.reads).toBeLessThanOrEqual(398 + (all.length - 2) * 20);
  });
});

function make(id: string, vertices: readonly Vertex[]): FeatureHistory {
  const owner = asFeatureId(id);
  const f = createLeafFeature(owner, createBasicAttributes(id, 0, 9999), COLOR,
    createShape([createTerritoryRing(asRingId('r-'+id), vertices.map(p=>p.id))]));
  return { featureId: owner, series: { entries: [createAnchorEntry(
    createAnchor(asAnchorId('a-'+id), createAnchorSnapshot([f], vertex.createVertexStore(vertices))),
    timePointYear(0),
  )] } };
}

it('書き換えた後に重なりが無ければ、書き換え前の重なりは調べない', () => {
  const a = [v('a0',0,0),v('a1',10,0),v('a2',10,10),v('a3',0,10)];
  const neighbor = make('N',[v('n0',12.00005,4),v('n1',14,4),v('n2',14,6),v('n3',12.00005,6)]);
  const overlaps = vi.spyOn(overlap,'detectTerminalOverlaps');
  try {
    expect(rewrite.newBreakWithin([make('A',a),neighbor],[make('A',[a[0]!,a[1]!,v('m',12,5),a[2]!,a[3]!]),neighbor],{
      spans:[{start:timePointYear(0),end:null,bent:true}],
      changed:new Set([asFeatureId('A')]),
      region:{minLon:10,maxLon:12,minLat:0,maxLat:10},
    },CAL)).toBe(rewrite.REWRITE_BREAK.None);
    expect(overlaps).toHaveBeenCalledTimes(1);
  } finally {
    overlaps.mockRestore();
  }
});

it('B1215: 重なりを言い切れない局面では前後の重なり検査を実際に呼ぶ', () => {
  const a = [v('a0',0,0),v('a1',10,0),v('a2',10,10),v('a3',0,10)];
  const before = make('A',a);
  const changed = make('A',[a[0]!,a[1]!,v('m',12,5),a[2]!,a[3]!]);
  const neighbor = make('N',[v('n0',10.5,4),v('n1',14,4),v('n2',14,6),v('n3',10.5,6)]);
  const overlaps = vi.spyOn(overlap,'detectTerminalOverlaps');
  const seams = vi.mocked(tJunctionSlices); seams.mockClear();
  try {
    const answer = rewrite.newBreakWithin([before,neighbor],[changed,neighbor],{
      spans:[{start:timePointYear(0),end:null,bent:true}],
      changed:new Set([asFeatureId('A')]),
      region:{minLon:10,maxLon:12,minLat:0,maxLat:10},
    },CAL);
    expect(answer).toBe(rewrite.REWRITE_BREAK.Overlap);
    expect(overlaps).toHaveBeenCalledTimes(2); // 前後各1回。検査そのものを飛ばさない。
    expect(seams).not.toHaveBeenCalled(); // 重なりで断った後に T 字は調べない。
  } finally {
    overlaps.mockRestore(); seams.mockClear();
  }
});
