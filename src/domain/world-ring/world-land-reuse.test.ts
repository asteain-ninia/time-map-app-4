// 重なりの検出・削る前の確かめ・引いた後の検算が、同じ 2 つの土地の共通部分を 1 度だけ計算する（B819）。
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCoordinate } from '../coordinate';
import polygonClipping from '../geometry/polygon-clipping/polygon-clipping.js';
import type { GeoMultiPolygon } from '../geometry/types';
import { asFeatureId } from '../ids';
import { POLE_SIDE } from '../ring';
import { detectTerminalOverlaps, seamContinuousShape } from '../spatial/overlap';
import { worldTerminal } from '../spatial/terminals';
import { subtractWorldLand, worldAreaOfPlanar, worldCommonDeg2 } from './world-land';
import { circlingRing, type WorldArea } from './world-ring';

const box = (west: number, south: number, east: number, north: number): GeoMultiPolygon =>
  [[[createCoordinate(west, south), createCoordinate(east, south), createCoordinate(east, north), createCoordinate(west, north)]]];
const cap = (lat: number): WorldArea => [{
  outer: circlingRing([0, 120, -120].map((lon) => createCoordinate(lon, lat)), POLE_SIDE.South), holes: [],
}];

afterEach(() => vi.restoreAllMocks());

describe('同じ 2 つの土地の共通部分', () => {
  it('検出した重なりを、続けて引くときの検算で使い回す。形の物が違えば計算し直す', () => {
    const land = cap(-60);
    const face = box(10, -70, 30, -50);
    const intersect = vi.spyOn(polygonClipping, 'intersection');
    const runs = (run: () => unknown): number => {
      intersect.mockClear();
      run();
      return intersect.mock.calls.length;
    };
    const terminals = [{ id: asFeatureId('a'), ...worldTerminal(land)! }, { id: asFeatureId('b'), shape: face }];
    expect(detectTerminalOverlaps(terminals)).toHaveLength(1);
    expect(runs(() => worldCommonDeg2(land, worldAreaOfPlanar(face)))).toBe(0);
    expect(worldCommonDeg2(land, worldAreaOfPlanar(face))).toBeCloseTo(200, 6);
    expect(subtractWorldLand(land, worldAreaOfPlanar(face)).kind).toBe('ok');
    expect(runs(() => worldCommonDeg2(land, worldAreaOfPlanar(box(10, -70, 30, -50))))).toBeGreaterThan(0);
    expect(worldCommonDeg2(land, worldAreaOfPlanar(box(10, -65, 30, -50)))).toBeCloseTo(100, 6);
    expect(worldCommonDeg2(cap(-65), worldAreaOfPlanar(face))).toBeCloseTo(100, 6);
  });

  it('経度をそろえても動かない形は元の物のまま使い、日付変更線をまたぐ形はそろえた物を使う', () => {
    const still = box(10, -70, 30, -50);
    expect(seamContinuousShape(still).shape).toBe(still);
    const across = box(170, -70, -170, -50);
    const { shape } = seamContinuousShape(across);
    expect(shape).not.toBe(across);
    const lons = shape[0]![0]!.map((p) => p.lon);
    expect(Math.max(...lons) - Math.min(...lons)).toBe(20);
  });

  it('使われなくなった土地の控えは残らない', async () => {
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc') as () => void;
    const land = cap(-60);
    const gone = (() => {
      const face = box(10, -70, 30, -50);
      const area = worldAreaOfPlanar(face);
      worldCommonDeg2(land, area);
      return [new WeakRef<object>(face), new WeakRef<object>(area)];
    })();
    // WeakRef は、作った回の処理が終わるまで中身を保つ。
    await new Promise((resolve) => setTimeout(resolve, 0));
    collect();
    expect(gone.map((ref) => ref.deref())).toEqual([undefined, undefined]);
    expect(worldCommonDeg2(land, land)).toBeGreaterThan(0);
  });
});
