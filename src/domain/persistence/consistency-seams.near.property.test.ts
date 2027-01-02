// T 字の継ぎ目を範囲で絞って調べる道（同じ地物の錨が同じ座標で引く辺と頂点を 1 つずつにまとめる。B490・B1160）が、絞らずに 1 本ずつ
// 調べる道と同じ T 字を返すこと。
//
//   npx vitest run src/domain/persistence/consistency-seams.near.property.test.ts

import { expect, it } from 'vitest';

import { history, leafTile, rng, type EntrySpec } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { distinctAnchorTimes } from './consistency';
import { tJunctionSlices } from './consistency-seams';

const CAL = getCalendar('gregorian');

/** 見つけた T 字を、年の番号と位置・地物の組の 1 件ずつに並べる。 */
const tJunctionKeys = (...args: Parameters<typeof tJunctionSlices>): string[] =>
  [...tJunctionSlices(...args)].flatMap(([spot, slices]) => [...slices].map((slice) => JSON.stringify([slice, ...(JSON.parse(spot) as unknown[])])));

it('範囲を全部にしても絞らなくても、年を 1 つずつ調べた T 字と同じ', () => {
  let found = 0;
  for (let seed = 1; seed <= 150; seed += 1) {
    const next = rng(seed);
    const int = (n: number): number => Math.floor(next() * n);
    const histories = ['a', 'b', 'c'].flatMap((name) => {
      const specs = Array.from({ length: 1 + int(8) }, (): EntrySpec => {
        const year = int(12);
        // 角が相手の辺の途中・同じ点・離れた位置に来る、粗い格子の四角形。経度 180 をまたぐ位置にも
        // 置く。
        const tile = leafTile(name, (seed % 3 === 0 ? 176 : 0) + int(3) * 2, int(3) * 2, 2 + int(2) * 2, 2 + int(2) * 2);
        return { year, ...(next() < 0.3 ? { end: year + 1 + int(4) } : {}), features: [tile.feature], vertices: tile.vertices };
      });
      if (next() < 0.8) specs.sort((p, q) => p.year - q.year);
      // まれに、同じ地物の歴史が 2 本ある壊れた記録。
      return next() < 0.1 ? [history(name, specs), history(name, specs.slice(0, 1))] : [history(name, specs)];
    });
    const times = distinctAnchorTimes(histories, CAL);
    const every = tJunctionKeys(histories, times, CAL);
    // 年を 1 つずつ渡して集めた答え（鍵の先頭は、渡した年の並びでの番号）。
    const oneByOne = times.flatMap((time, i) =>
      tJunctionKeys(histories, [time], CAL).map((key) => JSON.stringify([i, ...(JSON.parse(key) as unknown[]).slice(1)])));
    const near = tJunctionKeys(histories, times, CAL, { point: () => true, edge: () => true });
    expect(every.sort()).toEqual(oneByOne.sort());
    expect(near.sort()).toEqual(every);
    found += every.length;
  }
  expect(found).toBeGreaterThan(300);
});
