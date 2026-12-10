// B58 の検出と修復（計画 `docs/ui-redesign/案/実装計画-2026-12-10-B58-B74.md` §3.2 の B58-1 の 6）。
//
// 固定すること:
//   - 決まり「錨には、その系列の持ち主の地物だけが載る」の違反を、系列ごとに 1 件ずつ拾う（実データの形
//     で 3 件）。揃えた後は 0 件。
//   - 直し方は「下位領域ごとの歴史の錨へ移す」1 つで既定。開く流れが確かめずに当てる選択肢に入っている。
//   - 修復を当てても、`checkConsistency` に新しい食い違いが出ない（`applyRepairChecked`）。
//   - 同じ年に食い違う記録を捨てた件数を、修復の報告に返す（`applyRepairWithReport`）。
// 検出はまだ `checkConsistency` に入れていない（B58-2 で入れる）ことも固定する。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../attributes';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { resolveAt } from '../anchor-series';
import { withAttributes, type Feature } from '../feature';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import type { Vertex } from '../vertex';

import { checkConsistency, detectRecordsOutsideOwnSeries, INCONSISTENCY, type Inconsistency } from './consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from './fixtures';
import { PERSISTENCE_MESSAGES } from './messages';
import {
  applyRepairChecked,
  applyRepairWithReport,
  AUTO_APPLY_REPAIR_OPTIONS,
  repairOptionsFor,
  REPAIR_OPTION,
} from './repair';
import type { DomainProject, FeatureHistory } from './serialize';

const CAL = getCalendar('gregorian');

function entry(id: string, year: number, features: readonly Feature[], vertices: readonly Vertex[]) {
  return { anchor: anchorOf(id, features, vertices), start: timePointYear(year), end: null };
}

/**
 * 実データの形: 集約地物 3 件（A・B・C）が、それぞれ自分の錨に下位領域 3 件を書いている。A は錨 2 本
 * （1200 年に下位領域の名前が 1 つ変わる）。ほかに最上位の末端地物 Z。
 */
function nestedProject(): DomainProject {
  const histories: FeatureHistory[] = [];
  ['A', 'B', 'C'].forEach((agg, k) => {
    const kids = [0, 1, 2].map((i) => leafTile(`${agg}${String(i)}`, i * 10, k * 100, 10, 10, agg));
    const parent = aggregate(agg, [0, 1, 2].map((i) => `${agg}${String(i)}`));
    const vertices = kids.flatMap((t) => t.vertices);
    const entries = [entry(`${agg}-1000`, 1000, [...kids.map((t) => t.feature), parent], vertices)];
    if (agg === 'A') {
      const renamed = withAttributes(kids[0]!.feature, createBasicAttributes('A0-1200', 0, 1));
      entries.push(entry('A-1200', 1200, [renamed, kids[1]!.feature, kids[2]!.feature, parent], vertices));
    }
    histories.push({ featureId: fid(agg), series: { entries } });
  });
  const z = leafTile('Z', 0, 500, 10, 10);
  histories.push({ featureId: fid('Z'), series: { entries: [entry('Z-1000', 1000, [z.feature], z.vertices)] } });
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
}

describe('記録の置き場の検出（B58）', () => {
  it('揃える前は系列ごとに 1 件（3 件）。featureIds は［持ち主, 載っている地物…］', () => {
    const found = detectRecordsOutsideOwnSeries(nestedProject().histories);
    expect(found.map((i) => i.kind)).toEqual(Array(3).fill(INCONSISTENCY.RecordOutsideOwnSeries));
    expect(found.map((i) => i.featureIds)).toEqual([
      ['A', 'A0', 'A1', 'A2'].map(fid),
      ['B', 'B0', 'B1', 'B2'].map(fid),
      ['C', 'C0', 'C1', 'C2'].map(fid),
    ]);
    expect(found[0]!.featureNames).toEqual(['agg-A', 'A0-1200', 'leaf-A1', 'leaf-A2']);
  });

  it('まだ checkConsistency には入っていない（B58-2 で入れる）', () => {
    const report = checkConsistency(nestedProject(), CAL);
    expect(report.inconsistencies).toEqual([]);
  });
});

describe('記録の置き場の修復（B58）', () => {
  it('直し方は「下位領域ごとの歴史の錨へ移す」1 つで既定。開くときに確かめずに当てる選択肢に入る', () => {
    const inc = detectRecordsOutsideOwnSeries(nestedProject().histories)[0]!;
    const options = repairOptionsFor(inc);
    expect(options.map((o) => o.id)).toEqual([REPAIR_OPTION.MoveRecordsToOwnSeries]);
    expect(options[0]!.label).toBe(PERSISTENCE_MESSAGES.repairMoveRecordsToOwnSeries);
    expect(AUTO_APPLY_REPAIR_OPTIONS.has(REPAIR_OPTION.MoveRecordsToOwnSeries)).toBe(true);
  });

  it('どの行に当てても全部の系列を揃え、検出は 3 件 → 0 件。新しい食い違いを作らない', () => {
    const project = nestedProject();
    const rows: readonly Inconsistency[] = detectRecordsOutsideOwnSeries(project.histories);
    expect(rows).toHaveLength(3);
    const applied = applyRepairChecked(project, rows[1]!, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
    expect(applied.resolved).toBe(true);
    expect(applied.remaining.inconsistencies).toEqual([]);
    expect(detectRecordsOutsideOwnSeries(applied.project.histories)).toEqual([]);
    // 下位領域 9 件が自分の系列を持ち、並びは写し元の直後。
    expect(applied.project.histories.map((h) => String(h.featureId))).toEqual([
      'A', 'A0', 'A1', 'A2', 'B', 'B0', 'B1', 'B2', 'C', 'C0', 'C1', 'C2', 'Z',
    ]);
    // 残りの行に当てても何も変わらない（板が行ごとに当てても、結果は全体を 1 度揃えたものと同じ）。
    for (const inc of [rows[0]!, rows[2]!]) {
      const again = applyRepairChecked(applied.project, inc, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
      expect(again.project).toBe(applied.project);
      expect(again.resolved).toBe(true);
    }
  });

  it('同じ年に食い違う記録を捨てた件数を、修復の報告に返す', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const other = withAttributes(c.feature, createBasicAttributes('別の名前', 0, 1));
    const project: DomainProject = {
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              entry('P-100', 100, [p.feature], p.vertices),
              entry('P-150', 150, [p.feature, other], [...p.vertices, ...c.vertices]),
            ],
          },
        },
        { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices)] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const inc = detectRecordsOutsideOwnSeries(project.histories)[0]!;
    const done = applyRepairWithReport(project, inc, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
    expect(done.discardedRecords).toBe(1);
    expect(detectRecordsOutsideOwnSeries(done.project.histories)).toEqual([]);
  });

  it('ほかの種類の行に当てても何もしない（選択肢と種類が合わない組は拒む）', () => {
    const project = nestedProject();
    const wrong: Inconsistency = { kind: INCONSISTENCY.TimeConflict, featureIds: [fid('A')], featureNames: [] };
    const applied = applyRepairChecked(project, wrong, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
    expect(applied.project).toBe(project);
  });
});

/** その年に `id` が載っている錨の、その地物（全部の系列から引く）。 */
function recordAt(project: DomainProject, id: string, year: number): Feature | undefined {
  for (const h of project.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(id));
    if (f !== undefined) return f;
  }
  return undefined;
}

/**
 * c の自分の系列: 100〜150 年と、300 年からの c の載っていない錨（自分の系列を持たない g が載っている）。
 * `holder` の系列の錨が 150 年から c を載せている（終わり無し）。`orphan` なら holder は持ち主の居ない系列。
 */
function shadowedProject(orphan: boolean): DomainProject {
  const p = leafTile('P', 100, 0, 10, 10);
  const c = leafTile('c', 0, 0, 10, 10);
  const g = leafTile('g', 50, 0, 10, 10);
  const holder = orphan ? 'O' : 'P';
  const first = orphan ? [] : [p.feature];
  return {
    histories: [
      {
        featureId: fid(holder),
        series: {
          entries: [
            entry(`${holder}-100`, 100, first, orphan ? [] : p.vertices),
            entry(`${holder}-150`, 150, [...first, c.feature], [...(orphan ? [] : p.vertices), ...c.vertices]),
          ],
        },
      },
      {
        featureId: fid('c'),
        series: {
          entries: [
            { ...entry('c-100', 100, [c.feature], c.vertices), end: timePointYear(150) },
            entry('c-300', 300, [g.feature], g.vertices),
          ],
        },
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

describe('自分の系列の錨に、ほかの地物が載っている形（記録を黙って消さない）', () => {
  it('修復「下位領域ごとの歴史の錨へ移す」: g を起こしてから c の記録を足すので、どちらも 350 年に居る', () => {
    const project = shadowedProject(false);
    const inc = detectRecordsOutsideOwnSeries(project.histories).find((i) => i.featureIds[0] === fid('P'))!;
    const done = applyRepairWithReport(project, inc, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL);
    expect(done.discardedRecords).toBe(0);
    expect(recordAt(done.project, 'g', 350)).toBeDefined();
    expect(recordAt(done.project, 'c', 175)).toBeDefined();
    expect(recordAt(done.project, 'c', 350)).toBeDefined();
    expect(detectRecordsOutsideOwnSeries(done.project.histories)).toEqual([]);
  });

  it('孤立した系列の修復: g の載った錨は置き換えず、その年の c の記録は捨てた件数に数える', () => {
    const project = shadowedProject(true);
    const inc = checkConsistency(project, CAL).inconsistencies.find((i) => i.kind === INCONSISTENCY.OrphanHistory)!;
    expect(inc).toBeDefined();
    const done = applyRepairWithReport(project, inc, REPAIR_OPTION.MaterializeOrphanHistory, CAL);
    // g は消えない（以前と同じ）。c は 150〜300 年を自分の系列へ足し、300 年からの分は捨てたと数える。
    expect(recordAt(done.project, 'g', 350)).toBeDefined();
    expect(recordAt(done.project, 'c', 175)).toBeDefined();
    expect(recordAt(done.project, 'c', 350)).toBeUndefined();
    expect(done.discardedRecords).toBe(1);
  });
});
