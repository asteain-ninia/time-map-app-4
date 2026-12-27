import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { history } from '../deletion/fixtures';
import { createLeafFeature } from '../feature';
import * as booleanOps from '../geometry/boolean-ops';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex } from '../vertex';
import { checkRepairConsistency, INCONSISTENCY } from './consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { isParsed, manifestToProject, parseManifest, serialize, type DomainProject } from './index';
afterEach(() => vi.restoreAllMocks());
function tile(id: string, x: number) {
  const points = [[x, 0], [x + 4, 0], [x + 4, 4], [x, 4]] as const;
  const vertices = points.map(([u, v]) => createVertex(asVertexId('corner-' + u + ',' + v), { lon: u + v / 4, lat: v + u / 8 }));
  const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 1), createColorInfo(false, '#123456', '#345678', '#56789a'),
    createShape([createTerritoryRing(asRingId('ring-' + id), vertices.map(v => v.id))]));
  return { feature, vertices };
}
function project(later: boolean): DomainProject {
  const a = tile('a', 0), b = tile('b', 4), overlap = tile('b', 3);
  const p: DomainProject = {    
histories: [
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }, ...(later ? [
        { year: 1100, features: [overlap.feature], vertices: overlap.vertices },
        { year: 1200, features: [b.feature], vertices: b.vertices },
      ] : [])]),
    ], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS  
};
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(p))));
  if (!isParsed(parsed)) throw Error('材料を読めません');
  return manifestToProject(parsed.manifest);
}
describe('B227: 開くときの単断面と複数断面', () => {
  it('正常な斜めの共有境は、単断面の整合性検査で積を呼ばない', () => {
    const p = project(false);
    const spy = vi.spyOn(booleanOps, 'settledIntersection');
    expect(checkRepairConsistency(p, CAL).inconsistencies).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
  it('異なる形になった年の積は省かず、それ以外の断面は省く', () => {
    const p = project(true);
    const spy = vi.spyOn(booleanOps, 'settledIntersection');
    const rows = checkRepairConsistency(p, CAL).inconsistencies;
    expect(rows.map(r => [r.kind, r.atTime?.year])).toEqual([
      [INCONSISTENCY.TerminalExclusion, 1100], [INCONSISTENCY.AnchorSpatialOverlap, 1100],
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
