import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { asFeatureId } from '../ids';
import { detectTerminalOverlaps, type TerminalShape } from './overlap';

const ring = (points: readonly (readonly [number, number])[]): GeoRing =>
  points.map(([x,y]) => createCoordinate(x,y));
const shape = (r: GeoRing): GeoMultiPolygon => [[r]];
const rect = (x:number,y:number,w:number,h:number) =>
  ring([[x,y],[x+w,y],[x+w,y+h],[x,y+h]]);
function compared(a: GeoMultiPolygon,b: GeoMultiPolygon, seamTurns: readonly number[] = [0]) {
  const terminals: TerminalShape[]=[{id:asFeatureId('b'),shape:b},{id:asFeatureId('a'),shape:a}];
  const original={count:0},proof={count:0};
  const expected=detectTerminalOverlaps(terminals,{counter:original,seamTurns});
  const actual=detectTerminalOverlaps(terminals,{counter:proof,seamTurns,proveSharedBoundaryDisjoint:true});
  expect(actual).toEqual(expected);
  return {actual,original:original.count,proof:proof.count};
}

describe('B227: 積を省けるのは接点と領域の反対側を確証したときだけ', () => {
  const seam = ring([[0,0],[0.25,1],[-0.125,2],[0.125,3],[0,4]]);
  const a = shape([createCoordinate(-2,0),...seam,createCoordinate(-2,4)]);
  const b = shape([...seam,createCoordinate(2,4),createCoordinate(2,0)]);
  it('曲がった同一の共有境は正の外接矩形を持っても積を呼ばず、既定の検出器の挙動は変えない',()=>{
    expect(compared(a,b)).toEqual({actual:[],original:1,proof:0});
    expect(compared(a,shape([...b[0]![0]!].reverse()))).toEqual({actual:[],original:1,proof:0});
  });
  it('一点でだけ接するが外接矩形が重なる2つの面も、証明できれば積を省く',()=>{
    const x=shape(ring([[0,0],[4,4],[0,4]]));
    const y=shape(ring([[4,4],[4,0],[2,0]]));
    expect(compared(x,y)).toEqual({actual:[],original:1,proof:0});
  });
  it('古い格子外座標を積と同じ前処理で読んでも、報告は同じ。日付変更線の配置も比較する',()=>{
    const legacy:GeoMultiPolygon=b.map(poly=>poly.map(r=>r.map(p=>createCoordinate(p.lon+2e-9,p.lat-2e-9))));
    expect(compared(a,legacy)).toEqual({actual:[],original:1,proof:0});
    const x=shape(rect(178,0,3,4)), y=shape(rect(-179.0000001,1,2,2));
    expect(compared(x,y,[-1,0,1]).actual.length).toBe(1);
  });
  it('同一面・逆向きの同一面・頂点を細分した同一面・境界の弦が内部を通る形は必ず積へ戻す',()=>{
    const x=shape(rect(0,0,10,10));
    const variants=[
      x,
      shape([...x[0]![0]!].reverse()),
      shape(ring([[0,0],[5,0],[10,0],[10,10],[0,10]])),
      shape(ring([[0,5],[5,10],[10,5],[5,0]])),
      shape(rect(5,0,10,10)),
    ];
    for(const y of variants){
      const v=compared(x,y);
      expect(v.actual).toHaveLength(1);
      expect(v.proof).toBe(v.original);
    }
  });
  it('同じ格子上の斜辺の非対称な細分で従来の格子以下の断片が消えない',()=>{
    const x=shape(ring([[85.101522,-48.3388263],[85.177482,-48.3012963],[85.156632,-48.2590963],[85.080672,-48.2966263]]));
    const y=shape(ring([[85.101522,-48.3388263],[85.109962,-48.3346563],[85.118402,-48.3304863],
      [85.126842,-48.3263163],[85.135282,-48.3221463],[85.143722,-48.3179763],
      [85.152162,-48.3138063],[85.160602,-48.3096363],[85.169042,-48.3054663],
      [85.177482,-48.3012963],[85.198332,-48.3434963],[85.122372,-48.3810263]]));
    const result=compared(x,y);
    expect(result.original).toBe(1);
    expect(result.proof).toBe(1);
    expect(result.actual).toHaveLength(1);
    expect(result.actual[0]?.belowGrid).toBe(true);
  });
  it('細い面の全面重複・1格子幅の重複を省かず、穴・複数片・自己交差は旧経路を通す',()=>{
    const tiny=shape(rect(0,0,1e-7,1e-7)), long=shape(rect(0,0,10,10));
    const pairs: readonly (readonly [GeoMultiPolygon,GeoMultiPolygon])[] = [
      [tiny,tiny], [long,shape(rect(9.9999999,0,10,10))],
    ];
    for(const [x,y] of pairs){
      const result=compared(x,y);
      expect(result.actual).toHaveLength(1);
      expect(result.proof).toBe(result.original);
    }
    const complex: readonly GeoMultiPolygon[] = [
      [[long[0]![0]!,rect(2,2,2,2)]],
      [[long[0]![0]!],[rect(20,20,2,2)]],
      shape(ring([[0,0],[10,10],[0,10],[10,0]])),
    ];
    for(const x of complex){
      const result=compared(x,shape(rect(1,1,3,3)));
      expect(result.proof).toBe(result.original);
    }
  });
});
