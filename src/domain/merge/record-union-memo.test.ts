// B537: 座標・輪の区切り・候補点・順の完全一致でしか使い回さず、記録や採番は覚えない。
import { describe, expect, it, vi } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createBasicAttributes } from '../attributes';
import { createLeafFeature } from '../feature';
import { quantizeScalar } from '../geometry/index';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore } from '../vertex';
import { REUSE_ALWAYS } from '../vertex-reuse';
import type { GeoMultiPolygon } from '../geometry/types';
import * as periodicModule from '../promotion/periodic-union';
import { periodicUnion, type PeriodicUnion } from '../promotion/periodic-union';

import { COLOR, makeIdPorts } from './fixtures';
import { uniteLeafShapes } from './leaf-union';
import { memoizeRecordUnion } from './record-union-memo';

function polygon(offset=0, count=600): GeoMultiPolygon {
  return [[[...Array.from({length:count}, (_, i) => createCoordinate(
    offset + 5*Math.cos(i*2*Math.PI/count),
    5*Math.sin(i*2*Math.PI/count),
  ))]]];
}

const points = (area: GeoMultiPolygon) => area.flatMap((p) => p.flat());

describe('memoizeRecordUnion', () => {
  it('同じ座標・区切り・候補点を新しい物で渡しても、成功した和だけを使い回す', () => {
    const area = polygon();
    const keep = points(area);
    const compute = vi.fn((areas: readonly GeoMultiPolygon[], candidates: readonly WorldCoordinate[]) => periodicUnion(areas, candidates, 'record'));
    const merge = memoizeRecordUnion(compute);
    const first = merge([area], keep);
    expect(first.kind).toBe('ok');
    expect(merge([polygon()], points(polygon()))).toEqual(first);
    expect(compute).toHaveBeenCalledTimes(1);
    // 最後の点だけ、あるいは候補点の順だけが違っても計算する。
    const different = polygon();
    const ring = different[0]![0]!;
    const last = ring[ring.length-1]!;
    const modified: GeoMultiPolygon = [[[...ring.slice(0,-1), createCoordinate(last.lon+1e-8, last.lat)]]];
    expect(merge([modified], keep)).toEqual(periodicUnion([modified], keep, 'record'));
    expect(compute).toHaveBeenCalledTimes(2);
    const reversed = [...keep].reverse();
    expect(merge([area], reversed)).toEqual(periodicUnion([area], reversed, 'record'));
    expect(compute).toHaveBeenCalledTimes(3);
    expect(merge([area], keep)).toEqual(first);
    expect(compute).toHaveBeenCalledTimes(3);
  });

  it('同じ点の列でも、輪の区切り・片の区切りを同一視しない', () => {
    const a = polygon();
    const b = polygon(20);
    const keep = [...points(a), ...points(b)];
    const compute = vi.fn((areas: readonly GeoMultiPolygon[], candidates: readonly WorldCoordinate[]) => periodicUnion(areas, candidates, 'record'));
    const merge = memoizeRecordUnion(compute);
    const together = [...a,...b];
    expect(merge([together],keep)).toEqual(periodicUnion([together],keep,'record'));
    expect(merge([a,b],keep)).toEqual(periodicUnion([a,b],keep,'record'));
    expect(compute).toHaveBeenCalledTimes(2);
    expect(merge([b,a],keep)).toEqual(periodicUnion([b,a],keep,'record'));
    expect(compute).toHaveBeenCalledTimes(3);
    const asHole: GeoMultiPolygon = [[a[0]![0]!, b[0]![0]!]];
    expect(merge([asHole],keep)).toEqual(periodicUnion([asHole],keep,'record'));
    expect(compute).toHaveBeenCalledTimes(4);
  });

  it('面の入力が同じでも、戻す候補点が増えれば新しい点を戻す', () => {
    const box=[[[createCoordinate(0,0),createCoordinate(10,0),createCoordinate(10,10),createCoordinate(0,10)]]];
    const keep=Array.from({length:1100},(_,i)=>createCoordinate((i+1)/1000,0));
    const compute=vi.fn((areas:readonly GeoMultiPolygon[],candidates:readonly WorldCoordinate[])=>periodicUnion(areas,candidates,'record'));
    const merge=memoizeRecordUnion(compute);
    const first=merge([box],keep);
    const changed=[...keep,createCoordinate(2.5,0)];
    const next=merge([box],changed);
    expect(first.kind).toBe('ok');
    expect(next).toEqual(periodicUnion([box],changed,'record'));
    if(first.kind!=='ok'||next.kind!=='ok')throw new Error('和が断られた');
    expect(points(next.area).length).toBe(points(first.area).length+1);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('日付変更線をまたぐ外周・穴の和も、完全な入力が一致した時だけ再利用する', () => {
    const outer=polygon(179);
    const hole=points(polygon(179)).map((c)=>createCoordinate(179+(c.lon-179)*0.25,c.lat*0.25)).reverse();
    const holed:GeoMultiPolygon=[[outer[0]![0]!,hole]];
    const other=polygon(-168);
    const candidates=[...points(holed),...points(other)];
    const compute=vi.fn((areas:readonly GeoMultiPolygon[],keep:readonly WorldCoordinate[])=>periodicUnion(areas,keep,'record'));
    const merge=memoizeRecordUnion(compute);
    const expected=periodicUnion([holed,other],candidates,'record');
    expect(expected.kind).toBe('ok');
    expect(merge([holed,other],candidates)).toEqual(expected);
    expect(merge([holed,other],candidates)).toEqual(expected);
    expect(compute).toHaveBeenCalledTimes(1);
    // 畳むと同じ経度でも、記録の表記が変われば別の入力とする。
    const shifted:GeoMultiPolygon=holed.map((p)=>p.map((r)=>r.map((c)=>createCoordinate(c.lon-360,c.lat))));
    const shiftedCandidates=[...points(shifted),...points(other)];
    expect(merge([shifted,other],shiftedCandidates)).toEqual(periodicUnion([shifted,other],shiftedCandidates,'record'));
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it('失敗を覚えない。小さな形は覚えない', () => {
    const a=polygon();
    let rejected=true;
    const compute=vi.fn(():PeriodicUnion=>rejected?{kind:'rejected'}:{kind:'ok',area:a});
    const merge=memoizeRecordUnion(compute);
    expect(merge([a],points(a))).toEqual({kind:'rejected'});
    rejected=false;
    expect(merge([a],points(a))).toEqual({kind:'ok',area:a});
    expect(merge([a],points(a))).toEqual({kind:'ok',area:a});
    expect(compute).toHaveBeenCalledTimes(2);
    const tiny=polygon(0,4);
    merge([tiny],points(tiny));
    merge([tiny],points(tiny));
    expect(compute).toHaveBeenCalledTimes(4);
  });

  it('件数と値の合計を制限し、一度使った答えから古い答えを追い出す', () => {
    const compute=vi.fn((areas:readonly GeoMultiPolygon[]):PeriodicUnion=>({kind:'ok',area:areas[0]!}));
    const merge=memoizeRecordUnion(compute);
    const small=Array.from({length:17},(_,i)=>polygon(i*0.01));
    for(const a of small.slice(0,16))merge([a],points(a));
    merge([small[0]!],points(small[0]!)); // 最初の答えを使えばその答えは残る。
    merge([small[16]!],points(small[16]!));
    merge([small[0]!],points(small[0]!));
    expect(compute).toHaveBeenCalledTimes(17);
    merge([small[1]!],points(small[1]!));
    expect(compute).toHaveBeenCalledTimes(18);

    const largeA=polygon(0,60000);
    const largeB=polygon(1,60000);
    merge([largeA],points(largeA)); // キーと出力だけで36万超の値、2件は保持できない。
    merge([largeB],points(largeB));
    merge([largeB],points(largeB));
    expect(compute).toHaveBeenCalledTimes(20);
    merge([largeA],points(largeA));
    expect(compute).toHaveBeenCalledTimes(21);
    const huge=polygon(0,170000); // 入力だけで64万個を超え、保持しない。
    merge([huge],points(huge));
    merge([huge],points(huge));
    expect(compute).toHaveBeenCalledTimes(23);
  });
});

describe('uniteLeafShapes', () => {
  it('同じ面の和を使っても、番号と付け替えと使い回しの判定は別々に作る', () => {
    const tile = (prefix: string, lon: number) => {
      const vertices = points(polygon(lon)).map((c, i) => createVertex(
        asVertexId(`${prefix}-${String(i)}`), createCoordinate(quantizeScalar(c.lon), quantizeScalar(c.lat)),
      ));
      const feature = createLeafFeature(asFeatureId(prefix), createBasicAttributes(prefix, 0, 100), COLOR,
        createShape([createTerritoryRing(asRingId(`${prefix}-ring`), vertices.map((v) => v.id))]));
      return { feature, vertices };
    };
    const pair = (prefix: string) => [tile(`${prefix}-a`, -28.123), tile(`${prefix}-b`, 28.123)];
    const first = pair('preview');
    const second = pair('commit');
    const call = vi.spyOn(periodicModule, 'periodicUnion');
    try {
      const one = uniteLeafShapes(first.map((t) => t.feature), createVertexStore(first.flatMap((t) => t.vertices)),
        makeIdPorts('one'), REUSE_ALWAYS);
      const two = uniteLeafShapes(second.map((t) => t.feature), createVertexStore(second.flatMap((t) => t.vertices)),
        makeIdPorts('two'), () => false);
      const three = uniteLeafShapes(second.map((t) => t.feature), createVertexStore(second.flatMap((t) => t.vertices)),
        makeIdPorts('three'), REUSE_ALWAYS);
      expect([one.kind, two.kind, three.kind]).toEqual(['ok','ok','ok']);
      if(one.kind!=='ok'||two.kind!=='ok'||three.kind!=='ok')throw new Error('和が断られた');
      expect(call).toHaveBeenCalledTimes(1);
      expect(one.remap.size).toBe(0);
      expect(three.remap.size).toBe(0);
      expect(two.remap.size).toBe(1200);
      expect(two.vertices.every((v)=>String(v.id).startsWith('two-v'))).toBe(true);
      expect(three.vertices.every((v)=>String(v.id).startsWith('commit-'))).toBe(true);
      const areaOf=(result:typeof one)=>resolveLeafShape(result.shape,createVertexStore(result.vertices));
      expect(areaOf(two)).toEqual(areaOf(one));
      expect(areaOf(three)).toEqual(areaOf(one));
      // 元の輪と番号は同じでも、最初の座標が動けば計算し直す。
      const moved=second.flatMap((t)=>t.vertices).map((v,i)=>i===0
        ? createVertex(v.id,createCoordinate(quantizeScalar(v.coordinate.lon+0.0001),v.coordinate.lat)) : v);
      const four=uniteLeafShapes(second.map((t)=>t.feature),createVertexStore(moved),makeIdPorts('four'),REUSE_ALWAYS);
      expect(four.kind).toBe('ok');
      expect(call).toHaveBeenCalledTimes(2);
      if(four.kind!=='ok')throw new Error('和が断られた');
      expect(areaOf(four)).not.toEqual(areaOf(three));
    } finally {call.mockRestore()}
  });

  it('境を共有する面で、合体の番号を選び直すと古い対応も新しく作り直す', () => {
    const rect=(id:string,x:number)=>{
      const side=150;
      const coords=Array.from({length:4*side},(_,i)=>{
        const n=i%side/side*10;
        switch(Math.floor(i/side)){
          case 0:return createCoordinate(quantizeScalar(x+n),0);
          case 1:return createCoordinate(x+10,quantizeScalar(n));
          case 2:return createCoordinate(quantizeScalar(x+10-n),10);
          default:return createCoordinate(x,quantizeScalar(10-n));
        }
      });
      const vertices=coords.map((coord,i)=>createVertex(asVertexId(`${id}-${String(i)}`),coord));
      return {
        feature:createLeafFeature(asFeatureId(id),createBasicAttributes(id,0,100),COLOR,
          createShape([createTerritoryRing(asRingId(`${id}-ring`),vertices.map((v)=>v.id))])),
        vertices,
      };
    };
    const a=rect('left',70), b=rect('right',80);
    const store=createVertexStore([...a.vertices,...b.vertices]);
    const call=vi.spyOn(periodicModule,'periodicUnion');
    try{
      const first=uniteLeafShapes([a.feature,b.feature],store,makeIdPorts('old'),REUSE_ALWAYS);
      const leftCorner=a.vertices[150]!.id, rightCorner=b.vertices[0]!.id;
      const second=uniteLeafShapes([a.feature,b.feature],store,makeIdPorts('fresh'),(v)=>v.id!==rightCorner);
      expect([first.kind,second.kind]).toEqual(['ok','ok']);
      if(first.kind!=='ok'||second.kind!=='ok')throw new Error('和が断られた');
      expect(call).toHaveBeenCalledTimes(1);
      expect(first.remap.get(rightCorner)).toBe(leftCorner);
      const chosen=second.remap.get(rightCorner);
      expect(String(chosen)).toMatch(/^fresh-v/);
      expect(second.remap.get(leftCorner)).toBe(chosen);
      expect(resolveLeafShape(second.shape,createVertexStore(second.vertices))).toEqual(resolveLeafShape(first.shape,createVertexStore(first.vertices)));
    }finally{call.mockRestore()}
  });

});
