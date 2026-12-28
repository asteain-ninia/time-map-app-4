import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { resolveAt } from '../../domain/anchor-series';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { checkConsistency, INCONSISTENCY, REPAIR_OPTION, serialize, type DomainProject } from '../../domain/persistence/index';
import { timePointYear } from '../../domain/time/time-point';

import { RepairDialog } from './RepairDialog';
import { applyChosenRepairs, buildRepairRows, REPAIR_OUTCOME, type RepairChoices } from './repair-flow';

afterEach(cleanup);

const at = (project: DomainProject, id: string, year: number) => {
  const owner = project.histories.find((h) => h.featureId === fid(id));
  if (owner === undefined) return undefined;
  const record = resolveAt(owner.series, timePointYear(year), CAL);
  return record.kind === 'present'
    ? record.entry.anchor.snapshot.features.find((f) => f.id === fid(id)) : undefined;
};

it.each([REPAIR_OPTION.DropTopologyFeature, REPAIR_OPTION.DetachToTopLevel])(
  '1500年の階層の不整合を直す選択肢は、正常な過去にも及ぶことを示す: %s',
  (option) => {
    const childBefore = leafTile('child', 0, 0, 5, 5, 'parent');
    const childAfter = leafTile('child', 0, 0, 5, 5, 'missing');
    const sibling = leafTile('sibling', 15, 0, 5, 5, 'parent');
    const project: DomainProject = {
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      histories: [
        history('child', [
          { year: 1000, end: 1500, features: [childBefore.feature], vertices: childBefore.vertices },
          { year: 1500, features: [childAfter.feature], vertices: childAfter.vertices },
        ]),
        history('sibling', [{ year: 1000, features: [sibling.feature], vertices: sibling.vertices }]),
        history('parent', [
          { year: 1000, end: 1500, features: [aggregate('parent')], vertices: [] },
          { year: 1500, features: [aggregate('parent')], vertices: [] },
        ]),
      ],
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const before = serialize(project);
    const report = checkConsistency(project, CAL);
    expect(report.inconsistencies).toHaveLength(1);
    expect(report.inconsistencies[0]).toMatchObject({
      kind: INCONSISTENCY.TreeTopology, atTime: timePointYear(1500), featureIds: [fid('child')],
    });
    expect(at(project, 'child', 1000)?.parentId).toBe(fid('parent'));
    expect(at(project, 'child', 1500)?.parentId).toBe(fid('missing'));

    let choices: RepairChoices | null = null;
    render(<RepairDialog report={report} onResolve={(next) => { choices = next; }} />);
    expect(screen.getByTestId('repair-row-0')).toHaveTextContent('1500年');
    const radio = screen.getByTestId(`repair-option-0-${option}`);
    expect(radio).toHaveAccessibleName(/すべての年/);
    fireEvent.click(radio);
    fireEvent.click(screen.getByTestId('repair-apply'));
    expect(choices).toEqual(new Map([[0, option]]));

    const repaired = applyChosenRepairs(project, buildRepairRows(report), choices!, CAL);
    expect(repaired.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (repaired.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(checkConsistency(repaired.project, CAL).inconsistencies).toEqual([]);
    expect(serialize(project)).toEqual(before);
    expect(at(repaired.project, 'sibling', 1000)).toEqual(at(project, 'sibling', 1000));
    if (option === REPAIR_OPTION.DropTopologyFeature) {
      expect(repaired.project.histories.map((h) => h.featureId)).not.toContain(fid('child'));
    } else {
      for (const year of [1000, 1500]) {
        expect(at(repaired.project, 'child', year)).toMatchObject({ id: fid('child') });
        expect(at(repaired.project, 'child', year)?.parentId).toBeUndefined();
      }
    }
  },
);

it('1500年に頂点が欠けた地物を除外すると、正常な過去の記録も読み込まれない', () => {
  const tile = leafTile('area', 0, 0, 5, 5);
  const project: DomainProject = {
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    histories: [history('area', [
      { year: 1000, end: 1500, features: [tile.feature], vertices: tile.vertices },
      { year: 1500, features: [tile.feature], vertices: tile.vertices.slice(1) },
    ])],
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  const before = serialize(project);
  const report = checkConsistency(project, CAL);
  expect(report.inconsistencies).toHaveLength(1);
  expect(report.inconsistencies[0]).toMatchObject({
    kind: INCONSISTENCY.MissingVertexReference, atTime: timePointYear(1500), featureIds: [fid('area')],
  });
  expect(at(project, 'area', 1000)).toEqual(tile.feature);

  let choices: RepairChoices | null = null;
  render(<RepairDialog report={report} onResolve={(next) => { choices = next; }} />);
  expect(screen.getByTestId('repair-row-0')).toHaveTextContent('1500年');
  expect(screen.getByTestId('repair-fix-0')).toHaveTextContent('すべての年の記録ごと');
  fireEvent.click(screen.getByTestId('repair-apply'));
  expect(choices).toEqual(new Map([[0, REPAIR_OPTION.DropFeatureWithMissingVertex]]));

  const repaired = applyChosenRepairs(project, buildRepairRows(report), choices!, CAL);
  expect(repaired.outcome).toBe(REPAIR_OUTCOME.Applied);
  if (repaired.outcome !== REPAIR_OUTCOME.Applied) return;
  expect(repaired.project.histories).toEqual([]);
  expect(checkConsistency(repaired.project, CAL).inconsistencies).toEqual([]);
  expect(serialize(project)).toEqual(before);
});
