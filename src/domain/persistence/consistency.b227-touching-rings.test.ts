import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { history } from '../deletion/fixtures';
import { createLeafFeature } from '../feature';
import * as booleanOps from '../geometry/boolean-ops';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { createVertex } from '../vertex';
import { checkRepairConsistency, INCONSISTENCY } from './consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { isParsed, manifestToProject, parseManifest, serialize, type DomainProject } from './index';

afterEach(() => vi.restoreAllMocks());
type Pt = readonly [number, number];
const outer: Pt[] = [[0,0],[10,0],[10,10],[0,10]];
const hole: Pt[] = [[0,0],[4,1],[3,2]];
const overlap: Pt[] = [[0,0],[4,3],[3,4]];
function tile(id: string, points: readonly Pt[], holes: readonly (readonly Pt[])[] = []) {
  const vertices = new Map<string, ReturnType<typeof createVertex>>();
  const ids = (ring: readonly Pt[]) => ring.map(([lon, lat]) => {
    const key = 'v-' + lon + ',' + lat;
    const existing = vertices.get(key);
    if (existing !== undefined) return existing.id;
    const v = createVertex(asVertexId(key), { lon, lat });
    vertices.set(key, v);
    return v.id;
  });
  const rid = asRingId(id + '-outer');
  const rings = [createTerritoryRing(rid, ids(points)),
    ...holes.map((h, i) => createHoleRing(asRingId(id + '-hole-' + i), ids(h), rid))];
  const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id,0,1),
    createColorInfo(false,'#123456','#345678','#56789a'), createShape(rings));
  return { feature, vertices: [...vertices.values()] };
}
function project(later: boolean): DomainProject {
  const a = tile('a', outer, [hole]), b = tile('b', hole), c = tile('b', overlap);
  const p: DomainProject = { histories: [
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }, ...(later ? [
      { year: 1100, features: [c.feature], vertices: c.vertices },
      { year: 1200, features: [b.feature], vertices: b.vertices },
    ] : [])]),
  ], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(p))));
  if (!isParsed(parsed)) throw Error('材料を読めません');
  return manifestToProject(parsed.manifest);
}
describe('B227: 読み込み経路の輪間接触', () => {
  it('外周に一点で接する穴を埋める面は積を省く', () => {
    const p = project(false);
    const spy = vi.spyOn(booleanOps,'settledIntersection');
    expect(checkRepairConsistency(p,CAL).inconsistencies).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
  it('後の年に穴から出た面は積を呼び、排他と歴史の行を残す', () => {
    const p = project(true);
    const spy = vi.spyOn(booleanOps,'settledIntersection');
    expect(checkRepairConsistency(p,CAL).inconsistencies.map(r=>[r.kind,r.atTime?.year])).toEqual([
      [INCONSISTENCY.TerminalExclusion,1100], [INCONSISTENCY.AnchorSpatialOverlap,1100],
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
