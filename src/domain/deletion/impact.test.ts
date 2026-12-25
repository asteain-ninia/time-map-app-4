// U31 deletion — 「消す前に何が起きるかを見せる」説明器の検査（設計書 §A.3 / §N-3、
// 増分 7 の中身 6）。
//
// 所有者の裁定は「削除＝その地物の錨をすべて消し、子は最上位へ昇格。**消す前に影響を
// 見せる**」なので、ここで固定するのは **数え上げが実際の結果と一致すること**である
// （文言は UI 側の `delete-impact.test.ts` が見る）。対象のほかに居なくなる集約地物は、確定の
// 結果から数える `cascade.test.ts` が見る（B293）。

import { describe, expect, it } from 'vitest';

import { asFeatureId, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';

import { deleteFeatureFromHistories } from './bundle';
import { DELETE_VERDICT } from './eligibility';
import { aggregate, fid, leafTile, ownSeriesOfSlices } from './fixtures';
import { describeDeletionImpact, directChildCountAt } from './impact';

const calendar = getCalendar('gregorian');

/** 確定と同じ削除の後の記録を渡して数える。 */
function impactOf(histories: readonly FeatureHistory[], id: FeatureId, starts: readonly TimePoint[] = []) {
  const after = deleteFeatureFromHistories(histories, id, calendar)?.histories ?? null;
  return describeDeletionImpact(histories, after, id, calendar, starts);
}

describe('describeDeletionImpact — 削除の影響を数える（設計書 §A.3）', () => {
  it('集約地物を消すと、下位領域が「最上位へ移るもの」として全部挙がる', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const agg = aggregate('agg', ['a', 'b']);
    const histories = ownSeriesOfSlices(calendar, { features: [agg, a.feature, b.feature], vertices: [...a.vertices, ...b.vertices] });

    const impact = impactOf(histories, fid('agg'), [timePointYear(0)]);

    expect([...impact.promotedChildIds].sort()).toEqual([fid('a'), fid('b')].sort());
    // 集約地物は自分の形を持たない（FR-35）ので、消える頂点は 0 個である。
    expect(impact.ownsShape).toBe(false);
    expect(impact.vertexCount).toBe(0);
    expect(impact.ownAnchorStarts).toEqual([timePointYear(0)]);
    expect(impact.verdict.kind).toBe(DELETE_VERDICT.Allowed);
  });

  it('末端を消すと、その地物が持っている頂点の数が出る', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const histories = ownSeriesOfSlices(calendar, { features: [a.feature], vertices: a.vertices });

    const impact = impactOf(histories, fid('a'), [timePointYear(0)]);

    expect(impact.ownsShape).toBe(true);
    expect(impact.vertexCount).toBe(4);
    expect(impact.promotedChildIds).toEqual([]);
  });

  it('全部の年を横断して数える（ある年にだけ子が居る場合も落とさない）', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const aggOnlyA = aggregate('agg', ['a']);
    const aggBoth = aggregate('agg', ['a', 'b']);
    const histories = ownSeriesOfSlices(
      calendar,
      { features: [aggOnlyA, a.feature], vertices: a.vertices },
      { features: [aggBoth, a.feature, b.feature], vertices: [...a.vertices, ...b.vertices] },
    );

    const impact = impactOf(histories, fid('agg'), [timePointYear(0), timePointYear(1200)]);

    expect([...impact.promotedChildIds].sort()).toEqual([fid('a'), fid('b')].sort());
    expect(impact.ownAnchorStarts).toEqual([timePointYear(0), timePointYear(1200)]);
  });

  it('居ない地物は「見つからない」判定になる（no-op ガードが判定として出る）', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const histories = ownSeriesOfSlices(calendar, { features: [a.feature], vertices: a.vertices });

    const impact = impactOf(histories, asFeatureId('nope'));

    expect(impact.verdict.kind).toBe(DELETE_VERDICT.Rejected);
    expect(impact.ownAnchorStarts).toEqual([]);
  });
});

describe('directChildCountAt — その年の直接の下位領域の数', () => {
  it('集約地物の直接の子だけを数える（孫は数えない）', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const agg = aggregate('agg', ['a', 'b']);

    expect(directChildCountAt([agg, a.feature, b.feature], fid('agg'))).toBe(2);
    expect(directChildCountAt([agg, a.feature, b.feature], fid('a'))).toBe(0);
  });
});
