import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../anchor-series';
import { aggregate, anchorOf, leafTile } from '../deletion/fixtures';
import { asFeatureId } from '../ids';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { timePointYear } from '../time/time-point';

import { plannedLaterEvents } from './fixtures-later-events';
import { planMergeLaterEvents } from './later-events';

type Period = readonly [start: number, parent?: string];

/**
 * 国 R の下に、2 つの上位領域を年によって移る地物 C を `count` 段重ねる。C1 は A1 から 100 年に B1 の下へ
 * 移り、A2・B2 は C1 の下にある。いちばん下の C は 200 年に最上位へ出て、R がその下へ入る。
 */
function layeredWorld(count: number): FeatureHistory[] {
  let tiles = 0;
  const history = (id: string, periods: readonly Period[]): FeatureHistory => ({
    featureId: asFeatureId(id),
    series: { entries: periods.map(([start, parent]) => createAnchorEntry(anchorOf(`${id}@${start}`, [aggregate(id, parent)], []), timePointYear(start), null)) },
  });
  const province = (parent: string): FeatureHistory => {
    const id = `p-${parent}`;
    const tile = leafTile(id, -170 + 2 * tiles, 0, 1, 1, parent);
    tiles += 1;
    return {
      featureId: asFeatureId(id),
      series: { entries: [createAnchorEntry(anchorOf(`${id}@0`, [tile.feature], tile.vertices), timePointYear(0), null)] },
    };
  };
  const out = [history('R', [[0], [200, `C${count}`]]), province('R'), history('Z', [[0]]), province('Z')];
  for (let i = 1; i <= count; i += 1) {
    const above = i === 1 ? 'R' : `C${i - 1}`;
    const [a, b, c] = [`A${i}`, `B${i}`, `C${i}`];
    const moves: Period[] = [[0, a], [100, b]];
    if (i === count) moves.push([200]);
    out.push(history(a, [[0, above]]), history(b, [[0, above]]), history(c, moves), province(a), province(b), province(c));
  }
  return out;
}

const planOf = (count: number) => {
  const planned = planMergeLaterEvents(layeredWorld(count), ['R', 'Z'].map(asFeatureId), ['R', 'Z'].map(asFeatureId), timePointYear(50), CAL);
  if (planned.kind !== 'ok') throw new Error(planned.kind);
  return plannedLaterEvents(planned);
};

describe('planMergeLaterEvents', () => {
  // 下へたどる道は 1 段ごとに倍になる。道の数だけ計算すると、20 段では 2 秒を超える。直した後は数ミリ秒で、
  // 途中で待ちの無い計算は検査の時間切れでは止まらないので、かかった時間を測る。
  it('上下が年によって入れ替わり、上位領域が 2 つずつある段を重ねても、すぐに終わる', () => {
    const shallow = planOf(2);
    const started = performance.now();
    expect(planOf(20)).toEqual(shallow);
    expect(performance.now() - started).toBeLessThan(700);
  });
});
