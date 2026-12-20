// 読み込みの修復「親参照を解除して、この地物を最上位に変更します（全部の年で）」が、親の側の子の並びも
// 全部の年で揃える検査（2026-11-08 の 3 回目のバグ狩り 1-2）。
//
// 以前は対象の地物の親参照を外すだけで、親の子の並びには対象が残っていた。そのため行の食い違いが
// 直らず、もとは揃っていた年（実データでは 0 年と 3200 年）に「子の並びに載っているのに親を指して
// いない」食い違いが新しくでき、板は「解消できませんでした」と言って行を増やしていた。

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { checkConsistency, INCONSISTENCY } from './consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from './fixtures';
import { REPAIR_OPTION } from './repair';
import { repairAndRecheck } from './fixtures-repair';
import type { DomainProject } from './serialize';

const CAL = getCalendar('gregorian');

/** プロジェクトに出てくる地物の id（全部の歴史・全部の錨）。 */
function featureIdsOf(project: DomainProject): string[] {
  const out = new Set<string>();
  for (const h of project.histories) {
    for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) out.add(String(f.id));
  }
  return [...out].sort();
}

/** 地物 id が載っている全部の錨での親（自分の系列か、居候先の錨か）。 */
function parentsEverywhere(project: DomainProject, id: string): (string | undefined)[] {
  const out: (string | undefined)[] = [];
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      const f = e.anchor.snapshot.features.find((x) => x.id === fid(id));
      if (f !== undefined) out.push(f.parentId === undefined ? undefined : String(f.parentId));
    }
  }
  return out;
}

/**
 * 上位領域 top の下に agg と c、agg の下に a・b（どれも自分の系列を持つ）。1200 年の錨では b が agg を
 * 指していないのに、agg の子の並びには b が残っている（行の対象は agg と b）。
 */
function staleChildInLaterAnchor(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
  const bTop = leafTile('b', 10, 0, 10, 10, undefined, [a, b]);
  const c = leafTile('c', 20, 0, 10, 10, 'top', [b, bTop]);
  return {
    histories: [
      {
        featureId: fid('top'),
        series: { entries: [{ anchor: anchorOf('top-1000', [aggregate('top', ['agg', 'c'])], []), start: timePointYear(1000), end: null }] },
      },
      {
        featureId: fid('agg'),
        series: {
          entries: [
            { anchor: anchorOf('agg-1000', [aggregate('agg', ['a', 'b'], 'top')], []), start: timePointYear(1000), end: null },
            { anchor: anchorOf('agg-1200', [aggregate('agg', ['a', 'b'], 'top')], []), start: timePointYear(1200), end: null },
          ],
        },
      },
      {
        featureId: fid('a'),
        series: { entries: [{ anchor: anchorOf('a-1000', [a.feature], a.vertices), start: timePointYear(1000), end: null }] },
      },
      {
        featureId: fid('b'),
        series: {
          entries: [
            { anchor: anchorOf('b-1000', [b.feature], b.vertices), start: timePointYear(1000), end: null },
            { anchor: anchorOf('b-1200', [bTop.feature], bTop.vertices), start: timePointYear(1200), end: null },
          ],
        },
      },
      {
        featureId: fid('c'),
        series: { entries: [{ anchor: anchorOf('c-1000', [c.feature], c.vertices), start: timePointYear(1000), end: null }] },
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

/** 集約地物 id の子の並び（その地物が載っている錨ごと、始まりの年と並び）。 */
function childListsOf(project: DomainProject, id: string): [number, string[]][] {
  const out: [number, string[]][] = [];
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      const f = e.anchor.snapshot.features.find((x) => x.id === fid(id));
      if (f?.kind === 'aggregate' && e.start.granularity === 'year') out.push([e.start.year, f.childIds.map(String)]);
    }
  }
  return out.sort((p, q) => p[0] - q[0]);
}

describe('親参照を解除して最上位に（全部の年で）は、親の子の並びも全部の年で揃える（バグ狩り 1-2）', () => {
  it('食い違いを直し、もとは揃っていた年に新しい食い違いを作らない', () => {
    const project = staleChildInLaterAnchor();
    const inc = checkConsistency(project, CAL).inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.TreeTopology && i.detail === 'child-parent-mismatch',
    );
    expect(inc).toBeDefined();
    expect(inc!.featureIds.map(String)).toEqual(['agg', 'b']);

    const applied = repairAndRecheck(project, inc!, REPAIR_OPTION.DetachToTopLevel, CAL);
    expect(applied.remaining.inconsistencies).toEqual([]);
    expect(applied.resolved).toBe(true);
    // 地物は 1 件も消えない。
    expect(featureIdsOf(applied.project)).toEqual(featureIdsOf(project));
    // 外した地物は、どの年にも親を持たず、どの子の並びにも載らない。
    expect(childListsOf(applied.project, 'top').every(([, kids]) => kids.join() === 'c')).toBe(true);
    expect(childListsOf(applied.project, 'agg').every(([, kids]) => kids.join() === 'a')).toBe(true);
    expect(parentsEverywhere(applied.project, 'b').every((p) => p === undefined)).toBe(true);
    expect(parentsEverywhere(applied.project, 'agg').every((p) => p === undefined)).toBe(true);
  });
});
