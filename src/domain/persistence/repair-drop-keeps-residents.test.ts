// 読み込みの修復で地物を「読み込みから除外」するとき、行に出した地物だけを消し、その下位領域を
// 道連れにしない検査（2026-11-08 の 3 回目のバグ狩り 1-1。実データでは行に出した 2 件のほかに、州と海 59 件が
// 黙って消えていた）。下位領域は最上位になり、孫は親を保つ（右の欄の「全部の年から消す」と同じ扱い）。
//
// 材料は、どの地物も自分の歴史の錨を持つ揃った形（B58。修復のダイアログでは置き場の行が先に揃える）。

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, aggregateRingWithCenter, eachInOwnSeries, fid, leafTile } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { checkConsistency, INCONSISTENCY } from './consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from './fixtures';
import { applyRepairChecked, REPAIR_OPTION } from './repair';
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

/** 地物 id の、自分の系列の錨での親（全部の錨）。 */
function ownParents(project: DomainProject, id: string): (string | undefined)[] {
  const h = project.histories.find((x) => x.featureId === fid(id));
  if (h === undefined) return [];
  return h.series.entries.map((e) => {
    const p = e.anchor.snapshot.features.find((f) => f.id === fid(id))?.parentId;
    return p === undefined ? undefined : String(p);
  });
}

/**
 * 上位領域 agg の下に下位領域 a・b、a の下に孫 a1 が居る（どれも自分の歴史の錨を持つ）。
 * agg の子の並びには x（最上位の地物）も載っていて、x は agg を指していない
 * （子の並びと親参照の食い違い → 行の対象は agg と x）。
 */
function aggregateWithChildren(): DomainProject {
  const a1 = leafTile('a1', 0, 0, 10, 10, 'a');
  const b = leafTile('b', 10, 0, 10, 10, 'agg', [a1]);
  const x = leafTile('x', 40, 0, 10, 10);
  return {
    histories: eachInOwnSeries([
      {
        featureId: fid('agg'),
        series: {
          entries: [
            {
              anchor: anchorOf(
                'agg-1000',
                [aggregate('agg', ['a', 'b', 'x']), aggregate('a', ['a1'], 'agg'), a1.feature, b.feature],
                [...a1.vertices, ...b.vertices],
              ),
              start: timePointYear(1000),
              end: null,
            },
          ],
        },
      },
      {
        featureId: fid('x'),
        series: { entries: [{ anchor: anchorOf('x-1000', [x.feature], x.vertices), start: timePointYear(1000), end: null }] },
      },
    ], CAL),
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

describe('除外の修復は、行に出した地物だけを消す（下位領域を道連れにしない。バグ狩り 1-1）', () => {
  it('階層が壊れている地物を除外: 下位領域と孫は残り、直接の子は最上位になる', () => {
    const project = aggregateWithChildren();
    const inc = checkConsistency(project, CAL).inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.TreeTopology && i.detail === 'child-parent-mismatch',
    );
    expect(inc).toBeDefined();
    expect(inc!.featureIds.map(String)).toEqual(['agg', 'x']);

    const applied = applyRepairChecked(project, inc!, REPAIR_OPTION.DropTopologyFeature, CAL);
    // 消えたのは行の対象（agg と x）だけ。
    expect(featureIdsOf(applied.project)).toEqual(['a', 'a1', 'b']);
    expect(applied.resolved).toBe(true);
    expect(applied.remaining.inconsistencies).toEqual([]);
    // 直接の子は最上位、孫は親（a）を保つ。
    expect(ownParents(applied.project, 'a')).toEqual([undefined]);
    expect(ownParents(applied.project, 'b')).toEqual([undefined]);
    expect(ownParents(applied.project, 'a1')).toEqual(['a']);
  });

  it('下位領域と一致しない集約地物を除外: 下位領域は全部残って最上位になる', () => {
    // 3×3 の真ん中を抜いた 8 枚（真ん中に隙間）。
    const ring = aggregateRingWithCenter();
    const features = ring.features
      .filter((f) => f.id !== ring.centerId)
      .map((f) =>
        f.id === ring.aggId
          ? aggregate('agg', ring.features.filter((g) => g.id !== ring.aggId && g.id !== ring.centerId).map((g) => String(g.id)))
          : f,
      );
    const project: DomainProject = {
      histories: eachInOwnSeries(
        [
          {
            featureId: ring.aggId,
            series: {
              entries: [{ anchor: anchorOf('agg-1000', features, ring.vertices), start: timePointYear(1000), end: null }],
            },
          },
        ],
        CAL,
      ),
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const inc = checkConsistency(project, CAL).inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.AggregateSumMismatch,
    );
    expect(inc).toBeDefined();
    const applied = applyRepairChecked(project, inc!, REPAIR_OPTION.DropAggregateFeature, CAL);
    const tiles = features.filter((f) => f.id !== ring.aggId).map((f) => String(f.id)).sort();
    expect(featureIdsOf(applied.project)).toEqual(tiles);
    for (const t of tiles) expect(ownParents(applied.project, t)).toEqual([undefined]);
    expect(applied.resolved).toBe(true);
  });
});
