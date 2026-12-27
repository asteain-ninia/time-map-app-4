import { expect, it } from 'vitest';

import { PARSE_OUTCOME, parseManifest } from '../../domain/persistence/boundary';
import { checkConsistency, INCONSISTENCY } from '../../domain/persistence/consistency';
import { manifestToProject, serialize } from '../../domain/persistence/serialize';
import { calendar, hist, leafOf, project, verts } from '../fixtures-vanish-shape';
import { alignOpenedProject } from './align-opened-project';
import { applyChosenRepairs, buildRepairRows, defaultRepairChoices, REPAIR_OUTCOME } from './repair-flow';

it.each([90, -90])('共有頂点の経度を修復したら、緯度 %i 度までの国境もその場でそろい、開き直しても変わらない', (pole) => {
  const lat = pole > 0 ? 80 : -80;
  const input = project([
    hist('A', [{
      year: 1000,
      features: [leafOf('A', ['v', 'a', 'b', 'c'])],
      vertices: verts([['v', 2, lat], ['a', -10, lat], ['b', -10, 0], ['c', 2, 0]]),
    }]),
    hist('B', [{
      year: 1000,
      features: [leafOf('B', ['v', 'd', 'e', 'f'])],
      vertices: verts([['v', 0, lat], ['d', 10, lat], ['e', 10, pole], ['f', 0, pole]]),
    }]),
  ]);
  const opened = alignOpenedProject(input, calendar);
  expect(opened.rewritten).toBe(false);
  const report = checkConsistency(opened.project, calendar);
  expect(report.inconsistencies.map((inc) => inc.kind)).toEqual([INCONSISTENCY.VertexCoordinateDivergence]);
  const rows = buildRepairRows(report, { project: opened.project, calendar });
  const result = applyChosenRepairs(opened.project, rows, defaultRepairChoices(rows), calendar);
  if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(result.outcome);
  const vertices = result.project.histories[1]!.series.entries[0]!.anchor.snapshot.vertices;
  expect([...vertices.byId.values()].map((v) => v.coordinate)).toEqual(expect.arrayContaining([
    { lon: 2, lat }, { lon: 2, lat: pole },
  ]));

  const saved = JSON.stringify(serialize(result.project));
  const parsed = parseManifest(JSON.parse(saved) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  const again = alignOpenedProject(manifestToProject(parsed.manifest), calendar);
  expect(again.rewritten).toBe(false);
  expect(JSON.stringify(serialize(again.project))).toBe(saved);
  expect(checkConsistency(again.project, calendar)).toEqual({ ok: true, inconsistencies: [] });
});
