// 変異検査で見つけた、直接のテストで検証していなかった挙動（2026-12-25）。対象は impact.ts（単独で
// 所有している頂点の数）。

import { describe, expect, it } from 'vitest';

import { getCalendar } from '../time/calendar';

import { deleteFeatureFromHistories } from './bundle';
import { fid, leafTile, ownSeriesOfSlices } from './fixtures';
import { describeDeletionImpact } from './impact';

const calendar = getCalendar('gregorian');

describe('describeDeletionImpact — 独り占めしている頂点だけを数える', () => {
  it('隣と共有している頂点は数えず、自分の頂点も相手の分に数えない', () => {
    // a の 4 頂点のうち (10,10) の 1 個だけを b と共有する。
    const a = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 10, 10, 10, 10, undefined, [a]);
    const histories = ownSeriesOfSlices(calendar, { features: [a.feature, b.feature], vertices: [...a.vertices, ...b.vertices] });
    const after = deleteFeatureFromHistories(histories, fid('a'), calendar)?.histories ?? null;

    const impact = describeDeletionImpact(histories, after, fid('a'), calendar);

    expect(impact.vertexCount).toBe(4);
    expect(impact.soleVertexCount).toBe(3);
  });

  it('別の年の地物と共有している頂点も、独り占めとは数えない', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    // 2 枚目の年にだけ居る c が、a の (10,10) を共有する。
    const c = leafTile('c', 10, 10, 10, 10, undefined, [a]);
    const histories = ownSeriesOfSlices(
      calendar,
      { features: [a.feature], vertices: a.vertices },
      { features: [c.feature], vertices: c.vertices },
    );
    const after = deleteFeatureFromHistories(histories, fid('a'), calendar)?.histories ?? null;

    const impact = describeDeletionImpact(histories, after, fid('a'), calendar);

    expect(impact.vertexCount).toBe(4);
    expect(impact.soleVertexCount).toBe(3);
  });
});
