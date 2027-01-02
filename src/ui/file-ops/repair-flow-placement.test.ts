// 修復の流れで、置き場の行（B58。「下位領域ごとの歴史の錨へ移す」）で解決した行には、続けてその行の修正方法を
// 適用しない（進め役の仮決定 21。`applyChosenRepairs`）。開くときに揃えない 2 つの形（同じ年に中身の違う記録が 2 か
// 所にある・持ち主が存在しない歴史にも載っている）では、置き場の行と既存の「同じ地物が複数あります。」の行が並ぶ。
// あわせて、揃っていないファイルを開く流れで、孤立した歴史の救済と「読み込みから除外」が記録を暗黙に破棄しないことを
// テストで保証する。

import { describe, expect, it, vi } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { featurePresence } from '../../domain/affiliation/series-intervals';
import { withAttributes, withParentId, type Feature } from '../../domain/feature';
import {
  INCONSISTENCY,
  REPAIR_OPTION,
  autoRepairOnLoad,
  applyRepairWithReport,
  checkConsistency,
  detectRecordsOutsideOwnSeries,
  type ConsistencyReport,
  type DomainProject,
} from '../../domain/persistence/index';
import { checkHierarchyOverTime, createSpatialOverlapProbe } from '../../domain/persistence/consistency';

vi.mock('../../domain/persistence/consistency', async (importActual) => {
  const actual = await importActual<typeof import('../../domain/persistence/consistency')>();
  return { ...actual, checkHierarchyOverTime: vi.fn(actual.checkHierarchyOverTime),
    createSpatialOverlapProbe: vi.fn(actual.createSpatialOverlapProbe) };
});
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';

import {
  REPAIR_OUTCOME,
  applyChosenRepairs,
  buildRepairRows,
  defaultRepairChoices,
  setRepairChoice,
  type RepairChoices,
  type RepairRow,
} from './repair-flow';
import { project as projectOf } from '../fixtures-project';

const CAL = getCalendar('gregorian');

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
          { anchor: anchorOf('P-100', [aggregate('P')], []), start: timePointYear(100), end: null, secondary: false },
          { anchor: anchorOf('P-150', [aggregate('P'), other], c.vertices), start: timePointYear(150), end: null, secondary: false },
        ],
      },
    },
    { featureId: fid('c'), series: { entries: [{ anchor: anchorOf('c-100', [c.feature], c.vertices), start: timePointYear(100), end: null, secondary: false }] } },
  ]);
}

/** (b) 自分の歴史の錨を持たない州 a が、国 P の歴史の錨と、持ち主 O が存在しない歴史の錨の両方に記載されている。 */
function orphanCarrier(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 20, 0, 10, 10, 'P');
  return projectOf([
    {
      featureId: fid('P'),
      series: {
        entries: [
          {
            anchor: anchorOf('P-100', [b.feature, a.feature, aggregate('P')], [...b.vertices, ...a.vertices]),
            start: timePointYear(100),
            end: null,
            secondary: false,
          },
        ],
      },
    },
    { featureId: fid('O'), series: { entries: [{ anchor: anchorOf('O-200', [a.feature], a.vertices), start: timePointYear(200), end: null, secondary: false }] } },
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

/** 報告のうち、`keep` に該当する行だけで作った報告（ダイアログで一部の行だけを選んだ状態を、関数で直接作る）。 */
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
    // 重複の行の既定値は「最上位に変更」だが、置き場の行で揃えると解消されるため適用しない。
    expect(rows[1]!.options[0]!.id).toBe(REPAIR_OPTION.DetachToTopLevel);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
    expect(detectRecordsOutsideOwnSeries(result.project.histories)).toEqual([]);
    expect(parentAt(result.project, 'c', 120)).toBe('P');
    expect(parentAt(result.project, 'c', 200)).toBe('P');
    // 同じ年の記録は下位領域の歴史の錨の側を残し、国の歴史の錨の中の 1 件を破棄する。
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
    // (a) に、置き場とは関係の無い行（どの年にも存在しない X を上位領域に指定する面 d。既定の修復方法は
    // 最上位にすること）を追加する。
    const d = leafTile('d', 40, 0, 10, 10, 'X');
    const project = projectOf([
      ...sameYearTwoPlaces().histories,
      { featureId: fid('d'), series: { entries: [{ anchor: anchorOf('d-100', [d.feature], d.vertices), start: timePointYear(100), end: null, secondary: false }] } },
    ]);
    const report = checkConsistency(project, CAL);
    // d の行は年ごと（100 年・150 年）に出る。
    expect(kindsOf(report)).toEqual([PLACEMENT, 'tree-topology:dangling-parent', DUPLICATE, 'tree-topology:dangling-parent']);
    const { result } = applyDefaults(project, report);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    // c の重複は解消されたため適用せず（c は P の下位領域のまま）、d の行には選んだ修復方法が
    // 適用される。
    expect(parentAt(result.project, 'c', 120)).toBe('P');
    expect(parentAt(result.project, 'd', 120)).toBeUndefined();
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
  });
});

/** その地物が居る区間（年の組。全部の系列から引く）。 */
function spans(project: DomainProject, id: string): (number | null)[][] {
  return featurePresence(project.histories, fid(id), CAL).map((i) => [i.start.year, i.end?.year ?? null]);
}

/** 開く処理の流れ（開くときの揃え → 検査 → 修復ダイアログの行 → 選んだ修復方法の適用）。 */
function openWith(raw: DomainProject, choose: (rows: readonly RepairRow[]) => RepairChoices) {
  const project = autoRepairOnLoad(raw, CAL).project;
  const report = checkConsistency(project, CAL);
  const rows = buildRepairRows(report, { project, calendar: CAL });
  return { project, rows, result: applyChosenRepairs(project, rows, choose(rows), CAL) };
}

describe('揃っていないファイルを開く流れで、記録を黙って捨てない（B58）', () => {
  it('孤立した歴史の救済は、載っている地物を自分の系列へ起こしてから記録をまとめるので、自分の系列の錨にほかの地物だけが載る年の記録も残す', () => {
    // 持ち主が存在しない歴史 P の 180 年からの錨に c と g がある。c 自身の系列は 100〜180 年に c があり、180
    // 年からの錨には c が無く g だけがある（g は自分の系列を持たない）。先に g を自分の系列として起こすので c の 180
    // 年の錨は空になり、P の中の c の 180 年からの記録が c 自身の系列に入る。
    const c = leafTile('c', 0, 0, 10, 10);
    const g = leafTile('g', 50, 0, 10, 10);
    const raw = projectOf([
      {
        featureId: fid('P'),
        series: { entries: [{ anchor: anchorOf('P-180', [c.feature, g.feature], [...c.vertices, ...g.vertices]), start: timePointYear(180), end: null, secondary: false }] },
      },
      {
        featureId: fid('c'),
        series: {
          entries: [
            { anchor: anchorOf('c-100', [c.feature], c.vertices), start: timePointYear(100), end: timePointYear(180), secondary: false },
            { anchor: anchorOf('c-180', [g.feature], g.vertices), start: timePointYear(180), end: null, secondary: false },
          ],
        },
      },
    ]);
    const { project, rows, result } = openWith(raw, defaultRepairChoices);
    expect(project).toBe(raw);
    expect(rows.map((r) => r.inconsistency.kind)).toEqual([
      INCONSISTENCY.OrphanHistory,
      INCONSISTENCY.RecordOutsideOwnSeries,
      INCONSISTENCY.TreeTopology,
    ]);
    expect(rows[0]!.options[0]!.id).toBe(REPAIR_OPTION.MaterializeOrphanHistory);
    if (result.outcome === REPAIR_OUTCOME.Incomplete) throw new Error('選んでいない行がある');
    expect(result.discardedRecords).toBe(0);
    expect(spans(result.project, 'c')).toEqual([[100, null]]);
    expect(spans(result.project, 'g')).toEqual([[180, null]]);
  });

  it('上位領域の錨に子と食い違う写しが載るファイルで、その上位領域の行に「読み込みから除外」を選んでも、子と写しの持ち主は残って最上位になる', () => {
    // P は居ない上位領域 ghost を指す集約地物（階層の行が出る）。P の錨に、自分の系列を持たない a と、自分の系列を
    // 持つ b の名前の違う写し。同じ年の食い違う記録なので開くときには揃えず、置き場の行がダイアログに出る。
    // ダイアログは置き場の行を先に当てるので、P の歴史を捨てるときには a と b は自分の系列に移っている。
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const b = leafTile('b', 10, 0, 10, 10, 'P', [a]);
    const bCopy = withAttributes(b.feature, createBasicAttributes('b の写し', 0, 1));
    const P = withParentId(aggregate('P'), fid('ghost'));
    const raw = projectOf([
      { featureId: fid('P'), series: { entries: [{ anchor: anchorOf('P-0', [P, a.feature, bCopy], [...a.vertices, ...b.vertices]), start: timePointYear(0), end: null, secondary: false }] } },
      { featureId: fid('b'), series: { entries: [{ anchor: anchorOf('b-0', [b.feature], b.vertices), start: timePointYear(0), end: null, secondary: false }] } },
    ]);
    const dropP = (rows: readonly RepairRow[]): RepairChoices => {
      let choices = defaultRepairChoices(rows);
      for (const row of rows) {
        if (row.inconsistency.featureIds[0] !== fid('P')) continue;
        if (!row.options.some((o) => o.id === REPAIR_OPTION.DropTopologyFeature)) continue;
        choices = setRepairChoice(choices, row.index, REPAIR_OPTION.DropTopologyFeature);
      }
      return choices;
    };
    const { project, rows, result } = openWith(raw, dropP);
    expect(project).toBe(raw);
    expect(rows[0]!.inconsistency.kind).toBe(INCONSISTENCY.RecordOutsideOwnSeries);
    expect(rows.filter((r) => dropP(rows).get(r.index) === REPAIR_OPTION.DropTopologyFeature)).toHaveLength(1);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    expect(spans(result.project, 'P')).toEqual([]);
    expect(spans(result.project, 'a')).toEqual([[0, null]]);
    expect(spans(result.project, 'b')).toEqual([[0, null]]);
    expect(parentAt(result.project, 'a', 50)).toBeUndefined();
    expect(parentAt(result.project, 'b', 50)).toBeUndefined();
    // 同じ年の食い違う記録は、b の自分の系列の側を残し、P の錨の中の写しを破棄する。
    expect(effectiveStateAt(result.project, timePointYear(50), CAL).features.find((f) => f.id === fid('b'))?.attributes.name).toBe(
      b.feature.attributes.name,
    );
    expect(result.discardedRecords).toBe(1);
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
  });
});


describe('孤立した歴史で解けた重複と、まだ残る別の重複を分ける（B58）', () => {
  it.each([REPAIR_OPTION.DetachToTopLevel, REPAIR_OPTION.DropTopologyFeature])(
    '孤立した歴史二本の後と、別の重複を直した後にだけ階層を再検査する: %s',
    (choice) => {
      const a = leafTile('a', 30, 0, 5, 5, 'Q');
      const b = leafTile('b', 40, 0, 5, 5, 'Q');
      const raw = projectOf([
        ...sameYearTwoPlaces().histories, // 州 c の重複は O / V の統合とは関係しない。
        { featureId: fid('Q'), series: { entries: [
          { anchor: anchorOf('Q-100', [aggregate('Q')], []), start: timePointYear(100), end: null, secondary: false },
        ] } },
        ...([['a', a], ['b', b], ['O', a], ['V', b]] as const).map(([id, tile]) => {
          return { featureId: fid(String(id)), series: { entries: [{
            anchor: anchorOf(`${String(id)}-100`, [tile.feature], tile.vertices), start: timePointYear(100), end: null, secondary: false,
          }] } };
        }),
      ]);
      // 州 c の置き場自体はまだ揃っていないときの対照ケース。重複の修正方法は、置き場の行が無くても
      // 適用する。
      const report = only(checkConsistency(raw, CAL), (kind) =>
        kind === INCONSISTENCY.OrphanHistory || kind === INCONSISTENCY.TreeTopology,
      );
      const rows = buildRepairRows(report, { project: raw, calendar: CAL });
      const cRows = rows.filter((r) => r.inconsistency.detail === 'duplicate-id' && r.inconsistency.featureIds.includes(fid('c')));
      expect(cRows).not.toHaveLength(0);
      const choices = cRows.reduce(
        (current, row) => setRepairChoice(current, row.index, choice), defaultRepairChoices(rows),
      );
      const verify = vi.mocked(checkHierarchyOverTime);
      verify.mockClear();
      try {
        const result = applyChosenRepairs(raw, rows, choices, CAL);
        expect(verify).toHaveBeenCalledTimes(2);
        const beforeChoice = verify.mock.calls[0]![0];
        const afterChoice = verify.mock.calls[1]![0];
        expect(beforeChoice.some((h) => h.featureId === fid('O') || h.featureId === fid('V'))).toBe(false);
        expect(parentAt(projectOf(beforeChoice), 'c', 120)).toBe('P');
        expect(afterChoice).not.toBe(beforeChoice);
        if (choice === REPAIR_OPTION.DetachToTopLevel) {
          expect(parentAt(projectOf(afterChoice), 'c', 120)).toBeUndefined();
        } else {
          expect(spans(projectOf(afterChoice), 'c')).toEqual([]);
        }
        if (result.outcome === REPAIR_OUTCOME.Incomplete) throw new Error('選んでいない行がある');
        expect(parentAt(result.project, 'a', 200)).toBe('Q');
        expect(parentAt(result.project, 'b', 200)).toBe('Q');
        if (choice === REPAIR_OPTION.DetachToTopLevel) {
          expect(parentAt(result.project, 'c', 120)).toBeUndefined();
          expect(result.outcome).toBe(REPAIR_OUTCOME.Unresolved);
          if (result.outcome === REPAIR_OUTCOME.Unresolved) {
            expect(result.remaining.inconsistencies.some((inc) =>
              inc.detail === 'duplicate-id' && inc.featureIds.includes(fid('c')),
            )).toBe(true);
          }
        } else {
          expect(spans(result.project, 'c')).toEqual([]);
        }
      } finally {
        verify.mockClear();
      }
    },
  );
});

it.each([false, true])('B58 review: 頂点の欠けた歴史の除外で解けた重複を飛ばす（置き場も修復: %s）', (placement) => {
  const a = leafTile('a', 0, 0, 5, 5, 'Q');
  const broken = leafTile('P', 20, 0, 5, 5);
  const carrier = leafTile('W', 40, 0, 5, 5);
  const entry = (id: string, start: number, features: readonly Feature[], vertices: typeof a.vertices, end?: number) => ({
    anchor: anchorOf(id, features, vertices), start: timePointYear(start), end: end === undefined ? null : timePointYear(end), secondary: false,
  });
  const copy = withAttributes(a.feature, createBasicAttributes('別の名前', 0, 1));
  const raw = projectOf([
    { featureId: fid('Q'), series: { entries: [entry('Q100', 100, [aggregate('Q')], [])] } },
    { featureId: fid('a'), series: { entries: [entry('a100', 100, [a.feature], a.vertices)] } },
    { featureId: fid('P'), series: { entries: [
      entry('P100', 100, [broken.feature], [], 110),
      ...(placement ? [] : [entry('P150', 150, [copy], a.vertices)]),
    ] } },
    ...(placement ? [
      { featureId: fid('P'), series: { entries: [entry('P150', 150, [copy], a.vertices)] } },
      { featureId: fid('W'), series: { entries: [
        entry('W90', 90, [carrier.feature, broken.feature], [...carrier.vertices, ...broken.vertices], 100),
      ] } },
    ] : []),
  ]);
  const report = checkConsistency(raw, CAL);
  const chosen = report.inconsistencies.filter((inc) =>
    inc.kind === INCONSISTENCY.MissingVertexReference ||
    (inc.kind === INCONSISTENCY.TreeTopology && inc.detail === 'duplicate-id' && inc.featureIds.includes(fid('a'))) ||
    (placement && inc.kind === INCONSISTENCY.RecordOutsideOwnSeries && inc.featureIds.includes(fid('W'))));
  const rows = buildRepairRows({ ok: false, inconsistencies: chosen }, { project: raw, calendar: CAL });
  expect(rows.some((r) => r.inconsistency.kind === INCONSISTENCY.RecordOutsideOwnSeries)).toBe(placement);
  expect(rows.some((r) => r.inconsistency.kind === INCONSISTENCY.MissingVertexReference)).toBe(true);
  // 写しが 2 本目の歴史にある形（placement）では、年ごとの検査は先の系列だけを確認するため重複の
  // 行は出ない（B361）。重複そのものの行で 2 本目が落ちる。
  expect(rows.some((r) => r.inconsistency.detail === 'duplicate-id')).toBe(!placement);
  if (placement) {
    const first = rows[0]!;
    const mid = applyRepairWithReport(raw, first.inconsistency, REPAIR_OPTION.MoveRecordsToOwnSeries, CAL).project;
    expect(mid).not.toBe(raw);
    expect(checkConsistency(mid, CAL).inconsistencies.some((i) => i.detail === 'duplicate-id' && i.featureIds.includes(fid('a')))).toBe(false);
  }
  const result = applyChosenRepairs(raw, rows, defaultRepairChoices(rows), CAL);
  if (result.outcome === REPAIR_OUTCOME.Incomplete) throw new Error('修復の選択なし');
  expect(parentAt(result.project, 'a', 175)).toBe('Q');
  expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
});

it.each([51, 101])('B58 review: 最上位の重複 %i 行の変更なしを繰り返し検査しない', (count) => {
  const c = leafTile('c', 0, 0, 10, 10);
  const p = leafTile('P', 20, 0, 10, 10);
  const entry = (id: string, year: number, features: readonly Feature[], vertices: typeof p.vertices) => ({
    anchor: anchorOf(id, features, vertices), start: timePointYear(year), end: null, secondary: false,
  });
  const raw = projectOf([
    { featureId: fid('P'), series: { entries: [entry('P100', 100, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
    { featureId: fid('c'), series: { entries: Array.from({ length: count }, (_, i) =>
      entry(`c-${String(i)}`, 100 + i, [c.feature], c.vertices)) } },
  ]);
  const report = only(checkConsistency(raw, CAL), (kind) => kind === INCONSISTENCY.TreeTopology);
  const rows = buildRepairRows(report, { project: raw, calendar: CAL });
  expect(rows).toHaveLength(count);
  expect(rows.every((r) => r.inconsistency.detail === 'duplicate-id')).toBe(true);
  const choices = rows.reduce((acc, row) =>
    setRepairChoice(acc, row.index, REPAIR_OPTION.DetachToTopLevel), defaultRepairChoices(rows));
  const verify = vi.mocked(checkHierarchyOverTime);
  verify.mockClear();
  try {
    const result = applyChosenRepairs(raw, rows, choices, CAL);
    expect(verify).not.toHaveBeenCalled();
    expect(result.outcome).toBe(REPAIR_OUTCOME.Unresolved);
    if (result.outcome !== REPAIR_OUTCOME.Unresolved) throw new Error('重複が残っている');
    expect(result.project).toBe(raw);
    expect(result.remaining.inconsistencies.filter((i) => i.detail === 'duplicate-id')).toHaveLength(count);
  } finally {
    verify.mockClear();
  }
});

it('B58: 同じ履歴の同じ日の重なり再検査を、二つの診断で使い回す', () => {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 5, 1, 10, 10);
  const r = leafTile('r', 40, 0, 8, 8);
  const raw = projectOf([
    {featureId: fid('a'), series:{entries:[{anchor:anchorOf('a100',[a.feature],a.vertices), start:timePointYear(100),end:null, secondary: false}]}},
    {featureId: fid('b'), series:{entries:[{anchor:anchorOf('b150',[b.feature],b.vertices.slice(1)), start:timePointYear(150),end:null, secondary: false}]}},
    {featureId: fid('r'), series:{entries:[{anchor:anchorOf('r100',[r.feature],[...r.vertices,b.vertices[0]!]), start:timePointYear(100),end:null, secondary: false}]}},
  ]);
  const rows = buildRepairRows(checkConsistency(raw, CAL)).map((row) =>
    row.inconsistency.kind === INCONSISTENCY.AnchorSpatialOverlap
      ? { ...row, inconsistency: { ...row.inconsistency, atTime: timePointYearMonthDay(150, 1, 1) } }
      : row);

  const overlaps = rows.filter((r) => r.options.some((o) => o.id === REPAIR_OPTION.DropOverlappingFeature));
  expect(overlaps).toHaveLength(2);
  const choices = overlaps.reduce((picked, row) =>
    setRepairChoice(picked, row.index, REPAIR_OPTION.DropOverlappingFeature), defaultRepairChoices(rows));
  const check = vi.mocked(createSpatialOverlapProbe);
  check.mockClear();
  try {
    const result = applyChosenRepairs(raw, rows, choices, CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    expect(check).toHaveBeenCalledOnce();
    expect(check.mock.calls[0]?.[2]).toEqual(timePointYear(150));
    if (result.outcome === REPAIR_OUTCOME.Applied) {
      expect(result.project.histories.map((h) => h.featureId)).toEqual([fid('a'), fid('r')]);
    }
  } finally {
    check.mockClear();
  }
});

it('B58: 後の除外で別の時点の重なりを繰り返し再検査しない', () => {
  const count = 12;
  const years = Array.from({length:count}, (_, i) => 100+i*10);
  const broken = leafTile('broken', 40, 0, 8, 8);
  const histories: DomainProject['histories'] = [
    {featureId: fid('broken'), series:{entries:[{anchor:anchorOf('broken0',[broken.feature],broken.vertices.slice(1)),start:timePointYear(0),end:null, secondary: false}]}},
    ...years.flatMap((year) => {
      const a = leafTile(`a-${year}`, 0, 0, 10, 10);
      const b = leafTile(`b-${year}`, 5, 1, 10, 10);
      return [a,b].map(({feature,vertices}) => ({
        featureId: feature.id,
        series:{entries:[{anchor:anchorOf(`at-${feature.id}`,[feature],vertices),start:timePointYear(year),end:timePointYear(year+1), secondary: false}]},
      }));
    }),
  ];
  const raw = projectOf(histories);
  const rows=buildRepairRows(checkConsistency(raw,CAL));
  const picks=rows.filter(({inconsistency})=>inconsistency.kind===INCONSISTENCY.TerminalExclusion);
  expect(picks).toHaveLength(count);
  const choices=picks.reduce((acc,row)=>setRepairChoice(acc,row.index,REPAIR_OPTION.DropOverlappingFeature),defaultRepairChoices(rows));
  const check = vi.mocked(createSpatialOverlapProbe);
  check.mockClear();
  try {
    const result = applyChosenRepairs(raw,rows,choices,CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error('修復が終わらなかった');
    const expected = {...raw,histories: histories.filter((h)=>String(h.featureId).startsWith('b-'))};
    expect(result.project).toEqual(expected);
    expect(check.mock.calls.map((call)=>call[2])).toEqual(years.map(timePointYear));
  } finally {
    check.mockClear();
  }
});

it('B58: 配置の全体検査にある時点の重なりは再計算しない', () => {
  const a = leafTile('a', 30, 0, 10, 10);
  const b = leafTile('b', 35, 1, 10, 10);
  const raw = projectOf([...sameYearTwoPlaces().histories, ...[a, b].map(({feature,vertices}) => ({
    featureId:feature.id, series:{entries:[{anchor:anchorOf(`live-${feature.id}`,[feature],vertices),start:timePointYear(100),end:null, secondary: false}]},
  }))]);
  const rows = buildRepairRows(checkConsistency(raw, CAL));
  const row = rows.find((r)=>r.inconsistency.kind===INCONSISTENCY.TerminalExclusion)!;
  const check = vi.mocked(createSpatialOverlapProbe);
  check.mockClear();
  try {
    const result = applyChosenRepairs(raw,rows,setRepairChoice(defaultRepairChoices(rows),row.index,REPAIR_OPTION.DropOverlappingFeature),CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error('修復が終わらなかった');
    expect(result.project.histories.map((h) => h.featureId)).toEqual([fid('P'),fid('c'),fid('b')]);
    expect(check).not.toHaveBeenCalled();
  } finally {
    check.mockClear();
  }
});

describe('置き場より前の修復で解けた年ごとの行には、続けてその行の直し方を当てない（B58）', () => {
  it('持ち主の居ない歴史に下位領域の同じ記録の写しがある形: 既定のまま当てると下位領域は上位領域の下のまま', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const raw = projectOf([
      { featureId: fid('P'), series: { entries: [{ anchor: anchorOf('P-100', [aggregate('P')], []), start: timePointYear(100), end: null, secondary: false }] } },
      { featureId: fid('a'), series: { entries: [{ anchor: anchorOf('a-100', [a.feature], a.vertices), start: timePointYear(100), end: null, secondary: false }] } },
      { featureId: fid('O'), series: { entries: [{ anchor: anchorOf('O-100', [a.feature], a.vertices), start: timePointYear(100), end: null, secondary: false }] } },
    ]);
    const { rows, result } = applyDefaults(raw, checkConsistency(raw, CAL));
    expect(rows.map((r) => `${r.inconsistency.kind}:${r.inconsistency.detail ?? ''}`)).toEqual([
      `${INCONSISTENCY.OrphanHistory}:owner-feature-absent`,
      DUPLICATE,
    ]);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    expect(parentAt(result.project, 'a', 150)).toBe('P');
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
  });

  it('上位領域の歴史が2本あり2本目に名前の違う下位領域が載る形: 既定のまま当てると下位領域は上位領域の下のまま', () => {
    const c = leafTile('c', 0, 0, 10, 10, 'P');
    const other: Feature = withAttributes(c.feature, createBasicAttributes('別の名前', 0, 1));
    const raw = projectOf([
      { featureId: fid('P'), series: { entries: [{ anchor: anchorOf('P-100', [aggregate('P')], []), start: timePointYear(100), end: null, secondary: false }] } },
      { featureId: fid('P'), series: { entries: [{ anchor: anchorOf('P2-100', [aggregate('P'), other], c.vertices), start: timePointYear(100), end: null, secondary: false }] } },
      { featureId: fid('c'), series: { entries: [{ anchor: anchorOf('c-100', [c.feature], c.vertices), start: timePointYear(100), end: null, secondary: false }] } },
    ]);
    const { result } = applyDefaults(raw, checkConsistency(raw, CAL));
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    expect(parentAt(result.project, 'c', 150)).toBe('P');
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
  });

  it('2本目の歴史の下位領域の写しが頂点を欠く形: 頂点欠けの行は出ず、本物は上位領域の下のまま', () => {
    const c = leafTile('c', 0, 0, 10, 10, 'P');
    const raw = projectOf([
      { featureId: fid('P'), series: { entries: [{ anchor: anchorOf('P-100', [aggregate('P')], []), start: timePointYear(100), end: null, secondary: false }] } },
      { featureId: fid('P'), series: { entries: [{ anchor: anchorOf('P2-100', [aggregate('P'), c.feature], []), start: timePointYear(100), end: null, secondary: false }] } },
      { featureId: fid('c'), series: { entries: [{ anchor: anchorOf('c-100', [c.feature], c.vertices), start: timePointYear(100), end: null, secondary: false }] } },
    ]);
    const { rows, result } = applyDefaults(raw, checkConsistency(raw, CAL));
    // 頂点欠けは2本目の中だけの誤りなので、年ごとの検査は行にしない（B361）。
    expect(rows.some((r) => r.inconsistency.kind === INCONSISTENCY.MissingVertexReference)).toBe(false);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    expect(parentAt(result.project, 'c', 150)).toBe('P');
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
  });

  it('持ち主の居ない歴史の下位領域の写しが頂点を欠く形: 写しごと消えた後の頂点欠けの行で本物を除外しない', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const raw = projectOf([
      { featureId: fid('P'), series: { entries: [{ anchor: anchorOf('P-100', [aggregate('P')], []), start: timePointYear(100), end: null, secondary: false }] } },
      { featureId: fid('a'), series: { entries: [{ anchor: anchorOf('a-100', [a.feature], a.vertices), start: timePointYear(100), end: null, secondary: false }] } },
      { featureId: fid('O'), series: { entries: [{ anchor: anchorOf('O-100', [a.feature], []), start: timePointYear(100), end: null, secondary: false }] } },
    ]);
    const { rows, result } = applyDefaults(raw, checkConsistency(raw, CAL));
    expect(rows.some((r) => r.inconsistency.kind === INCONSISTENCY.MissingVertexReference)).toBe(true);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(JSON.stringify(result.outcome));
    expect(parentAt(result.project, 'a', 150)).toBe('P');
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
  });
});
