// 組み直した輪に元の輪の id を残す決まり（B682。`ring-identity.ts` の頭の注記）。
import { describe, expect, it } from 'vitest';

import type { WorldCoordinate } from '../coordinate';
import { asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide } from '../ring';
import { createVertex } from '../vertex';
import { timePointYear } from '../time/time-point';
import { circlingRing, WHOLE_WORLD_RING } from '../world-ring/world-ring';
import type { RawRing } from './direct-domain';
import { keepRingIds, priorRingsOf, ringsAt, type PriorRing } from './ring-identity';

type Corner = readonly [lon: number, lat: number];
const at = (corners: readonly Corner[]): WorldCoordinate[] => corners.map(([lon, lat]) => ({ lon, lat }));
const raw = (id: string, corners: readonly Corner[], isOuter = true): RawRing => ({
  id: asRingId(id), vertexIds: corners.map((_, i) => asVertexId(`${id}-${String(i)}`)), coords: at(corners), isOuter,
});

/** 元の形: 領土 `out`（0,0)-(40,40)・穴 `hole`（5,5)-(15,15)。 */
const OUT: Corner[] = [[0, 0], [40, 0], [40, 40], [0, 40]];
const HOLE: Corner[] = [[5, 5], [5, 15], [15, 15], [15, 5]];
function priorOf(out: readonly Corner[] = OUT, hole: readonly Corner[] = HOLE): readonly PriorRing[] {
  const places = new Map([
    ...at(out).map((c, i) => [asVertexId(`o${String(i)}`), c] as const),
    ...at(hole).map((c, i) => [asVertexId(`h${String(i)}`), c] as const),
  ]);
  const ids = [...places.keys()];
  return priorRingsOf(createShape([
    createTerritoryRing(asRingId('out'), ids.slice(0, out.length)),
    createHoleRing(asRingId('hole'), ids.slice(out.length), asRingId('out')),
  ]), new Map([...places].map(([id, c]) => [id, createVertex(id, c)])));
}
const idsOf = (raws: readonly RawRing[], prior = priorOf()): string[] => keepRingIds(raws, prior).map((r) => String(r.id));

describe('keepRingIds', () => {
  it('形の変わらない輪は、始まりの頂点や頂点の id が変わっても元の id のまま', () => {
    expect(idsOf([raw('n1', [...HOLE.slice(2), ...HOLE.slice(0, 2)], false), raw('n2', OUT)])).toEqual(['hole', 'out']);
  });

  it('2 つに分かれたら、元の頂点を多く引き継いだ輪だけが元の id を持つ。入力の並びによらない', () => {
    // 広いが元の角は 1 つの片と、狭いが元の角を 3 つ持つ片。
    const wide = raw('wide', [[40, 0], [40, 39], [1, 0]]);
    const three = raw('three', [[0, 0], [0.5, 0], [39, 40], [40, 40], [0, 40]]);
    expect(idsOf([wide, three])).toEqual(['wide', 'out']);
    expect(idsOf([three, wide])).toEqual(['out', 'wide']);
  });

  it('引き継いだ頂点の数が同じなら、広いほうが元の id を持つ', () => {
    const west = raw('west', [[0, 0], [16, 0], [16, 40], [0, 40]]);
    const east = raw('east', [[18, 0], [40, 0], [40, 40], [18, 40]]);
    expect(idsOf([west, east])).toEqual(['west', 'out']);
    expect(idsOf([east, west])).toEqual(['out', 'west']);
  });

  it('頂点の数も広さも同じなら、並びによらず同じ片が元の id を持つ', () => {
    const west = raw('west', [[0, 0], [19, 0], [19, 40], [0, 40]]);
    const east = raw('east', [[21, 0], [40, 0], [40, 40], [21, 40]]);
    const holder = (raws: readonly RawRing[]) => raws[idsOf(raws).indexOf('out')]!.id;
    expect(holder([west, east])).toBe(holder([east, west]));
  });

  it('穴が外とつながって 1 つの領土になったら、領土の id を持ち、穴の id は使わない', () => {
    const joined = raw('n', [[0, 0], [40, 0], [40, 40], [0, 40], [0, 15], [15, 15], [15, 5], [0, 5]]);
    expect(idsOf([joined])).toEqual(['out']);
  });

  it('種類の違う輪の id と、頂点を 1 つも引き継がない輪の id は残さない', () => {
    expect(idsOf([raw('n1', HOLE), raw('n2', [[20, 20], [20, 25], [25, 25]], false)])).toEqual(['n1', 'n2']);
  });

  it('世界の全部を囲む外周は、元もその外周のときだけ id を残す', () => {
    const whole: RawRing = { ...raw('n', []), circling: WHOLE_WORLD_RING };
    const prior = (side?: 'north') =>
      priorRingsOf(createShape([createTerritoryRing(asRingId('w'), side === undefined ? [asVertexId('lost')] : [], undefined, side)]), new Map());
    expect(idsOf([whole], prior('north'))).toEqual(['w']);
    expect(idsOf([whole], prior())).toEqual(['n']);
    expect(idsOf([whole])).toEqual(['n']);
  });

  it('日付変更線の表し方（180 と -180）が違っても、同じ頂点と数える', () => {
    const prior = priorOf([[170, 0], [180, 0], [180, 10], [170, 10]]);
    expect(idsOf([raw('n', [[-180, 0], [-180, 10], [-175, 5]])], prior)).toEqual(['out']);
  });
});

describe('ほかの年の輪の id は、囲む所が重なる輪だけが引き継ぐ', () => {
  /** ほかの年の輪 `other`。`side` があれば、その極の側を囲む一周の輪。 */
  const otherYear = (corners: readonly Corner[], side?: PoleSide): readonly PriorRing[] => {
    const vertices = at(corners).map((c, i) => createVertex(asVertexId(`o${String(i)}`), c));
    const shape = createShape([createTerritoryRing(asRingId('other'), vertices.map((v) => v.id), undefined, side)]);
    return ringsAt(timePointYear(1000), shape, new Map(vertices.map((v) => [v.id, v]))).rings;
  };
  const circling = (corners: readonly Corner[], side: PoleSide): RawRing => ({ ...raw('n', corners), circling: circlingRing(at(corners), side) });
  const kept = (ring: RawRing, prior: readonly PriorRing[]): boolean => idsOf([ring], prior)[0] === 'other';

  const NORTH: Corner[] = [[0, 60], [120, 60], [-120, 60]];
  /** 北の土地に、角 (0,60) だけで接する島。 */
  const ISLAND: Corner[] = [[0, 60], [-10, 50], [0, 40], [10, 50]];
  /** 角 (0,60) から北の土地へ入る面。 */
  const INLAND: Corner[] = [[0, 60], [10, 70], [0, 80], [-10, 70]];

  it('一周の輪と普通の輪: 角 1 つで接するだけなら引き継がず、極の側の土地と重なれば引き継ぐ', () => {
    expect(kept(raw('n', ISLAND), otherYear(NORTH, 'north'))).toBe(false);
    expect(kept(circling(NORTH, 'north'), otherYear(ISLAND))).toBe(false);
    expect(kept(raw('n', INLAND), otherYear(NORTH, 'north'))).toBe(true);
    expect(kept(circling(NORTH, 'north'), otherYear(INLAND))).toBe(true);
    // 同じ輪でも、南極の側を囲むなら逆になる。
    expect(kept(raw('n', ISLAND), otherYear(NORTH, 'south'))).toBe(true);
    expect(kept(raw('n', INLAND), otherYear(NORTH, 'south'))).toBe(false);
  });

  it('一周の輪どうし: 同じ極の側を囲めば引き継ぎ、反対の極の側で角 1 つに接するだけなら引き継がない', () => {
    const lower: Corner[] = [[0, 60], [120, 50], [-120, 50]];
    expect(kept(circling(lower, 'north'), otherYear(NORTH, 'north'))).toBe(true);
    expect(kept(circling(lower, 'south'), otherYear(NORTH, 'north'))).toBe(false);
    // 頂点の組が全部同じでも、囲む極が反対なら別の土地。
    expect(kept(circling(NORTH, 'north'), otherYear(NORTH, 'north'))).toBe(true);
    expect(kept(circling(NORTH, 'south'), otherYear(NORTH, 'north'))).toBe(false);
    expect(kept(circling(NORTH, 'north'), otherYear(NORTH, 'south'))).toBe(false);
  });

  it('日付変更線をまたぐ普通の輪: 角 1 つで接するだけなら引き継がず、重なれば引き継ぐ', () => {
    // 角 (180,0) を、片方は 180、もう片方は -180 と書く。
    const west: Corner[] = [[180, 0], [170, 10], [160, 0], [170, -10]];
    const east: Corner[] = [[-180, 0], [-170, 10], [-160, 0], [-170, -10]];
    const across: Corner[] = [[180, 0], [185, 10], [170, 20], [165, 10]];
    expect(kept(raw('n', east), otherYear(west))).toBe(false);
    expect(kept(raw('n', across), otherYear(west))).toBe(true);
    const far: Corner[] = [[175, 60], [185, 50], [175, 40], [165, 50]];
    const northAt175: Corner[] = [[175, 60], [-65, 60], [55, 60]];
    expect(kept(raw('n', far), otherYear(northAt175, 'north'))).toBe(false);
    expect(kept(raw('n', [[175, 60], [185, 70], [175, 80], [165, 70]]), otherYear(northAt175, 'north'))).toBe(true);
  });

  it('世界の全部を囲む外周は、ほかの年もその外周のときだけ引き継ぐ', () => {
    const whole: RawRing = { ...raw('n', []), circling: WHOLE_WORLD_RING };
    expect(kept(whole, otherYear([], 'north'))).toBe(true);
    expect(kept(whole, otherYear(NORTH, 'north'))).toBe(false);
    expect(kept(raw('n', ISLAND), otherYear([], 'north'))).toBe(false);
  });
});
