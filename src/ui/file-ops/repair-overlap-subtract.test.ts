// 差し引き処理の最終確認。退化した形状により集合演算が拒否される場合を、演算の差し替えで再現する。
import { afterEach, expect, it, vi } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature } from '../../domain/feature';
import type { GeoMultiPolygon } from '../../domain/geometry/index';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { INCONSISTENCY, type DomainProject, type FeatureHistory, type Inconsistency } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { SUBTRACT_REJECTION, subtractRepairPeriods } from './repair-overlap-subtract';

// 退化した形状では共通部分や差分を計算できずに拒否される。その拒否の挙動だけを差し替えて再現する。
const degenerate = vi.hoisted(() => ({ intersection: false, difference: false }));
vi.mock(import('../../domain/geometry/boolean-ops'), async (importOriginal) => {
  const geometry = await importOriginal();
  const hasVertex = (shape: GeoMultiPolygon, lon: number, lat: number) =>
    shape.some((poly) => poly.some((ring) => ring.some((c) => c.lon === lon && c.lat === lat)));
  const hasLongRing = (shape: GeoMultiPolygon) => shape.some((poly) => poly.some((ring) => ring.length > 3));
  return {
    ...geometry,
    settledIntersection: (...args: Parameters<typeof geometry.settledIntersection>) => {
      const [a, b] = args;
      // 1100年のA（角が経度5・緯度-3）と、辺の途中に頂点が増えたBの組だけ計算できない。
      if (degenerate.intersection &&
          ((hasVertex(a, 5, -3) && hasLongRing(b)) || (hasVertex(b, 5, -3) && hasLongRing(a)))) {
        return { status: geometry.BOOLEAN_OP_STATUS.Rejected, op: geometry.BOOLEAN_OP.Intersection, violations: [] };
      }
      return geometry.settledIntersection(...args);
    },
    difference: (...args: Parameters<typeof geometry.difference>) => {
      const [a, b] = args;
      // 辺の途中に頂点が増えた形（輪の頂点が4つ以上）との差分だけ計算できない。
      if (degenerate.difference && (hasLongRing(a) || hasLongRing(b))) {
        return { status: geometry.BOOLEAN_OP_STATUS.Rejected, op: geometry.BOOLEAN_OP.Difference, violations: [] };
      }
      return geometry.difference(...args);
    },
  };
});
afterEach(() => {
  degenerate.intersection = false;
  degenerate.difference = false;
});

type Coords = readonly (readonly [number, number])[];
// 削る側の三角形と残す側の三角形。削ると残す側の辺の途中に頂点が増える組。
const ADJUSTED: Coords = [[4, -3], [12, 1], [7, 7]];
const ADJUSTED_LATER: Coords = [[5, -3], [13, 1], [8, 7]];
const KEPT: Coords = [[0, 0], [10, 0], [5, 9]];
function history(id: string, parts: readonly { coords: Coords; range: readonly [number, number | null] }[]): FeatureHistory {
  const entries = parts.map((part, p) => {
    const vertices = part.coords.map(([lon, lat], i) =>
      createVertex(asVertexId(`${id}-${String(p)}-v${String(i)}`), createCoordinate(lon, lat)));
    const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 0),
      createColorInfo(true, '#102030', '#405060', '#708090'),
      createShape([createTerritoryRing(asRingId(`${id}-${String(p)}-r`), vertices.map((v) => v.id))]));
    const [start, end] = part.range;
    return createAnchorEntry(
      createAnchor(asAnchorId(`${id}-${String(start)}`), createAnchorSnapshot([feature], createVertexStore(vertices))),
      timePointYear(start), end === null ? null : timePointYear(end));
  });
  return { featureId: asFeatureId(id), series: { entries } };
}
function project(histories: readonly FeatureHistory[]): DomainProject {
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}
const overlap1000to1200: Inconsistency = {
  kind: INCONSISTENCY.TerminalExclusion,
  featureIds: [asFeatureId('A'), asFeatureId('B')],
  featureNames: ['A', 'B'],
  timeRange: { start: timePointYear(1000), end: timePointYear(1200) },
};

it('共通部分を計算できない年でも、削る側が元のままなら重なりが残ったとして断る', () => {
  // Aは1000年と1100年で形が変わり、どちらもBと重なる。1000年の削りでBの辺の途中に
  // 頂点が増えると、1100年のAとBの共通部分が計算できなくなり、1100年は削られないままになる。
  const root = project([
    history('A', [{ coords: ADJUSTED, range: [1000, 1100] }, { coords: ADJUSTED_LATER, range: [1100, 1200] }]),
    history('B', [{ coords: KEPT, range: [1000, 1200] }]),
  ]);
  degenerate.intersection = true;
  const result = subtractRepairPeriods(root,
    [{ inconsistency: overlap1000to1200, choice: { adjust: asFeatureId('A') } }], CAL);
  expect(result).toEqual({ kind: 'rejected', reason: SUBTRACT_REJECTION.OverlapRemains });
});

it('残す側の差分が計算できなくても、丸めの範囲で同じ土地なら通す', () => {
  // Bを残してAを削ると、Bの辺の途中に頂点が増える。その形との差分が計算できない場合でも、
  // 頂点の位置と面積で同じ土地と言えるなら、土地が変わったとして断らない。
  const root = project([
    history('A', [{ coords: ADJUSTED, range: [1000, 1200] }]),
    history('B', [{ coords: KEPT, range: [1000, 1200] }]),
  ]);
  degenerate.difference = true;
  const result = subtractRepairPeriods(root,
    [{ inconsistency: overlap1000to1200, choice: { adjust: asFeatureId('A') } }], CAL);
  expect(result.kind).toBe('ok');
});

it('削った面情報の輪に、元の輪の id を残す（B682）', () => {
  const root = project([
    history('A', [{ coords: ADJUSTED, range: [1000, 1200] }]),
    history('B', [{ coords: KEPT, range: [1000, 1200] }]),
  ]);
  const result = subtractRepairPeriods(root,
    [{ inconsistency: overlap1000to1200, choice: { adjust: asFeatureId('A') } }], CAL);
  if (result.kind === 'rejected') throw new Error(result.reason);
  const leaf = result.project.histories.find((h) => h.featureId === asFeatureId('A'))!.series.entries[0]!.anchor.snapshot.features[0]!;
  if (leaf.kind !== 'leaf') throw new Error('面情報でない');
  const main = leaf.shape.rings.find((ring) => ring.id === asRingId('A-0-r'));
  expect(main?.vertexIds).not.toHaveLength(ADJUSTED.length);
  expect(main?.vertexIds.filter((id) => String(id).startsWith('A-0-v')).length).toBeGreaterThan(0);
});
