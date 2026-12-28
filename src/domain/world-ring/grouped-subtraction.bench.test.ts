// 任意の計測: Q196_BENCH=1 Q196_BATCH=8 Q196_COUNT=855 npx vitest run
// src/domain/world-ring/grouped-subtraction.bench.test.ts --maxWorkers=1
import { it, expect, vi } from 'vitest';
import { storedCoordinate } from '../geo/seam';
import { POLE_SIDE } from '../ring';
import { vertexCoordKey } from '../vertex-weld';
import { circlingRing, ordinaryRing, worldAreaDeg2, type WorldArea, pointsOf } from './world-ring';
import { prepareGroupedWorldCuts, subtractWorldLandGroupedSteps } from './grouped-subtraction';
import * as land from './world-land';

it.skipIf(process.env.Q196_BENCH !== '1')('B728 5860+855×36点、グループごとの最大停止時間と合計', () => {
  const group = Number(process.env.Q196_BATCH ?? 24);
  const n = Number(process.env.Q196_COUNT ?? 855);
  const c = (lon: number, lat: number) => storedCoordinate({ lon, lat });
  const outer = circlingRing(Array.from({ length: 5860 }, (_, i) => {
    const lon = -179.95 + i * 360 / 5860;
    return c(lon, 6 + 2 * Math.sin(lon * Math.PI / 180) + 0.3 * Math.sin(lon * 9 * Math.PI / 180));
  }), POLE_SIDE.North);
  const subject: WorldArea = [{ outer, holes: [] }];
  const clips: WorldArea[] = Array.from({ length: 855 }, (_, i) => {
    const x = -170 + (i % 45) * 7.5;
    const y = 18 + Math.floor(i / 45) * 3.6;
    return [{
      outer: ordinaryRing(Array.from({ length: 36 }, (_, j) => {
        const t = j * 2 * Math.PI / 36;
        return c(x + 2 * Math.cos(t), y + 1.1 * Math.sin(t));
      })),
      holes: [],
    }];
  });
  const selected = clips.slice(0, n);
  const useCache = process.env.Q621_CACHE_BENCH === '1';
  const spy = vi.spyOn(land, 'subtractWorldLandSteps');
  try {
    function* run(): Generator<void, land.WorldSubtraction, void> {
      if (!useCache) return yield* subtractWorldLandGroupedSteps(subject, selected, group);
      const cache = yield* prepareGroupedWorldCuts(subject, selected, group);
      if (!cache) throw Error('覚えを作れない');
      let before = subject;
      for (const clip of selected) {
        const result = cache.next(before, clip);
        if (result?.kind !== 'ok') throw Error('計測中に覚えが失効した');
        before = result.area;
        yield;
      }
      return { kind: 'ok', area: before };
    }
    const steps = run();
    let result;
    let max = 0;
    let k = 0;
    const start = performance.now();
    do {
      const before = performance.now();
      result = steps.next();
      max = Math.max(max, performance.now() - before);
      k++;
      if (spy.mock.calls.length > Math.ceil(n / group) + 2) throw Error('fallback: ' + spy.mock.calls.length);
    } while (!result.done);
    const ms = performance.now() - start;
    console.log(JSON.stringify({ group, n, useCache, ms, max, k, calls: spy.mock.calls.length, status: result.value.kind }));
    expect(result.value.kind).toBe('ok');
    if (result.value.kind !== 'ok') return;
    expect(result.value.area[0]!.holes).toHaveLength(n);
    expect(spy.mock.calls.every(([s]) => s === subject)).toBe(true);
    expect(new Set(pointsOf(result.value.area).map(vertexCoordKey))).toEqual(
      new Set([...pointsOf(subject), ...selected.flatMap(pointsOf)].map(vertexCoordKey)),
    );
    const expectedArea = worldAreaDeg2(subject) - selected.reduce((s, clip) => s + worldAreaDeg2(clip), 0);
    expect(worldAreaDeg2(result.value.area)).toBeCloseTo(expectedArea, 5);
  } finally {
    spy.mockRestore();
  }
}, 120000);
