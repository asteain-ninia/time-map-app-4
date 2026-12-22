import { expect, it } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { asAnchorId } from '../../domain/ids';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, squareLeaf } from '../../domain/persistence/fixtures';
import { checkConsistency, REPAIR_OPTION, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';
import { applyChosenRepairs, buildRepairRows, defaultRepairChoices, REPAIR_OUTCOME } from './repair-flow';

function history(id: string, x: number, ranges: readonly [number, number | null][]): FeatureHistory {
  const { feature, vertices } = squareLeaf(id, id, x, 0);
  return { featureId: feature.id, series: { entries: ranges.map(([start, end]) => createAnchorEntry(createAnchor(asAnchorId(`${id}-${String(start)}`), createAnchorSnapshot([feature], createVertexStore(vertices))), timePointYear(start), end === null ? null : timePointYear(end))) } };
}
function scene(): DomainProject {
  return { histories: [history('A', 0, [[900, null]]), history('B', 5, [[1000, 1200], [1500, 1600]]), history('C', 30, [[1100, null]])], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
}
it('同じ組の連続する期間を一行にし、再発は別の行にする', () => {
  const project = scene();
  const report = checkConsistency(project, CAL);
  const rows = buildRepairRows(report, { project, calendar: CAL });
  expect(rows.map(r => r.inconsistency.timeRange)).toEqual([{start: timePointYear(1000), end: timePointYear(1200)}, {start: timePointYear(1500), end: timePointYear(1600)}]);
  expect(rows.map(r => r.options[0]?.id)).toEqual([REPAIR_OPTION.KeepOverlap, REPAIR_OPTION.KeepOverlap]);
  const result = applyChosenRepairs(project, rows, defaultRepairChoices(rows), CAL);
  expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
  if (result.outcome === REPAIR_OUTCOME.Applied) expect(result.project).toBe(project);
});
it('前に残すと選んだ期間だけを残し、次の重なりを隠さない', () => {
  const project = scene();
  const rows = buildRepairRows(checkConsistency(project, CAL), { project, calendar: CAL });
  const first = rows.slice(0, 1);
  const result = applyChosenRepairs(project, first, defaultRepairChoices(first), CAL);
  expect(result.outcome).toBe(REPAIR_OUTCOME.Unresolved);
  if (result.outcome !== REPAIR_OUTCOME.Unresolved) return;
  expect(result.remaining.inconsistencies.map(i => i.atTime)).toEqual([timePointYear(1500), timePointYear(1500)]);
});

import { subtractRepairPeriods } from './repair-overlap-subtract';
import { asFeatureId } from '../../domain/ids';
import { featuresAt, verticesAt } from '../live-lookup';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { netLonLatArea } from '../../domain/promotion/subtract-across-seam';
function area(project: DomainProject, id: string, year: number) {
  const time = timePointYear(year);
  const leaf = featuresAt(project, time).find(f => f.id === id);
  return leaf?.kind === 'leaf' ? netLonLatArea(resolveLeafShape(leaf.shape, verticesAt(project, time))!) : null;
}
it('選んだ期間だけ差し引く。別の時期と他の地物は変えない', () => {
  const root = scene();
  const rows = buildRepairRows(checkConsistency(root, CAL), { project: root, calendar: CAL });
  const repaired = subtractRepairPeriods(root, [{ inconsistency: rows[0]!.inconsistency, choice: { adjust: asFeatureId('A') } }], CAL);
  expect(repaired).toBeDefined();
  if (repaired === undefined) return;
  expect([999, 1000, 1100, 1199, 1200, 1500].map(y => area(repaired, 'A', y))).toEqual([100, 50, 50, 50, 100, 100]);
  expect(area(root, 'A', 1100)).toBe(100);
  expect(repaired.histories[2]).toBe(root.histories[2]);
});
it('全部覆われて空になる選択は試し当て全体を断る', () => {
  const root = { ...scene(), histories: [history('A', 0, [[900, null]]), history('B', 0, [[1000, 1200]])] };
  const rows = buildRepairRows(checkConsistency(root, CAL), { project: root, calendar: CAL });
  expect(subtractRepairPeriods(root, [{ inconsistency: rows[0]!.inconsistency, choice: { adjust: asFeatureId('A') } }], CAL)).toBeUndefined();
  expect(area(root, 'A', 1100)).toBe(100);
});
it('同じ期間に甲→乙→丙→甲の優先があるなら選び直す', () => {
  const root = { ...scene(), histories: [history('A', 0, [[900, null]]), history('B', 1, [[1000, 1200]]), history('C', 2, [[1000, 1200]])] };
  const rows = buildRepairRows(checkConsistency(root, CAL), { project: root, calendar: CAL });
  const requested = rows.map(r => ({ inconsistency: r.inconsistency, choice: { adjust: asFeatureId(r.inconsistency.featureIds.includes(asFeatureId('A')) ? r.inconsistency.featureIds.includes(asFeatureId('B')) ? 'B' : 'A' : 'C') } }));
  expect(requested).toHaveLength(3);
  expect(subtractRepairPeriods(root, requested, CAL)).toBeUndefined();
  expect(area(root, 'A', 1100)).toBe(100);
});

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { RepairDialog } from './RepairDialog';
import { buildRepairNamer } from './repair-names';
import type { RepairChoices } from './repair-flow';
afterEach(cleanup);
it('読み込み修復から既存の競合解決を開き、残す地物を選び、選んだ期間だけ直す', () => {
  const root = scene();
  const report = checkConsistency(root, CAL);
  const context = { project: root, calendar: CAL };
  const onResolve = vi.fn<(choices: RepairChoices | null) => void>();
  render(<RepairDialog report={report} context={context} namer={buildRepairNamer(root)} onResolve={onResolve} />);
  expect(screen.getByTestId('repair-option-0-keep-overlap')).toBeChecked();
  // 文言の固定: 期間の終点を含まないことが画面に出ること自体を固定する
  expect(screen.getAllByText(/終点を含まない/)).toHaveLength(2);
  fireEvent.click(screen.getByTestId('repair-option-0-choose-subtraction'));
  fireEvent.click(screen.getByTestId('repair-apply'));
  expect(screen.getByTestId('conflict-dialog')).toBeInTheDocument();
  expect(screen.getByTestId('conflict-apply')).toBeDisabled();
  expect(onResolve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('policy-0-B'));
  fireEvent.click(screen.getByTestId('conflict-apply'));
  const choices = onResolve.mock.calls[0]?.[0];
  expect(choices).toBeDefined();
  if (choices == null) throw new Error('選択なし');
  const repaired = applyChosenRepairs(root, buildRepairRows(report, context), choices, CAL);
  expect(repaired.outcome).toBe(REPAIR_OUTCOME.Applied);
  if (repaired.outcome !== REPAIR_OUTCOME.Applied) return;
  expect([999, 1000, 1100, 1199, 1200, 1500].map(y => area(repaired.project, 'A', y))).toEqual([100, 50, 50, 50, 100, 100]);
});

import { createAggregateFeature, createLeafFeature } from '../../domain/feature';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { timePointYearMonthDay } from '../../domain/time/time-point';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize } from '../../domain/persistence/index';
import { projectsEqual } from '../../domain/persistence/serialize';

it('直轄領を削る側として初期選択するのは差し引きの板を開いてから', () => {
  const root = scene();
  const source = root.histories[1]!;
  const entries = source.series.entries.map(e => {
    const f = e.anchor.snapshot.features[0]!;
    if (f.kind !== 'leaf') throw new Error('面ではない');
    const leaf = createLeafFeature(f.id, f.attributes, f.color, f.shape, { parentId: asFeatureId('P'), directDomain: true });
    return { ...e, anchor: createAnchor(e.anchor.id, createAnchorSnapshot([leaf], e.anchor.snapshot.vertices)) };
  });
  const parent = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 0), createColorInfo(true, '#111111', '#222222', '#333333'), [source.featureId]);
  const parentHistory = { featureId: parent.id, series: { entries: [createAnchorEntry(createAnchor(asAnchorId('parent'), createAnchorSnapshot([parent], createVertexStore([]))), timePointYear(1000), null)] } };
  const project = { ...root, histories: [root.histories[0]!, { ...source, series: { entries } }, parentHistory] };
  const report = checkConsistency(project, CAL);
  const context = { project, calendar: CAL };
  const rows = buildRepairRows(report, context);
  const row = rows.find(r => r.slices !== undefined)!;
  const onResolve = vi.fn();
  render(<RepairDialog report={report} context={context} namer={buildRepairNamer(project)} onResolve={onResolve} />);
  expect(screen.getByTestId(`repair-option-${String(row.index)}-keep-overlap`)).toBeChecked();
  fireEvent.click(screen.getByTestId(`repair-option-${String(row.index)}-choose-subtraction`));
  fireEvent.click(screen.getByTestId('repair-apply'));
  expect(screen.getByTestId(`policy-${String(row.index)}-A`)).toBeChecked();
  fireEvent.click(screen.getByTestId('conflict-cancel'));
  expect(onResolve).not.toHaveBeenCalled();
  expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument();
});
it('同年の6月10日から20日直前だけを削り、保存後も期限を保つ', () => {
  const initial = scene();
  const b = initial.histories[1]!;
  const day = (d: number) => timePointYearMonthDay(1000, 6, d);
  const root = { ...initial, histories: [initial.histories[0]!, { ...b, series: { entries: [{ ...b.series.entries[0]!, start: day(10), end: day(20) }] } }] };
  const rows = buildRepairRows(checkConsistency(root, CAL), { project: root, calendar: CAL });
  const repaired = applyChosenRepairs(root, rows, new Map([[rows[0]!.index, { adjust: asFeatureId('A') }]]), CAL);
  expect(repaired.outcome).toBe(REPAIR_OUTCOME.Applied);
  if (repaired.outcome !== REPAIR_OUTCOME.Applied) return;
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(repaired.project))) as unknown);
  expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) return;
  const reopened = manifestToProject(parsed.manifest);
  expect(projectsEqual(repaired.project, reopened)).toBe(true);
  expect(checkConsistency(reopened, CAL).ok).toBe(true);
  const areas = [9, 10, 19, 20, 21].map(d => {
    const f = featuresAt(reopened, day(d)).find(f => f.id === 'A');
    return f?.kind === 'leaf' ? netLonLatArea(resolveLeafShape(f.shape, verticesAt(reopened, day(d)))!) : null;
  });
  expect(areas).toEqual([100, 50, 50, 100, 100]);
});
it('全部を削る優先を指定すると板に選び直す理由が出て読み込みは進まない', () => {
  const root = { ...scene(), histories: [history('A', 0, [[900, null]]), history('B', 0, [[1000, 1200]])] };
  const report = checkConsistency(root, CAL);
  const context = { project: root, calendar: CAL };
  const onResolve = vi.fn();
  render(<RepairDialog report={report} context={context} onResolve={onResolve} />);
  fireEvent.click(screen.getByTestId('repair-option-0-choose-subtraction'));
  fireEvent.click(screen.getByTestId('repair-apply'));
  fireEvent.click(screen.getByTestId('policy-0-B'));
  fireEvent.click(screen.getByTestId('conflict-apply'));
  expect(screen.getByTestId('conflict-rejection')).toBeInTheDocument();
  expect(onResolve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('conflict-retry'));
  expect(screen.getByTestId('conflict-apply')).toBeDisabled();
});
