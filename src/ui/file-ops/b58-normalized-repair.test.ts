import { it, expect } from 'vitest';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import {
  checkConsistency, REPAIR_OPTION, parseManifest, manifestToProject, PARSE_OUTCOME, serialize,
} from '../../domain/persistence';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, CAL } from '../../domain/persistence/fixtures';
import { timePointYear } from '../../domain/time/time-point';
import {
  addedInconsistencies, loadReadyReport, onlyNewKeepRows,
} from '../../domain/__bughunt__/save-load-roundtrip-and-conflict-resolution.arbitraries';
import { buildRepairRows, applyChosenRepairs, defaultRepairChoices, REPAIR_OUTCOME } from './repair-flow';

it('B58: 欠けた子を除外し、空の集約を明示的にそのまま残す', () => {
  const a = leafTile('A', 0, 0, 10, 10, 'P');
  const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
  const history = (
    id: string,
    feature: Parameters<typeof anchorOf>[1][number],
    vertices: Parameters<typeof anchorOf>[2],
  ) => ({
    featureId: fid(id),
    series: {
      entries: [{ anchor: anchorOf(id + '-1000', [feature], vertices), start: timePointYear(1000), end: null }],
    },
  });
  const broken = {
    histories: [
      history('P', aggregate('P'), []),
      history('A', a.feature, a.vertices.slice(1)),
      history('B', b.feature, b.vertices.slice(1)),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(broken))));
  expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw Error('parse');
  const opened = manifestToProject(parsed.manifest);
  const report = checkConsistency(opened, CAL);
  expect(loadReadyReport(report)).toBe(false);
  const rows = buildRepairRows(report, { project: opened, calendar: CAL });
  const choices = new Map(rows.map((_row, index) => [index, REPAIR_OPTION.DropFeatureWithMissingVertex]));
  expect(rows.map((r) => r.options.map((o) => o.id))).toEqual([
    [REPAIR_OPTION.DropFeatureWithMissingVertex],
    [REPAIR_OPTION.DropFeatureWithMissingVertex],
  ]);
  const first = applyChosenRepairs(opened, rows, choices, CAL);
  expect(first.outcome).toBe(REPAIR_OUTCOME.Unresolved);
  if (first.outcome !== REPAIR_OUTCOME.Unresolved) throw Error(first.outcome);
  expect(loadReadyReport(first.remaining)).toBe(true);
  const original = report.inconsistencies;
  const kept = first.remaining.inconsistencies;
  expect(loadReadyReport({ inconsistencies: [...kept, ...original] })).toBe(false);
  expect(addedInconsistencies(original, [...original, original[0]!])).toEqual([original[0]]);
  expect(addedInconsistencies(original, [...original].reverse())).toEqual([]);
  expect(addedInconsistencies(kept, [...kept, ...kept])).toEqual(kept);
  expect(onlyNewKeepRows(original, kept)).toBe(true);
  expect(onlyNewKeepRows(original, [...kept, ...kept])).toBe(false);
  expect(onlyNewKeepRows(kept, [...kept, ...kept])).toBe(false);
  expect(onlyNewKeepRows(original, [...kept, { ...original[0]!, atTime: timePointYear(1100) }])).toBe(false);
  const retry = buildRepairRows(first.remaining, { project: first.project, calendar: CAL });
  expect(retry.map((r) => r.options.map((o) => o.id))).toEqual([[REPAIR_OPTION.KeepEmptyAggregate]]);
  const second = applyChosenRepairs(first.project, retry, defaultRepairChoices(retry), CAL);
  expect(second.outcome).toBe(REPAIR_OUTCOME.Applied);
  if (second.outcome !== REPAIR_OUTCOME.Applied) throw Error(second.outcome);
  expect(second.project.histories.map((h) => h.featureId)).toEqual([fid('P')]);
  expect(second.kept).toHaveLength(1);
});
