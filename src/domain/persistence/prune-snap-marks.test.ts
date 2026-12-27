// B500: 保存するときに、地物が全部無くなった頂点の分だけ、吸着の書き置きを落とす。

import { describe, expect, it } from 'vitest';

import { asVertexId } from '../ids';
import type { SnapMark } from '../snap-mark';
import { timePointYear } from '../time/time-point';
import { richValidProject } from './fixtures';
import { pruneOrphanSnapMarks } from './prune-snap-marks';
import type { DomainProject } from './serialize';

const mark = (year: number, from: string, to: string): SnapMark => ({
  at: timePointYear(year), from: asVertexId(from), to: asVertexId(to), trackedBefore: null,
});
const base = richValidProject();
/** 記録に居る頂点の番号の 1 つ。 */
const present = String(
  base.histories.flatMap((h) => h.series.entries.flatMap((e) => [...e.anchor.snapshot.vertices.byId.keys()]))[0]!,
);
const withMarks = (snapMarks: readonly SnapMark[]): DomainProject => ({ ...base, snapMarks });

describe('pruneOrphanSnapMarks（B500）', () => {
  it('どの記録からも引かれない頂点どうしの書き置きは、つながった列ごと落とす', () => {
    const kept = mark(1000, present, 'moved');
    const pruned = pruneOrphanSnapMarks(withMarks([mark(900, 'g1', 'g2'), kept, mark(1100, 'g2', 'g3')]));
    expect(pruned.snapMarks).toEqual([kept]);
    expect(pruned.histories).toBe(base.histories);
  });

  it('途中の番号がどの記録にも無くても、たどった先か元に引かれる頂点があれば、その列は全部残す', () => {
    const forward = withMarks([mark(900, 'gone', 'middle'), mark(1000, 'middle', present)]);
    expect(pruneOrphanSnapMarks(forward)).toBe(forward);
    const backward = withMarks([mark(900, present, 'middle'), mark(1000, 'middle', 'gone')]);
    expect(pruneOrphanSnapMarks(backward)).toBe(backward);
  });

  it('同じ頂点へ吸着した別の頂点が記録に居れば、残す', () => {
    const shared = withMarks([mark(900, 'gone', 'target'), mark(950, present, 'target')]);
    expect(pruneOrphanSnapMarks(shared)).toBe(shared);
  });

  it('選択の対応の記録がまだ指す頂点の書き置きは残す（番号を別の頂点に付けないため）', () => {
    const root: DomainProject = {
      ...withMarks([mark(900, 'g1', 'g2')]),
      selectionRenames: [{
        ownerFeatureId: base.histories[0]!.featureId, at: timePointYear(900), from: asVertexId('g1'), to: asVertexId('g9'),
      }],
    };
    expect(pruneOrphanSnapMarks(root)).toBe(root);
  });

  it('書き置きが無い記録は、そのまま返す', () => {
    expect(pruneOrphanSnapMarks(base)).toBe(base);
  });
});
