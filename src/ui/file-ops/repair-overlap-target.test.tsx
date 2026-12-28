import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { checkConsistency, INCONSISTENCY, REPAIR_OPTION, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { RepairDialog } from './RepairDialog';
import { buildRepairNamer } from './repair-names';
import { applyChosenRepairs, buildRepairRows, REPAIR_OUTCOME, type RepairChoices } from './repair-flow';
import { REPAIR_STRINGS } from './strings';

afterEach(cleanup);
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
function history(id: string, name: string, west: number, start: number): FeatureHistory {
  const featureId = asFeatureId(id);
  const vertices = [[west, 0], [west + 10, 0], [west + 10, 10], [west, 10]].map(([lon, lat], i) =>
    createVertex(asVertexId(`${id}-v${String(i)}`), createCoordinate(lon!, lat!)));
  const feature = createLeafFeature(featureId, createBasicAttributes(name, start, start), COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map(v => v.id))]));
  const entry = (year: number) => createAnchorEntry(createAnchor(asAnchorId(`${id}-a${String(year)}`),
    createAnchorSnapshot([feature], createVertexStore(vertices))), timePointYear(year), null);
  return { featureId, series: { entries: [entry(start), entry(1500)] } };
}

it.each([
  { names: ['甲国', '乙国'], expected: '甲国' },
  { names: ['州', '州'], expected: '州（900年に作成）' },
  { names: ['', '乙国'], expected: '名前のない面（900年に作成）' },
])('B91: 除外を選ぶ前に実際に除く地物と全期間を示す ($expected)', ({ names, expected }) => {
  const raw: DomainProject = {
    histories: [history('A', names[0]!, 0, 900), history('B', names[1]!, 5, 1000)],
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  const report = checkConsistency(raw, CAL);
  const context = { project: raw, calendar: CAL };
  const rows = buildRepairRows(report, context);
  const row = rows.find(r => r.inconsistency.kind === INCONSISTENCY.TerminalExclusion)!;
  expect(row.inconsistency.featureIds).toEqual(['A', 'B']);
  const selected = vi.fn<(choices: RepairChoices | null) => void>();
  render(<RepairDialog report={report} context={context} namer={buildRepairNamer(raw)} onResolve={selected} />);
  const drop = screen.getByTestId(`repair-option-${String(row.index)}-${REPAIR_OPTION.DropOverlappingFeature}`);
  expect(drop).not.toBeChecked();
  expect(drop).toHaveAccessibleName(`対象の1番目（${expected}）を、すべての年の記録ごと読み込みから除外します。`);
  fireEvent.click(drop);
  fireEvent.click(screen.getByRole('button', { name: REPAIR_STRINGS.apply }));
  const choices = selected.mock.calls[0]?.[0];
  expect(choices).toBeDefined();
  if (choices == null) throw new Error('選択なし');
  const result = applyChosenRepairs(raw, rows, choices, CAL);
  expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
  if (result.outcome !== REPAIR_OUTCOME.Applied) return;
  expect(result.project.histories).toEqual([raw.histories[1]]);
  expect(raw.histories).toHaveLength(2);
});
