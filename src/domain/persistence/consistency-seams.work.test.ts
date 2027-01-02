// T 字の継ぎ目を範囲で絞って調べる処理量（B1160）。時間ではなく、頂点が辺の途中に乗るかを判定した回数で
// 確認する。
import { expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ pairs: 0 }));
vi.mock('../knife/split-geometry', async (original) => {
  const real = await original<typeof import('../knife/split-geometry')>();
  return {
    ...real,
    liesMidEdge: (...args: Parameters<typeof real.liesMidEdge>) => {
      work.pairs += 1;
      return real.liesMidEdge(...args);
    },
  };
});

import { history, leafTile } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { distinctAnchorTimes } from './consistency';
import { tJunctionSlices } from './consistency-seams';

const CAL = getCalendar('gregorian');

it('動いていない頂点と辺は、歴史の錨の数によらず 1 度だけ比べる', () => {
  const pairsWith = (anchors: number): number => {
    // a の角 2 つが、b の西の辺の途中に乗る。
    const entries = (id: string, tile: ReturnType<typeof leafTile>) =>
      history(id, Array.from({ length: anchors }, (_, i) => ({ year: i, features: [tile.feature], vertices: tile.vertices })));
    const histories = [entries('a', leafTile('a', 0, 2, 10, 4)), entries('b', leafTile('b', 10, 0, 10, 10))];
    const times = distinctAnchorTimes(histories, CAL);
    work.pairs = 0;
    const found = tJunctionSlices(histories, times, CAL, { point: () => true, edge: () => true });
    expect([...found.values()].map((slices) => slices.size)).toEqual([times.length, times.length]);
    return work.pairs;
  };
  const few = pairsWith(5);
  expect(few).toBeGreaterThan(0);
  expect(pairsWith(50)).toBe(few);
});
