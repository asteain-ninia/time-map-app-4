// 後の年に歴史の錨が多い面との重なりの解決で、［適用］の計算が 1 区切りの間に行う量と、全部で行う量。時間ではなく数で見る。
//
// 画面へ譲るのは区切りの所だけなので、1 区切りの仕事が「錨の数 × 錨の数」になると、錨の多い書類で画面が止まる。
// 錨を 2 倍にしたとき、いちばん重い区切りの仕事も、全部の仕事も 2 倍ほどで済むことを固定する。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ times: 0, longitudes: 0 }));

vi.mock('../domain/time/normalized', async (original) => {
  const real = await original<typeof import('../domain/time/normalized')>();
  const counted = <A extends unknown[], R>(run: (...args: A) => R) => (...args: A): R => {
    work.times += 1;
    return run(...args);
  };
  return { ...real, compare: counted(real.compare), normalize: counted(real.normalize), isWithin: counted(real.isWithin) };
});
vi.mock('../domain/geo/seam', async (original) => {
  const real = await original<typeof import('../domain/geo/seam')>();
  return {
    ...real,
    anchorLonToRef: (...args: Parameters<typeof real.anchorLonToRef>) => {
      work.longitudes += 1;
      return real.anchorLonToRef(...args);
    },
  };
});
vi.mock('./shell/useDeferredCommit', async (original) => ({
  ...(await original<typeof import('./shell/useDeferredCommit')>()),
  defaultCommitScheduler: (run: () => void) => queueMicrotask(run),
}));

import { createCoordinate } from '../domain/coordinate';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildSnapshot } from '../domain/editing/index';
import { asRingId, asVertexId } from '../domain/ids';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { buildEmptyProject } from './file-ops/save-context';
import { clearLiveLookupCache } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

const T = timePointYear(1000);

/** a の右上の角を、歴史の錨が `anchors` 本ある b の中へ動かし、`keep` を残して解決する。いちばん重い区切りの仕事と、年を比べた数の合計を返す。 */
async function resolve(anchors: number, keep: 'a' | 'b'): Promise<{ times: number; longitudes: number; trims: number; allTimes: number }> {
  clearLiveLookupCache();
  const a = leafTile('a', -100, 0, 40, 30);
  const root: DomainRoot = {
    ...buildEmptyProject(),
    histories: [
      history('b', Array.from({ length: anchors }, (_, i) => {
        // a と重ならない側の辺だけが、年ごとに少しずつ違う。
        const tile = leafTile('b', -40, -20, 30 + (i % 50) * 0.1, 40);
        return { year: 1000 + i, features: [tile.feature], vertices: tile.vertices };
      })),
      history('a', [{ year: 900, features: [a.feature], vertices: a.vertices }]),
    ],
  };
  let n = 0;
  const binding = createLiveShapeEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  }, UI_COMMAND_LABEL.VertexMove);
  const corner = a.vertices[2]!;
  const proposal = createEditProposal(fid('a'), T, buildSnapshot({
    feature: a.feature, vertices: [createVertex(corner.id, createCoordinate(-25, 30))],
  }));
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
  const most = { times: 0, longitudes: 0, trims: 0, allTimes: 0 };
  const closeStep = (): void => {
    most.allTimes += work.times;
    most.times = Math.max(most.times, work.times);
    most.longitudes = Math.max(most.longitudes, work.longitudes);
    work.times = 0;
    work.longitudes = 0;
  };
  work.times = 0;
  work.longitudes = 0;
  const result = await new Promise<ProcessResult<DomainRoot> | undefined>((onFinished) => {
    binding.applyResolutionsWithProgressFor(proposal)(
      first.conflicts.map((c) => ({
        conflictId: c.id, priorityFeatureId: fid(keep), adjustFeatureId: fid(keep === 'a' ? 'b' : 'a'),
      })),
      {
        isCurrent: () => true,
        onProgress: ({ stage }) => {
          closeStep();
          if (stage === 'trim') most.trims += 1;
        },
        onFinished,
      },
    );
  });
  closeStep();
  expect(result?.status).toBe(PROCESS_STATUS.Committed);
  return most;
}

describe('後の年に歴史の錨が多い面との重なりの解決', () => {
  // 時計を区切りのたびに進めて、区切りごとに必ず画面へ譲らせる。
  beforeEach(() => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 200));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['a', 'b'] as const)('%s を残すとき、いちばん重い区切りの仕事も全部の仕事も、錨の数の 2 乗にならない', async (keep) => {
    // 錨の少ない系列は引き方が違う（`anchor-series.ts` の `ORDER_PROOF_MIN_ENTRIES`）ので、それより多い本数で比べる。
    const few = await resolve(200, keep);
    const many = await resolve(400, keep);
    expect(few.times).toBeGreaterThan(100);
    expect(few.longitudes).toBeGreaterThan(0);
    expect(many.times / few.times).toBeLessThan(2.6);
    expect(many.longitudes / few.longitudes).toBeLessThan(2.6);
    expect(many.allTimes / few.allTimes).toBeLessThan(2.6);
  });

  it('錨の多い面を削るときは、削る年ごとに区切る', async () => {
    expect((await resolve(100, 'a')).trims).toBeGreaterThanOrEqual(100);
  });
});
