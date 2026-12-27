// 読み込みの修復「上位領域への参照を解除して、すべての年でこの地物を最上位に変更します」は、対象の地物の上位領域を全部の年で
// 外し、ほかの地物の所属と歴史の錨には触らない。

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { checkConsistency, INCONSISTENCY, type Inconsistency } from './consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { applyRepair, REPAIR_OPTION } from './repair';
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

/** 上位領域 top の下に agg と c、agg の下に a・b（どれも自分の系列を持つ）。b は 1200 年の錨で最上位になる。 */
function nestedWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
  const bTop = leafTile('b', 10, 0, 10, 10, undefined, [a, b]);
  const c = leafTile('c', 20, 0, 10, 10, 'top', [b, bTop]);
  return {
    histories: [
      {
        featureId: fid('top'),
        series: { entries: [{ anchor: anchorOf('top-1000', [aggregate('top')], []), start: timePointYear(1000), end: null }] },
      },
      {
        featureId: fid('agg'),
        series: {
          entries: [
            { anchor: anchorOf('agg-1000', [aggregate('agg', 'top')], []), start: timePointYear(1000), end: null },
            { anchor: anchorOf('agg-1200', [aggregate('agg', 'top')], []), start: timePointYear(1200), end: null },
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
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('上位領域への参照を解除して最上位にする修復', () => {
  it('行の対象だけを全部の年で最上位にし、ほかの地物の記録は変えない', () => {
    const project = nestedWorld();
    expect(checkConsistency(project, CAL).inconsistencies).toEqual([]);
    const inc: Inconsistency = { kind: INCONSISTENCY.TreeTopology, featureIds: [fid('agg'), fid('b')], featureNames: [] };

    const after = applyRepair(project, inc, REPAIR_OPTION.DetachToTopLevel, CAL);
    expect(featureIdsOf(after)).toEqual(featureIdsOf(project));
    expect(parentsEverywhere(after, 'b')).toEqual([undefined, undefined]);
    expect(parentsEverywhere(after, 'agg')).toEqual([undefined, undefined]);
    for (const id of ['top', 'a', 'c']) {
      const own = (p: DomainProject) => p.histories.find((h) => h.featureId === fid(id));
      expect(own(after)).toBe(own(project));
    }
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });
});
