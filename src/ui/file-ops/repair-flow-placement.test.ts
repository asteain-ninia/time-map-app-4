// 修復の流れで、置き場の行（B58。「下位領域ごとの歴史の錨へ移す」）で解けた行には、続けてその行の直し方を当てない
// （進め役の仮決定 21。`applyChosenRepairs`）。開くときに揃えない 2 つの形（同じ年に中身の違う記録が 2 か所にある・
// 持ち主の居ない歴史にも載っている）では、置き場の行と前からの「同じ地物が複数あります。」の行が並ぶ。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { withAttributes, type Feature } from '../../domain/feature';
import {
  INCONSISTENCY,
  REPAIR_OPTION,
  checkConsistency,
  detectRecordsOutsideOwnSeries,
  type ConsistencyReport,
  type DomainProject,
} from '../../domain/persistence/index';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { REPAIR_OUTCOME, applyChosenRepairs, buildRepairRows, defaultRepairChoices } from './repair-flow';

const CAL = getCalendar('gregorian');

function projectOf(histories: DomainProject['histories']): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/**
 * (a) 同じ年に中身の違う記録が 2 か所にある形: 州 c は国 P の下位領域で、自分の歴史の錨（100 年から）を持つ。P の 150 年の
 * 歴史の錨にも、名前の違う c が書かれている。
 */
function sameYearTwoPlaces(): DomainProject {
  const c = leafTile('c', 0, 0, 10, 10, 'P');
  const other: Feature = withAttributes(c.feature, createBasicAttributes('別の名前', 0, 1));
  return projectOf([
    {
      featureId: fid('P'),
      series: {
        entries: [
          { anchor: anchorOf('P-100', [aggregate('P', ['c'])], []), start: timePointYear(100), end: null },
          { anchor: anchorOf('P-150', [aggregate('P', ['c']), other], c.vertices), start: timePointYear(150), end: null },
        ],
      },
    },
    { featureId: fid('c'), series: { entries: [{ anchor: anchorOf('c-100', [c.feature], c.vertices), start: timePointYear(100), end: null }] } },
  ]);
}

/** (b) 自分の歴史の錨を持たない州 a が、国 P の歴史の錨と、持ち主 O の居ない歴史の錨の両方に書かれている。 */
function orphanCarrier(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 20, 0, 10, 10, 'P');
  return projectOf([
    {
      featureId: fid('P'),
      series: {
        entries: [
          {
            anchor: anchorOf('P-100', [b.feature, a.feature, aggregate('P', ['a', 'b'])], [...b.vertices, ...a.vertices]),
            start: timePointYear(100),
            end: null,
          },
        ],
      },
    },
    { featureId: fid('O'), series: { entries: [{ anchor: anchorOf('O-200', [a.feature], a.vertices), start: timePointYear(200), end: null }] } },
  ]);
}

function kindsOf(report: ConsistencyReport): string[] {
  return report.inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);
}

function parentAt(project: DomainProject, id: string, year: number): string | undefined {
  const f = effectiveStateAt(project, timePointYear(year), CAL).features.find((x) => x.id === fid(id));
  if (f === undefined) throw new Error(`${id} が ${String(year)} 年に居ない`);
  return f.parentId === undefined ? undefined : String(f.parentId);
}

/** 報告のうち、`keep` に当たる行だけで作った報告（板で一部の行だけを選んだときの形を、関数の口で作る）。 */
function only(report: ConsistencyReport, keep: (kind: string) => boolean): ConsistencyReport {
  const inconsistencies = report.inconsistencies.filter((i) => keep(i.kind));
  return { ok: inconsistencies.length === 0, inconsistencies };
}

/** 報告の行を作り、各行の既定（先頭の直し方）のまま当てる。 */
function applyDefaults(project: DomainProject, report: ConsistencyReport) {
  const rows = buildRepairRows(report, { project, calendar: CAL });
  return { rows, result: applyChosenRepairs(project, rows, defaultRepairChoices(rows), CAL) };
}

const DUPLICATE = 'tree-topology:duplicate-id';
const PLACEMENT = `${INCONSISTENCY.RecordOutsideOwnSeries}:record-outside-own-series`;

describe('置き場の行で解けた行には、続けてその行の直し方を当てない（B58。仮決定 21）', () => {
  it('前提: 置き場の行は、孤立した歴史の行より後、年ごとの「同じ地物が複数あります。」の行より前に並ぶ', () => {
    expect(kindsOf(checkConsistency(sameYearTwoPlaces(), CAL))).toEqual([PLACEMENT, DUPLICATE]);
    expect(kindsOf(checkConsistency(orphanCarrier(), CAL))).toEqual([
      `${INCONSISTENCY.OrphanHistory}:owner-feature-absent`,
      PLACEMENT,
      DUPLICATE,
    ]);
  });

  it('(a) 同じ年の 2 か所: 既定のまま当てると、州は国の下位領域のまま開け、修復の後の検査は何も言わない', () => {
    const project = sameYearTwoPlaces();
    const { rows, result } = applyDefaults(project, checkConsistency(project, CAL));
    // 重複の行の既定は「最上位に変更」だが、置き場の行で揃えると解けるので当てない。
    expect(rows[1]!.options[0]!.id).toBe(REPAIR_OPTION.DetachToTopLevel);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
    expect(detectRecordsOutsideOwnSeries(result.project.histories)).toEqual([]);
    expect(parentAt(result.project, 'c', 120)).toBe('P');
    expect(parentAt(result.project, 'c', 200)).toBe('P');
    // 同じ年の記録は下位領域の歴史の錨の側を残し、国の歴史の錨の中の 1 件を捨てる。
    expect(result.discardedRecords).toBe(1);
    expect(result.kept).toEqual([]);
  });

  it('(b) 持ち主の居ない歴史: 既定のまま当てると、州は国の下位領域のまま開け、修復の後の検査は何も言わない', () => {
    const project = orphanCarrier();
    const { rows, result } = applyDefaults(project, checkConsistency(project, CAL));
    expect(rows[0]!.options[0]!.id).toBe(REPAIR_OPTION.MaterializeOrphanHistory);
    expect(rows[2]!.options[0]!.id).toBe(REPAIR_OPTION.DetachToTopLevel);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
    expect(detectRecordsOutsideOwnSeries(result.project.histories)).toEqual([]);
    expect(parentAt(result.project, 'a', 150)).toBe('P');
    expect(parentAt(result.project, 'a', 250)).toBe('P');
    const a = result.project.histories.find((h) => h.featureId === fid('a'))!;
    expect(a.series.entries.map((e) => e.start.year)).toEqual([100, 200]);
  });

  it('重複の行だけを選んだときは、今までどおりその直し方を当てる（置き場の行が無いので確かめ直さない）', () => {
    // (a): 親を外しても重複が残るので、解消できない。
    const sameYear = sameYearTwoPlaces();
    const dupOnlyA = only(checkConsistency(sameYear, CAL), (k) => k === INCONSISTENCY.TreeTopology);
    const a = applyDefaults(sameYear, dupOnlyA).result;
    if (a.outcome !== REPAIR_OUTCOME.Unresolved) throw new Error(JSON.stringify(a.outcome));
    expect(parentAt(a.project, 'c', 120)).toBeUndefined();
    expect(kindsOf(a.remaining)).toContain(DUPLICATE);
    // (b): 州 a は全部の年で国から外れる。
    const orphan = orphanCarrier();
    const dupOnlyB = only(checkConsistency(orphan, CAL), (k) => k === INCONSISTENCY.TreeTopology);
    const b = applyDefaults(orphan, dupOnlyB).result;
    if (b.outcome !== REPAIR_OUTCOME.Unresolved) throw new Error(JSON.stringify(b.outcome));
    expect(parentAt(b.project, 'a', 150)).toBeUndefined();
    expect(parentAt(b.project, 'a', 250)).toBeUndefined();
  });

  it('置き場の行で揃えても残る行は、選んだ直し方を当てる', () => {
    // (a) に、置き場と関係の無い行（どの年にも居ない X を上位領域に指す面 d。直し方の既定は最上位にする）を足す。
    const d = leafTile('d', 40, 0, 10, 10, 'X');
    const project = projectOf([
      ...sameYearTwoPlaces().histories,
      { featureId: fid('d'), series: { entries: [{ anchor: anchorOf('d-100', [d.feature], d.vertices), start: timePointYear(100), end: null }] } },
    ]);
    const report = checkConsistency(project, CAL);
    // d の行は年ごと（100 年・150 年）に出る。
    expect(kindsOf(report)).toEqual([PLACEMENT, 'tree-topology:dangling-parent', DUPLICATE, 'tree-topology:dangling-parent']);
    const { result } = applyDefaults(project, report);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    // c の重複は解けたので当てず（c は P の下位領域のまま）、d の行には選んだ直し方が当たる。
    expect(parentAt(result.project, 'c', 120)).toBe('P');
    expect(parentAt(result.project, 'd', 120)).toBeUndefined();
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
  });
});
