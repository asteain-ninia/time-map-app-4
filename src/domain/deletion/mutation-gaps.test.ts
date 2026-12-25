// 変異検査で見つけた、直接の検査が固定していなかった動き（2026-12-25）。
// 対象は eligibility.ts（束の扱い）と impact.ts（独り占めしている頂点の数）。

import { describe, expect, it } from 'vitest';

import { createVertexStore } from '../vertex';

import { DELETE_VERDICT, judgeDeletion } from './eligibility';
import { aggregate, anchorOf, fid, leafTile } from './fixtures';
import { describeDeletionImpact } from './impact';
import { createDeletionState } from './state';

describe('describeDeletionImpact — 独り占めしている頂点だけを数える', () => {
  it('隣と共有している頂点は数えず、自分の頂点も相手の分に数えない', () => {
    // a の 4 頂点のうち (10,10) の 1 個だけを b と共有する。
    const a = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 10, 10, 10, 10, undefined, [a]);
    const state = createDeletionState([
      anchorOf('an-0', [a.feature, b.feature], [...a.vertices, ...b.vertices]),
    ]);

    const impact = describeDeletionImpact(state, fid('a'));

    expect(impact.vertexCount).toBe(4);
    expect(impact.soleVertexCount).toBe(3);
  });

  it('別の年の地物と共有している頂点も、独り占めとは数えない', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    // 2 枚目の錨にだけ居る c が、a の (10,10) を共有する。
    const c = leafTile('c', 10, 10, 10, 10, undefined, [a]);
    const state = createDeletionState([
      anchorOf('an-0', [a.feature], a.vertices),
      anchorOf('an-1', [c.feature], c.vertices),
    ]);

    const impact = describeDeletionImpact(state, fid('a'));

    expect(impact.vertexCount).toBe(4);
    expect(impact.soleVertexCount).toBe(3);
  });
});

describe('judgeDeletion — 束の扱い', () => {
  it('どの錨からも指されていない束があっても、判定は落ちずに答える', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const agg = aggregate('agg', ['a', 'b']);
    const state = createDeletionState(
      [anchorOf('an-0', [agg, a.feature, b.feature], [...a.vertices, ...b.vertices])],
      {
        bundles: [{ features: [], vertices: () => createVertexStore([]) }],
        slots: [undefined],
      },
    );

    // a は agg から参照されているので掃除の判定まで進み、b が残るので許される。
    expect(judgeDeletion(state, fid('a')).kind).toBe(DELETE_VERDICT.Allowed);
  });
});
