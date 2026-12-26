import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import { quantizeCoordinate } from '../geometry/quantize';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { asFeatureId } from '../ids';
import { circlingRing } from '../world-ring/world-ring';
import { detectTerminalOverlaps, type TerminalShape } from './overlap';
import { worldTerminal } from './terminals';

type Pt = readonly [number, number];
const ring = (points: readonly Pt[]): GeoRing => points.map(([x, y]) => createCoordinate(x, y));
const shape = (r: GeoRing): GeoMultiPolygon => [[r]];
const rect = (x: number, y: number, w: number, h: number): GeoRing => ring([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
const tilt = (r: GeoRing): GeoRing => r.map(p => createCoordinate(p.lon + p.lat / 4, p.lat + p.lon / 8));
function compare(terminals: readonly TerminalShape[], seamTurns: readonly number[] = [0]) {
  const stock = { count: 0 }, candidate = { count: 0 };
  const original = detectTerminalOverlaps(terminals, { counter: stock, seamTurns });
  const actual = detectTerminalOverlaps(terminals, { counter: candidate, seamTurns, proveDisjointBeforeKernel: true });
  expect(actual).toEqual(original);
  return { actual, stock: stock.count, candidate: candidate.count };
}
const pair = (a: GeoMultiPolygon, b: GeoMultiPolygon) => [{ id: asFeatureId('b'), shape: b }, { id: asFeatureId('a'), shape: a }];
const left = tilt(rect(0, 0, 4, 4)), right = tilt(rect(4, 0, 4, 4));
function coast(): readonly [GeoRing, GeoRing] {
  const boundary = Array.from({ length: 260 }, (_, i) => quantizeCoordinate(
    createCoordinate(i === 0 || i === 259 ? 0 : .35 * Math.sin(i * .41) + .09 * Math.sin(i * 1.73), i * .02)));
  return [[createCoordinate(-2, 0), ...boundary, createCoordinate(-2, 5.18)],
  [...boundary, createCoordinate(2, 5.18), createCoordinate(2, 0)]];
}
describe('B227: 境界の走査で確実に離れた積を省く', () => {
  it('524頂点の曲がった海岸を完全共有する面は、どちらのリング方向でも積を省く', () => {
    const [a, b] = coast();
    for (const x of [a, [...a].reverse()]) for (const y of [b, [...b].reverse()]) {
      expect(compare(pair(shape(x), shape(y)))).toEqual({ actual: [], stock: 1, candidate: 0 });
    }
  });
  it('共有辺のない一点接触も土地の側が離れていれば省く', () => {
    expect(compare(pair(shape(left), shape(tilt(rect(4, -4, 4, 4)))))).toEqual({ actual: [], stock: 1, candidate: 0 });
  });
  it('接点を通して内外が交代し、最初の非共有点が外でも重なる形を隠さない', () => {
    const a = shape(ring([[0, 0], [2, 3], [4, 0], [2, -1]]));
    const b = shape(ring([[0, 0], [2, -3], [4, 0], [2, 1]]));
    const r = compare(pair(a, b));
    expect(r.actual).toHaveLength(1);
    expect(r.candidate).toBe(1);
  });
  it('交差・途中の頂点・部分共有・同じ側の共有辺を従来に渡す', () => {
    for (const b of [
      tilt(ring([[4, 1], [6, 0], [6, 2]])),
      tilt(ring([[4, 1], [8, 1], [8, 3], [4, 3]])),
      tilt(rect(3, 0, 4, 4)),
      [...left].reverse(),
    ]) expect(compare(pair(shape(left), shape(b))).candidate).toBe(1);
  });
  it('外周の包含、穴の中、穴の境界の完全共有、穴を横切る面を区別する', () => {
    const hole = tilt(rect(1, 1, 2, 2)), a: GeoMultiPolygon = [[left, hole]];
    expect(compare(pair(a, shape(right)))).toEqual({ actual: [], stock: 1, candidate: 0 });
    expect(compare(pair(a, shape(tilt(rect(1.5, 1.5, 1, 1)))))).toEqual({ actual: [], stock: 1, candidate: 0 });
    expect(compare(pair(a, shape([...hole].reverse())))).toEqual({ actual: [], stock: 1, candidate: 0 });
    for (const r of [tilt(rect(.4, .4, .3, .3)), tilt(rect(.5, 1.5, 1, 1))]) {
      const result = compare(pair(a, shape(r)));
      expect(result.actual).toHaveLength(1); expect(result.candidate).toBe(1);
    }
  });
  it('穴の入れ子は退避し、外接矩形だけ重なる別々の穴は退避しない', () => {
    const big = tilt(rect(.5, .5, 3, 3)), small = tilt(rect(1, 1, 1, 1));
    for (const holes of [[big, small], [small, big], [[...big].reverse(), [...small].reverse()]]) {
      expect(compare(pair([[left, ...holes]], shape(right))).candidate).toBe(1);
    }
    const a = tilt(ring([[.5, .5], [3.5, .5], [.5, 3.5]]));
    const b = tilt(ring([[3.5, 3.5], [3.5, 1.5], [1.5, 3.5]]));
    expect(compare(pair([[left, a, b]], shape(right)))).toEqual({ actual: [], stock: 1, candidate: 0 });
  });
  it('複数片は全てを確認し、途中や最後の片に重なりがあれば積を残す', () => {
    const a: GeoMultiPolygon = [[rect(0, 0, 2, 2)], [rect(6, 6, 2, 2)]];
    const b: GeoMultiPolygon = [[rect(0, 6, 2, 2)], [rect(6, 0, 2, 2)]];
    expect(compare(pair(a, b))).toEqual({ actual: [], stock: 1, candidate: 0 });
    expect(compare(pair(a, [...b, [rect(6.5, 6.5, .2, .2)]])).actual).toHaveLength(1);
  });
  it('格子以下の断片が生じた片側細分と小さな本物の重なりを残す', () => {
    const a = shape(ring([[85.101522, -48.3388263], [85.177482, -48.3012963], [85.156632, -48.2590963], [85.080672, -48.2966263]]));
    const b = shape(ring([[85.101522, -48.3388263], [85.109962, -48.3346563], [85.118402, -48.3304863],
    [85.126842, -48.3263163], [85.135282, -48.3221463], [85.143722, -48.3179763], [85.152162, -48.3138063],
    [85.160602, -48.3096363], [85.169042, -48.3054663], [85.177482, -48.3012963], [85.198332, -48.3434963], [85.122372, -48.3810263]]));
    const result = compare(pair(a, b));
    expect(result.actual[0]?.belowGrid).toBe(true); expect(result.candidate).toBe(1);
    const tiny = shape(rect(0, 0, 1e-7, 1e-7));
    expect(compare(pair(tiny, tiny)).actual).toHaveLength(1);
    expect(compare(pair(shape(rect(0, 0, 10, 10)), shape(rect(9.9999999, 0, 10, 10)))).actual).toHaveLength(1);
  });
  it('近接する別の辺と格子外座標は省かない', () => {
    const near = right.map(p => quantizeCoordinate(createCoordinate(p.lon + 2e-7, p.lat)));
    expect(compare(pair(shape(left), shape(near))).candidate).toBe(1);
    const legacy = right.map(p => createCoordinate(p.lon + 2e-9, p.lat - 2e-9));
    expect(compare(pair(shape(left), shape(legacy))).candidate).toBe(1);
  });
  it('自己交差・穴が外へ出る・同一形状の片の重なりは前提が崩れているため省かない', () => {
    const star = shape(tilt(ring([[0, 0], [4, 4], [0, 4], [4, 0]])));
    expect(compare(pair(star, shape(tilt(rect(1, 1, 2, 2))))).candidate).toBe(1);
    const broken: GeoMultiPolygon = [[left, tilt(rect(5, 1, 1, 1))]];
    expect(compare(pair(broken, shape(right))).candidate).toBe(1);
    expect(compare(pair([[left], [tilt(rect(1, 1, 2, 2))]], shape(right))).candidate).toBe(1);
  });
  it('日付変更線の重なり・一周する輪の経路を保つ', () => {
    const date = compare(pair(shape(rect(178, 0, 3, 4)), shape(rect(-179.0000001, 1, 2, 2))), [-1, 0, 1]);
    expect(date.actual).toHaveLength(1); expect(date.candidate).toBe(date.stock);
    const world = worldTerminal([{ outer: circlingRing(ring([[0, 60]]), 'north'), holes: [] }])!;
    const r = compare([{ ...world, id: asFeatureId('world') }, { shape: shape(rect(0, 50, 10, 20)), id: asFeatureId('ordinary') }], [-1, 0, 1]);
    expect(r.actual).toHaveLength(1); expect(r.candidate).toBe(r.stock);
  });
});
