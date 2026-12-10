// 読み込みの修復で地物を「読み込みから除外」するとき、除外する地物の錨に記録がある下位領域を
// 道連れにしない検査（2026-11-08 の 3 回目のバグ狩り 1-1）。
//
// 上位領域が自分の系列を持ち、下位領域が自分の系列を持たない形では、下位領域の記録は上位領域の
// 錨の中にしか無い。除外の修復が上位領域の歴史を丸ごと捨てていたので、実データでは行に出した
// 2 件（デーレ共和国・ペレッサ）のほかに、デーレ共和国の州と海 59 件が黙って消えていた。
// 直したあとは、除外するのは行に出した地物だけで、その錨に居た下位領域は自分の系列へ起こして
// 最上位にする（右の欄の「全部の年から消す」と同じ扱い。孫は親を保つ）。

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, aggregateRingWithCenter, fid, leafTile } from '../deletion/fixtures';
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
 * 上位領域 agg（自分の系列）の錨に、下位領域 a・b（自分の系列なし）と、a の下の孫 a1 が居る。
 * agg の子の並びには x（自分の系列を持つ最上位の地物）も載っていて、x は agg を指していない
 * （子の並びと親参照の食い違い → 行の対象は agg と x）。
 */
function aggregateWithResidents(): DomainProject {
  const a1 = leafTile('a1', 0, 0, 10, 10, 'a');
  const b = leafTile('b', 10, 0, 10, 10, 'agg', [a1]);
  const x = leafTile('x', 40, 0, 10, 10);
  return {
    histories: [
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
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

describe('除外の修復は、行に出した地物だけを消す（下位領域を道連れにしない。バグ狩り 1-1）', () => {
  it('階層が壊れている地物を除外: 上位領域の錨に居た下位領域と孫は残り、直接の子は最上位になる', () => {
    const project = aggregateWithResidents();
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
    // 下位領域は自分の系列を持ち、直接の子は最上位、孫は親（a）を保つ。
    expect(ownParents(applied.project, 'a')).toEqual([undefined]);
    expect(ownParents(applied.project, 'b')).toEqual([undefined]);
    expect(ownParents(applied.project, 'a1')).toEqual(['a']);
  });

  it('下位領域と一致しない集約地物を除外: 錨に居た下位領域は全部残って最上位になる', () => {
    // 3×3 の真ん中を抜いた 8 枚（真ん中に隙間）。下位領域は集約地物の錨の中にだけ居る。
    const ring = aggregateRingWithCenter();
    const features = ring.features
      .filter((f) => f.id !== ring.centerId)
      .map((f) =>
        f.id === ring.aggId
          ? aggregate('agg', ring.features.filter((g) => g.id !== ring.aggId && g.id !== ring.centerId).map((g) => String(g.id)))
          : f,
      );
    const project: DomainProject = {
      histories: [
        {
          featureId: ring.aggId,
          series: {
            entries: [{ anchor: anchorOf('agg-1000', features, ring.vertices), start: timePointYear(1000), end: null }],
          },
        },
      ],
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

describe('除外の修復は、自分の歴史の錨を持つ居候の記録も道連れにしない（B238 の形）', () => {
  it('上位領域の錨に、自分の歴史の錨を 1000 年まで持つ y の 1000 年からの記録が載っていても、除外の後も y は 1000 年から居る', () => {
    const base = aggregateWithResidents();
    const y = leafTile('y', 60, 0, 10, 10);
    const y1000 = { ...y.feature, attributes: { ...y.feature.attributes, name: 'y-1000' } };
    const [aggHistory, ...rest] = base.histories;
    const aggEntry = aggHistory!.series.entries[0]!;
    const project: DomainProject = {
      ...base,
      histories: [
        {
          featureId: aggHistory!.featureId,
          series: {
            entries: [
              {
                anchor: anchorOf(
                  'agg-1000',
                  [...aggEntry.anchor.snapshot.features, y1000],
                  [...aggEntry.anchor.snapshot.vertices.byId.values(), ...y.vertices],
                ),
                start: aggEntry.start,
                end: null,
              },
            ],
          },
        },
        ...rest,
        {
          featureId: fid('y'),
          series: { entries: [{ anchor: anchorOf('y-0', [y.feature], y.vertices), start: timePointYear(0), end: timePointYear(1000) }] },
        },
      ],
    };
    const inc = checkConsistency(project, CAL).inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.TreeTopology && i.detail === 'child-parent-mismatch',
    );
    expect(inc).toBeDefined();
    const applied = applyRepairChecked(project, inc!, REPAIR_OPTION.DropTopologyFeature, CAL);
    const yHistory = applied.project.histories.find((h) => h.featureId === fid('y'));
    expect(yHistory?.series.entries.map((e) => [e.start.year, e.anchor.snapshot.features.find((f) => f.id === fid('y'))?.attributes.name])).toEqual([
      [0, 'leaf-y'],
      [1000, 'y-1000'],
    ]);
    expect(applied.resolved).toBe(true);
  });
});
