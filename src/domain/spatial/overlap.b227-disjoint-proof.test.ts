import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { asFeatureId } from '../ids';
import { circlingRing } from '../world-ring/world-ring';
import { detectTerminalOverlaps, type TerminalShape } from './overlap';
import { worldTerminal } from './terminals';

type Point = readonly [number, number];
const ring = (points: readonly Point[]): GeoRing => points.map(([x, y]) => createCoordinate(x, y));
const shape = (r: GeoRing): GeoMultiPolygon => [[r]];
const rect = (x: number, y: number, w: number, h: number): GeoRing =>
  ring([[x,y],[x+w,y],[x+w,y+h],[x,y+h]]);
// 2進数でも格子でも厳密に表せるせん断。同じ斜辺を共有する面の外接矩形には正の面積がある。
const tilt = (r: GeoRing): GeoRing => r.map(p => createCoordinate(p.lon + p.lat / 4, p.lat + p.lon / 8));
function tile(x: number, y: number): GeoRing {
  const points: Point[] = [];
  const steps = Array.from({length: 16}, (_, i) => i / 16);
  for (const t of steps) points.push([x + 4*t, y]);
  for (const t of steps) points.push([x + 4, y + 4*t]);
  for (const t of steps) points.push([x + 4 - 4*t, y + 4]);
  for (const t of steps) points.push([x, y + 4 - 4*t]);
  return tilt(ring(points));
}
function compared(terminals: readonly TerminalShape[], seamTurns: readonly number[] = [0]) {
  const stock = { count: 0 }, proof = { count: 0 };
  const expected = detectTerminalOverlaps(terminals, { counter: stock, seamTurns });
  const actual = detectTerminalOverlaps(terminals, { counter: proof, seamTurns, proveDisjointBeforeKernel: true });
  expect(actual).toEqual(expected);
  return { actual, stock: stock.count, proof: proof.count };
}
const pair = (a: GeoMultiPolygon, b: GeoMultiPolygon): TerminalShape[] => [
  { id: asFeatureId('b'), shape: b }, { id: asFeatureId('a'), shape: a },
];
const a = tile(0,0), b = tile(4,0);

describe('B227: 積の前段で省くのは土地が重ならないと確かめた形だけ', () => {
  it('同じ斜辺の中間点まで完全に一致すれば、向きに関わらず積を省く。既定は従来の積を呼ぶ', () => {
    for (const x of [b,[...b].reverse()]) {
      expect(compared(pair(shape(a),shape(x)))).toEqual({actual:[],stock:1,proof:0});
    }
    // 端点1個だけを共有する斜めの配置も省く。
    expect(compared(pair(shape(a),shape(tile(4,-4))))).toEqual({actual:[],stock:1,proof:0});
  });

  it('角が少ない凹んだ輪にも支持線があれば省く。部分細分・T字・内部を横切る形は省かない', () => {
    const c=tilt(ring([[0,0],[4,0],[4,4],[2,4],[2,2],[0,2]]));
    const d=tilt(ring([[4,0],[8,0],[8,2],[6,2],[6,4],[4,4]]));
    expect(compared(pair(shape(c),shape(d)))).toEqual({actual:[],stock:1,proof:0});
    for (const other of [
      tilt(rect(4,0,4,4)), // 片側だけに中間点あり
      tilt(ring([[4,1],[6,0],[6,2]])), // 支持線の途中の一点に接する
      tilt(rect(3,0,4,4)), a,
    ]) {
      const result=compared(pair(shape(a),shape(other)));
      expect(result.stock).toBe(1);
      expect(result.proof).toBe(1);
    }
  });

  it('穴が境から離れて正常なら省けるが、穴の中の面と穴をまたぐ面は従来の計算に渡す', () => {
    const holed:GeoMultiPolygon=[[a,tilt(rect(1,1,2,2))]];
    expect(compared(pair(holed,shape(b)))).toEqual({actual:[],stock:1,proof:0});
    const inner=compared(pair(holed,shape(tilt(rect(1.5,1.5,1,1)))));
    expect(inner).toEqual({actual:[],stock:1,proof:1});
    const crosses=compared(pair(holed,shape(tilt(rect(.5,1.5,1,1)))));
    expect(crosses.actual).toHaveLength(1);
    expect(crosses.proof).toBe(crosses.stock);
  });

  it('全ての飛び地同士の矩形が離れる形を省く。外周だけでなく穴を含め、重なる片は残す', () => {
    const first:GeoMultiPolygon=[[rect(0,0,2,2)],[rect(6,6,2,2)]];
    const second:GeoMultiPolygon=[[rect(0,6,2,2)],[rect(6,0,2,2)]];
    expect(compared(pair(first,second))).toEqual({actual:[],stock:1,proof:0});
    const actual=compared(pair(first,[...second,[rect(1,1,2,2)]]));
    expect(actual.actual).toHaveLength(1);
    expect(actual.proof).toBe(1);
    const broken:GeoMultiPolygon=[[first[0]![0]!,rect(0,6,2,2)],first[1]!];
    expect(compared(pair(broken,second)).proof).toBe(1);
  });

  it('格子以下の断片が生じた非対称の細分を確実に旧経路へ戻す', () => {
    const x=shape(ring([[85.101522,-48.3388263],[85.177482,-48.3012963],[85.156632,-48.2590963],[85.080672,-48.2966263]]));
    const y=shape(ring([[85.101522,-48.3388263],[85.109962,-48.3346563],[85.118402,-48.3304863],
      [85.126842,-48.3263163],[85.135282,-48.3221463],[85.143722,-48.3179763],
      [85.152162,-48.3138063],[85.160602,-48.3096363],[85.169042,-48.3054663],
      [85.177482,-48.3012963],[85.198332,-48.3434963],[85.122372,-48.3810263]]));
    const result=compared(pair(x,y));
    expect(result.stock).toBe(1);
    expect(result.proof).toBe(1);
    expect(result.actual).toHaveLength(1);
    expect(result.actual[0]?.belowGrid).toBe(true);
  });

  it('実在する小さな全面重複、1目盛り幅、格子外の古い座標を隠さない', () => {
    const tiny = shape(rect(0,0,1e-7,1e-7)), large = shape(rect(0,0,10,10));
    for (const [x,y] of [[tiny,tiny],[large,shape(rect(9.9999999,0,10,10))]] as const) {
      const result = compared(pair(x,y));
      expect(result.actual).toHaveLength(1);
      expect(result.proof).toBe(result.stock);
    }
    const legacy=shape(b.map(p=>createCoordinate(p.lon+2e-9,p.lat-2e-9)));
    expect(compared(pair(shape(a),legacy)).proof).toBe(1);
  });

  it('自己交差・何度も曲がる輪・日付変更線・一周する輪の組を隠さない', () => {
    const star=shape(tilt(ring([[0,0],[4,4],[0,4],[4,0]])));
    expect(compared(pair(star,shape(tilt(rect(1,1,2,2))))).proof).toBe(1);
    const wave=Array.from({length:20},(_,i)=>createCoordinate(i%2===0?0:.25,i/4));
    const w1=shape([createCoordinate(-2,0),...wave,createCoordinate(-2,4.75)]);
    const w2=shape([...wave,createCoordinate(2,4.75),createCoordinate(2,0)]);
    expect(compared(pair(w1,w2))).toEqual({actual:[],stock:1,proof:1});
    const date=compared(pair(shape(rect(178,0,3,4)),shape(rect(-179.0000001,1,2,2))),[-1,0,1]);
    expect(date.actual).toHaveLength(1);
    const world=worldTerminal([{outer:circlingRing(ring([[0,60]]),'north'),holes:[]}])!;
    const w=compared([{...world,id:asFeatureId('world')},{shape:shape(rect(0,50,10,20)),id:asFeatureId('ordinary')}],[-1,0,1]);
    expect(w.actual).toHaveLength(1);
    expect(w.proof).toBe(w.stock);
  });
});
