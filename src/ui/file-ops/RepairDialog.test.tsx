// U39 component test (jsdom): the auto-repair DIALOG BODY (FR-106 / spec §C /
// 受け入れ基準 3). Verifies the inconsistency list actually renders, each row
// offers its U14 per-kind repair options, 「修復して読み込む」is gated until every
// row has a choice, and the dialog resolves the collected choices / null.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createPointFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asVertexId } from '../../domain/ids';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonth, timePointYearMonthDay } from '../../domain/time/time-point';
import {
  INCONSISTENCY,
  REPAIR_OPTION,
  checkConsistency,
  repairOptionsFor,
  type ConsistencyReport,
  type DomainProject,
  type FeatureHistory,
  type Inconsistency,
} from '../../domain/persistence/index';

import { RepairDialog } from './RepairDialog';
import { buildRepairNamer } from './repair-names';
import {
  buildRepairRows,
  describeInconsistency,
  describeInconsistencyDetail,
  INCONSISTENCY_LABELS,
  repairOptionText,
} from './repair-flow';
import { REPAIR_STRINGS } from './strings';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

/** A project whose single point references a vertex absent from its store. */
function projectWithMissingVertex(): DomainProject {
  const point = createPointFeature(
    asFeatureId('pt-1'),
    createBasicAttributes('首都', 0, 50),
    COLOR,
    asVertexId('pt-v'),
    { kindLabel: '都市' },
  );
  const otherVertex = createVertex(asVertexId('other-v'), createCoordinate(0, 0));
  const store = createVertexStore([otherVertex]);
  const anchor = createAnchor(asAnchorId('pt-1-anc'), createAnchorSnapshot([point], store));
  const history: FeatureHistory = {
    featureId: asFeatureId('pt-1'),
    series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], CAL),
  };
  return {
    histories: [history],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: {
      source: '@preset/equirectangular-world',
      meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
    },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

afterEach(() => cleanup());

function reportOf(): ConsistencyReport {
  const report = checkConsistency(projectWithMissingVertex(), CAL);
  expect(report.ok).toBe(false);
  return report;
}

describe('RepairDialog (FR-106 一覧表示 + 動的選択肢, 受け入れ基準 3)', () => {
  it('distinguishes dates within a year without filling unspecified months or days', () => {
    const { kind, featureIds, featureNames } = reportOf().inconsistencies[0]!;
    const issue = { kind, featureIds, featureNames };
    const report: ConsistencyReport = {
      ok: false,
      inconsistencies: [
        { ...issue, atTime: timePointYearMonth(0, 1) },
        { ...issue, atTime: timePointYearMonth(0, 12) },
        { ...issue, atTime: timePointYearMonthDay(0, 3, 4) },
        { ...issue, atTime: timePointYearMonthDay(0, 3, 5) },
        {
          ...issue,
          timeRange: { start: timePointYearMonth(-2, 4), end: timePointYearMonthDay(-2, 5, 6) },
        },
        { ...issue, timeRange: { start: timePointYearMonthDay(1, 7, 8), end: null } },
        { ...issue, atTime: timePointYear(9) },
      ],
    };
    render(<RepairDialog report={report} onResolve={() => {}} />);
    for (const label of ['0年1月', '0年12月', '0年3月4日', '0年3月5日', '9年']) {
      expect(screen.getByText(`${REPAIR_STRINGS.fieldTime}: ${label}`)).toBeInTheDocument();
    }
    for (const range of ['紀元前2年4月から紀元前2年5月6日まで（終点を含む）', '1年7月8日以降（終了年なし）']) {
      expect(screen.getByText(`${REPAIR_STRINGS.fieldRange}: ${range}`)).toBeInTheDocument();
    }
  });

  it('renders one row per inconsistency with the Japanese summary + feature name', () => {
    const report = reportOf();
    render(<RepairDialog report={report} onResolve={() => {}} />);
    expect(screen.getByTestId('repair-list')).toBeInTheDocument();
    for (let i = 0; i < report.inconsistencies.length; i += 1) {
      expect(screen.getByTestId(`repair-row-${String(i)}`)).toBeInTheDocument();
    }
    expect(screen.getByText(/存在しない頂点参照/)).toBeInTheDocument();
    expect(screen.getByText(/首都/)).toBeInTheDocument();
  });

  it('直し方が 1 つしか無い行はラジオを出さず「こう直します」と書くだけ（N-22 / 増分 8D）', () => {
    const report = reportOf();
    render(<RepairDialog report={report} onResolve={() => {}} />);
    // U14 がこの種類に返す方法は 1 つ（存在しない頂点参照 → 除外）。
    expect(repairOptionsFor(report.inconsistencies[0]!)).toHaveLength(1);
    expect(
      screen.queryByTestId(`repair-option-0-${REPAIR_OPTION.DropFeatureWithMissingVertex}`),
    ).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.getByTestId('repair-fix-0')).toHaveTextContent(
      `${REPAIR_STRINGS.fixLabel}${repairOptionsFor(report.inconsistencies[0]!)[0]!.label}`,
    );
  });

  it('最初の方法が選ばれた状態で始まり、読んで［修復して読み込む］を押すだけで済む（V14 の手順 (b)）', () => {
    const report = reportOf();
    const onResolve = vi.fn();
    render(<RepairDialog report={report} onResolve={onResolve} />);
    expect(screen.getByTestId('repair-apply')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('repair-apply'));
    expect(onResolve).toHaveBeenCalledTimes(1);
    const arg = onResolve.mock.calls[0]![0] as Map<number, string> | null;
    const rows = buildRepairRows(report);
    expect(arg).not.toBeNull();
    expect(arg!.size).toBe(rows.length);
    for (const row of rows) expect(arg!.get(row.index)).toBe(row.options[0]!.id);
  });

  it('冒頭の説明文を行ごとに繰り返さない（N-22）', () => {
    render(<RepairDialog report={reportOf()} onResolve={() => {}} />);
    expect(screen.getAllByText(REPAIR_STRINGS.intro)).toHaveLength(1);
  });

  it('読み込みを中止 resolves null (修復せず中止)', () => {
    const onResolve = vi.fn();
    render(<RepairDialog report={reportOf()} onResolve={onResolve} />);
    fireEvent.click(screen.getByTestId('repair-abort'));
    expect(onResolve).toHaveBeenCalledWith(null);
  });

  it('Esc resolves null (the safe default: do not load)', () => {
    const onResolve = vi.fn();
    render(<RepairDialog report={reportOf()} onResolve={onResolve} />);
    fireEvent.keyDown(screen.getByTestId('repair-modal-root'), { key: 'Escape' });
    expect(onResolve).toHaveBeenCalledWith(null);
  });

  it('focuses the dialog on mount (a11y: keyboard drives it from the start)', () => {
    render(<RepairDialog report={reportOf()} onResolve={() => {}} />);
    expect(document.activeElement).toBe(screen.getByTestId('repair-modal-root'));
  });

  it('Tab from the last focusable wraps to the first (focus trap, 背面へ抜けない)', () => {
    render(<RepairDialog report={reportOf()} onResolve={() => {}} />);
    const root = screen.getByTestId('repair-modal-root');
    const focusables = root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    last.focus();
    fireEvent.keyDown(root, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });

  it('Shift+Tab from the first focusable wraps to the last (focus trap)', () => {
    render(<RepairDialog report={reportOf()} onResolve={() => {}} />);
    const root = screen.getByTestId('repair-modal-root');
    const focusables = root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    first.focus();
    fireEvent.keyDown(root, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('shows the unresolved notice when a previous repair did not finish (受け入れ基準 3 末項)', () => {
    render(<RepairDialog report={reportOf()} onResolve={() => {}} unresolved />);
    expect(screen.getByTestId('repair-unresolved')).toHaveTextContent(REPAIR_STRINGS.unresolved);
  });
});

// --- 増分 8D: 修復ダイアログの整理（N-22）-------------------------------------------

/** 名前の無い地物の、最上位の印と上位領域の食い違い（方法が 2 つある種類）。 */
const TOP_LEVEL_MISMATCH: Inconsistency = {
  kind: INCONSISTENCY.TreeTopology,
  featureIds: [asFeatureId('f-5-4')],
  featureNames: [''],
  detail: 'top-level-mismatch',
};

describe('RepairDialog — 増分 8D（N-22）', () => {
  it('方法が 2 つ以上ある行はラジオで選べ、最初の方法が選ばれている。見出しは短い 1 文', () => {
    const report: ConsistencyReport = { ok: false, inconsistencies: [TOP_LEVEL_MISMATCH] };
    const onResolve = vi.fn();
    render(<RepairDialog report={report} onResolve={onResolve} />);
    const radios = screen.getAllByRole('radio');
    expect(radios.length).toBeGreaterThan(1);
    expect(radios[0]).toBeChecked();
    expect(screen.getByText(REPAIR_STRINGS.chooseLegend)).toBeInTheDocument();
    fireEvent.click(radios[1]!);
    fireEvent.click(screen.getByTestId('repair-apply'));
    const arg = onResolve.mock.calls[0]![0] as Map<number, string>;
    expect(arg.get(0)).toBe(repairOptionsFor(TOP_LEVEL_MISMATCH)[1]!.id);
  });

  it('内部の ID・項目名（parentId）・機械向けの符号を画面に出さない', () => {
    const report: ConsistencyReport = { ok: false, inconsistencies: [TOP_LEVEL_MISMATCH] };
    render(<RepairDialog report={report} onResolve={() => {}} />);
    const text = screen.getByTestId('repair-dialog').textContent ?? '';
    expect(text).not.toMatch(/parentId|f-5-4|top-level-mismatch/);
    expect(text).toContain('名前のない地物 1 件');
    expect(text).toContain(describeInconsistencyDetail(TOP_LEVEL_MISMATCH)!);
  });

  it('どの種類・どの方法の文にも英字の内部語が混ざらない（U14 の文を画面側で言い換えた分を含む）', () => {
    const samples: Inconsistency[] = [
      { kind: INCONSISTENCY.MissingVertexReference, featureIds: [], featureNames: [] },
      { ...TOP_LEVEL_MISMATCH },
      { ...TOP_LEVEL_MISMATCH, detail: 'cycle' },
      { kind: INCONSISTENCY.ShapePreservation, featureIds: [], featureNames: [], detail: 'leaf-with-children' },
      { kind: INCONSISTENCY.ShapePreservation, featureIds: [], featureNames: [], detail: 'leaf-empty-shape' },
      { kind: INCONSISTENCY.RingHierarchyInvalid, featureIds: [], featureNames: [] },
      { kind: INCONSISTENCY.TerminalExclusion, featureIds: [], featureNames: [] },
      { kind: INCONSISTENCY.AnchorSpatialOverlap, featureIds: [], featureNames: [] },
      { kind: INCONSISTENCY.TimeConflict, featureIds: [], featureNames: [] },
      { kind: INCONSISTENCY.OrphanHistory, featureIds: [], featureNames: [] },
      { kind: INCONSISTENCY.DuplicateOwnerHistory, featureIds: [], featureNames: [] },
      { kind: INCONSISTENCY.VertexCoordinateDivergence, featureIds: [], featureNames: [] },
    ];
    for (const inc of samples) {
      for (const option of repairOptionsFor(inc)) {
        expect(repairOptionText(option), option.id).not.toMatch(/[A-Za-z]/);
      }
      expect(describeInconsistency(inc)).not.toMatch(/[A-Za-z]/);
    }
  });

  it('細かい理由の符号は日本語にし、知らない符号は出さない', () => {
    const base = { kind: INCONSISTENCY.TimeConflict, featureIds: [], featureNames: [] } as const;
    expect(describeInconsistencyDetail({ ...base, detail: 'missing:v1,v2' })).toBe(
      '存在しない頂点を 2 個参照しています。',
    );
    expect(describeInconsistencyDetail({ ...base, detail: 'count:3' })).toBe(
      '同じ地物の歴史が 3 件あります。',
    );
    expect(describeInconsistencyDetail({ ...base, detail: 'point-line-parent' })).toBe(
      '点情報または線情報が上位領域に指定されています。上位領域にできるのは面情報のみです。',
    );
    expect(describeInconsistencyDetail({ ...base, detail: 'INV-1' })).toBeNull();
    expect(describeInconsistencyDetail(base)).toBeNull();
  });

  it('名前の欄に ID が入っている地物（時間の矛盾）も ID で呼ばない', () => {
    const inc: Inconsistency = {
      kind: INCONSISTENCY.TimeConflict,
      featureIds: [asFeatureId('f-9-1')],
      featureNames: ['f-9-1'],
    };
    expect(describeInconsistency(inc)).not.toContain('f-9-1');
    // 増分 8D の手直し: 報告データしか無いときは「名前が無い」とは表示しない（名前があっても欄に ID
    // が入ってくる種類なので、不明なだけ）。
    expect(describeInconsistency(inc)).toContain('名称不明の地物 1 件');
    expect(describeInconsistency(inc)).not.toContain('名前のない地物');
  });

  it('同じ名前の地物 2 件を「名前のない地物」と数えない（GPT 指摘 7）', () => {
    const inc: Inconsistency = {
      kind: INCONSISTENCY.AnchorSpatialOverlap,
      featureIds: [asFeatureId('f-1'), asFeatureId('f-2')],
      featureNames: ['州', '州'],
    };
    expect(describeInconsistency(inc)).toBe(
      `${INCONSISTENCY_LABELS[INCONSISTENCY.AnchorSpatialOverlap]}（対象: 州、州）`,
    );
  });
});

it.each([
  { unnamed: '', reverse: false }, { unnamed: '', reverse: true },
  { unnamed: 'pt-1', reverse: false }, { unnamed: 'pt-1', reverse: true },
])('修復の重複行では新しい空名に隠れず古い名前を出す ($unnamed, 逆順=$reverse)', ({ unnamed, reverse }) => {
  const source = projectWithMissingVertex();
  const pt = asFeatureId('pt-1');
  const at = (month: number, name: string): FeatureHistory => {
    const start = timePointYearMonthDay(1500, month, 7);
    const vertex = createVertex(asVertexId('p'), createCoordinate(0, 0));
    const point = createPointFeature(pt, createBasicAttributes(name, 1500, 1500), COLOR, vertex.id);
    const anchor = createAnchor(asAnchorId(`pt-${month}`), createAnchorSnapshot([point], createVertexStore([vertex])));
    return { featureId: pt, series: normalizeSeries([createAnchorEntry(anchor, start)], CAL) };
  };
  const histories = [at(12, unnamed), at(6, '六月の首都')];
  if (reverse) histories.reverse();
  const project = { ...source, histories };
  const report = checkConsistency(project, CAL);
  const duplicate = report.inconsistencies.findIndex((inc) => inc.kind === INCONSISTENCY.DuplicateOwnerHistory);
  expect(duplicate).toBeGreaterThanOrEqual(0);
  const namer = buildRepairNamer(project);
  render(<RepairDialog report={report} onResolve={() => {}} namer={namer} />);
  expect(screen.getByTestId(`repair-row-${String(duplicate)}`)).toHaveTextContent('六月の首都の歴史');
  expect(namer.featureInfo(pt)).toEqual({
    name: '六月の首都', kindLabel: '点', createdAt: timePointYearMonthDay(1500, 6, 7),
  });
});
