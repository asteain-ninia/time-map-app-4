// 削除の判定が、時刻をまたいで集約地物の形の判定を使い回すこと。
//
// 判定は、錨が始まる時刻ごとの世界を 1 つずつ形の検査に掛ける。名前を変えただけの錨でも時刻は
// 1 つ増えるので、使い回さないと、形が何も変わっていないのに時刻の数だけ和を作り直す。
// 時間ではなく、集合演算の和を呼んだ回数で見る。

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';

import { deleteFeatureFromHistories } from './bundle';
import { DELETE_VERDICT, judgeDeletion } from './eligibility';
import { aggregate, fid, history, leafTile } from './fixtures';

const work = vi.hoisted(() => ({ unions: 0 }));

vi.mock('../geometry/boolean-ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../geometry/boolean-ops')>();
  return {
    ...actual,
    union: (a: Parameters<typeof actual.union>[0], b: Parameters<typeof actual.union>[1]) => {
      work.unions += 1;
      return actual.union(a, b);
    },
  };
});

const calendar = getCalendar('gregorian');

/**
 * 3×3 の升目の集約地物 `grid` と、2 升の集約地物 `pair`。升 `t00` は、`years` の年ごとに錨を持つ
 * （`widths` があれば、その年の幅）。ほかの升は錨 1 枚。
 */
function world(years: readonly number[], widths?: readonly number[]): FeatureHistory[] {
  const histories: FeatureHistory[] = [];
  const gridIds: string[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const id = `t${String(col)}${String(row)}`;
      gridIds.push(id);
      const own = id === 't00' ? years : [0];
      histories.push(
        history(
          id,
          own.map((year, i) => {
            const tile = leafTile(id, col * 10, row * 10, id === 't00' ? (widths?.[i] ?? 10) : 10, 10, 'grid');
            return { year, features: [tile.feature], vertices: tile.vertices };
          }),
        ),
      );
    }
  }
  for (const [i, id] of ['p0', 'p1'].entries()) {
    const tile = leafTile(id, 100 + i * 10, 0, 10, 10, 'pair');
    histories.push(history(id, [{ year: 0, features: [tile.feature], vertices: tile.vertices }]));
  }
  histories.push(history('grid', [{ year: 0, features: [aggregate('grid', gridIds)], vertices: [] }]));
  histories.push(history('pair', [{ year: 0, features: [aggregate('pair', ['p0', 'p1'])], vertices: [] }]));
  return histories;
}

/** 角の升 `t22` を消す判定で、和を呼んだ回数。 */
function unionsToJudge(histories: readonly FeatureHistory[]): number {
  const after = deleteFeatureFromHistories(histories, fid('t22'), calendar)?.histories ?? null;
  work.unions = 0;
  expect(judgeDeletion(histories, after, fid('t22'), calendar).kind).toBe(DELETE_VERDICT.Allowed);
  return work.unions;
}

describe('削除の判定は、時刻をまたいで形の判定を使い回す', () => {
  beforeEach(() => {
    work.unions = 0;
  });

  it('形が同じ錨で時刻が増えても、和を呼ぶ回数は時刻 1 つのときと同じ', () => {
    const once = unionsToJudge(world([0]));
    expect(once).toBeGreaterThan(0);
    expect(unionsToJudge(world([0, 100, 200, 300]))).toBe(once);
  });

  it('形が変わった時刻では、その升を下位領域に持つ集約地物だけを調べ直す', () => {
    const once = unionsToJudge(world([0]));
    // 2 升の集約地物だけの世界で和を呼ぶ回数（升目のほうの 1 回分を引くのに使う）。
    const gridOnly = once - 1;
    // 年 100 に t00 の幅が変わる: 升目だけをもう 1 度調べる（2 升のほうは調べ直さない）。
    expect(unionsToJudge(world([0, 100, 200], [10, 8, 8]))).toBe(once + gridOnly);
  });
});
