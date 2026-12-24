// Q46: The changed-owner list includes newly added and removed histories.
// With no retained front interval there is no land transfer to apply.
import { describe, expect, it } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { aggregate, fid, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import { asAnchorId } from '../ids';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { timePointYear } from '../time/time-point';
import { createVertexStore, type Vertex } from '../vertex';
import { carveLandFromParents, returnLandToParents } from './return-land';

function history(feature: Feature, vertices: readonly Vertex[] = []): FeatureHistory {
  return { featureId: feature.id, series: { entries: [
    createAnchorEntry(createAnchor(asAnchorId(`${feature.id}-100`), createAnchorSnapshot([feature], createVertexStore(vertices))), timePointYear(100)),
  ] } };
}

describe('土地の前側の区間を探すときに系列が無い', () => {
  it('新しく作られた下位領域に前の系列が無くても、前側の土地の返却は行わない', () => {
    const x = leafTile('X', 0, 0, 5, 5, 'P');
    const c = leafTile('C', 10, 0, 5, 5, 'P');
    const existing = history(x.feature, x.vertices);
    const without = [history(aggregate('P', ['X'])), existing];
    const withChild = [history(aggregate('P', ['X', 'C'])), existing, history(c.feature, c.vertices)];
    expect(returnLandToParents(without, withChild, CAL)).toBe(withChild);
    expect(carveLandFromParents(without, withChild, CAL)).toBe(withChild);
  });
  it('全期間から消えた下位領域に後の系列が無くても、前側へ延びた土地は無い', () => {
    const x = leafTile('X', 0, 0, 5, 5, 'P');
    const c = leafTile('C', 10, 0, 5, 5, 'P');
    const existing = history(x.feature, x.vertices);
    const without = [history(aggregate('P', ['X'])), existing];
    const withChild = [history(aggregate('P', ['X', 'C'])), existing, history(c.feature, c.vertices)];
    expect(returnLandToParents(withChild, without, CAL)).toBe(without);
    expect(carveLandFromParents(withChild, without, CAL)).toBe(without);
  });
});

it.each([false, true])('移動前の州の系列がなくなっても、返す区間を扱える（壊れた所属の輪=%s）', cyclic => {
  const x = leafTile('X', 26, 0, 4, 10, 'P');
  const old = leafTile('L', 10, 0, 10, 10, 'C');
  const later = leafTile('M', 10, 0, 10, 10, 'C');
  const d0 = leafTile('D', 0, 0, 10, 10, 'P');
  if (d0.feature.kind !== 'leaf') throw new Error('direct domain must be leaf');
  const d = { ...d0.feature, directDomain: true as const };
  const base = leafTile('P', 0, 0, 30, 10);
  const row = (feature: Feature, from: number, end: number | null, vs: readonly Vertex[] = []) =>
    createAnchorEntry(createAnchor(asAnchorId(`${feature.id}-${from}`), createAnchorSnapshot([feature], createVertexStore(vs))),
      timePointYear(from), end === null ? null : timePointYear(end));
  const root = (f: string, entries: ReturnType<typeof row>[]): FeatureHistory => ({ featureId: fid(f), series: { entries } });
  const before = [
    root('P', [row(base.feature, 0, 100, base.vertices), row(aggregate('P', ['D','X','C']), 100, null)]),
    root('C', [row({ ...aggregate('C', cyclic ? ['C', 'L'] : ['L']), parentId: fid('P') }, 100, 200), row({ ...aggregate('C', ['M']), parentId: fid('P') }, 200, null)]),
    root('L', [row(old.feature, 100, 200, old.vertices)]),
    root('M', [row(later.feature, 200, null, later.vertices)]),
    root('D', [row(d, 100, null, d0.vertices)]),
    root('X', [row(x.feature, 100, null, x.vertices)]),
  ];
  const after = [
    root('P', [row(base.feature, 0, 100, base.vertices), row(aggregate('P', ['D','X']), 100, 200), row(aggregate('P', ['D','X','C']), 200, null)]),
    root('C', [row({ ...aggregate('C', ['M']), parentId: fid('P') }, 200, null)]),
    before[3]!, before[4]!, before[5]!,
  ];
  const out = returnLandToParents(before, after, CAL);
  expect(out).not.toBe(after);
  expect(out.find(h => h.featureId === 'L')).toBeUndefined();
  const series = out.find(h => h.featureId === 'D')!.series.entries;
  expect(series.map(e => e.start.year)).toEqual([100, 200]);
  const areaAt = (year: number) => {
    const r = resolveAt({ entries: series }, timePointYear(year), CAL);
    if (r.kind !== 'present') throw new Error('direct domain missing');
    const f = r.entry.anchor.snapshot.features[0]!;
    if (f.kind !== 'leaf') throw new Error('direct domain not a leaf');
    return f.shape.rings.reduce((sum, ring) => {
      const points = ring.vertexIds.map(id => r.entry.anchor.snapshot.vertices.byId.get(id)!.coordinate);
      const twice = points.reduce((a, p, i) => { const q = points[(i + 1) % points.length]!; return a + p.lon * q.lat - p.lat * q.lon; }, 0);
      return sum + Math.abs(twice) / 2;
    }, 0);
  };
  expect(areaAt(150)).toBe(200);
  expect(areaAt(200)).toBe(100);
});

it('前へ延ばした州と直轄領が重ならないなら、同じ形の記録を増やさない', () => {
  const c = leafTile('C', 20, 0, 5, 5, 'P');
  const d = leafTile('D', 0, 0, 10, 10, 'P');
  if (d.feature.kind !== 'leaf') throw new Error('not a leaf');
  const dd = history({ ...d.feature, directDomain: true as const }, d.vertices);
  const p = (children: string[]) => aggregate('P', children);
  const parent = (start: number): FeatureHistory => ({
    featureId: fid('P'), series: { entries: [
      ...(start === 200 ? [createAnchorEntry(createAnchor(asAnchorId('P-100'), createAnchorSnapshot([p(['D'])], createVertexStore())), timePointYear(100), timePointYear(200))] : []),
      createAnchorEntry(createAnchor(asAnchorId('P-child'), createAnchorSnapshot([p(['D','C'])], createVertexStore())), timePointYear(start)),
    ] },
  });
  const child = (start:number): FeatureHistory => {
    const h = history(c.feature,c.vertices);
    return { ...h, series: { entries: [{ ...h.series.entries[0]!, start: timePointYear(start) }] } };
  };
  const before = [parent(200), child(200), dd];
  const after = [parent(100), child(100), dd];
  expect(carveLandFromParents(before, after, CAL)).toBe(after);
  expect(after.find(h => h.featureId === 'D')?.series.entries).toHaveLength(1);
});

it('返した土地が元の国の全面と一致するなら、その年の体に揃えつつ元の輪の番号を使う', () => {
  const base = leafTile('P', 0, 0, 20, 10);
  const c = leafTile('C', 10, 0, 10, 10, 'P');
  const d = leafTile('D', 0, 0, 10, 10, 'P');
  if (d.feature.kind !== 'leaf' || base.feature.kind !== 'leaf') throw new Error('not leaf');
  const dd = history({ ...d.feature, directDomain: true as const }, d.vertices);
  const row = (feature: Feature, from: number, end: number | null, vs: readonly Vertex[] = []) =>
    createAnchorEntry(createAnchor(asAnchorId(`${feature.id}-${from}`), createAnchorSnapshot([feature], createVertexStore(vs))),
      timePointYear(from), end === null ? null : timePointYear(end));
  const parent = (start: number): FeatureHistory => ({
    featureId:fid('P'), series: { entries: [
      row(base.feature, 0, 100, base.vertices),
      ...(start === 200 ? [row(aggregate('P', ['D']), 100, 200)] : []),
      row(aggregate('P', ['D','C']), start,null),
    ] },
  });
  const child = (start: number): FeatureHistory => ({
    featureId: fid('C'), series: { entries: [row(c.feature, start, null,c.vertices)] },
  });
  const before = [parent(100), child(100), dd];
  const after = [parent(200), child(200), dd];
  const result = returnLandToParents(before, after, CAL);
  const r = resolveAt(result.find(h => h.featureId === 'P')!.series, timePointYear(150), CAL);
  if (r.kind !== 'present') throw new Error('parent absent');
  const f = r.entry.anchor.snapshot.features[0]!;
  if (f.kind !== 'leaf') throw new Error('parent should be leaf');
  expect(f.shape.rings).toHaveLength(1);
  const ring = f.shape.rings[0]!;
  expect(ring.id).toBe(base.feature.shape.rings[0]!.id);
  const coordinates = ring.vertexIds.map(id => r.entry.anchor.snapshot.vertices.byId.get(id)!.coordinate);
  // Fit the old outline to the surviving direct-domain's recorded corners;
  // no geometry may be lost and no fresh ring id is necessary.
  expect(coordinates.map(c => `${c.lon},${c.lat}`).sort()).toEqual(['0,0','10,0','20,0','20,10','10,10','0,10'].sort());
  expect(resolveAt(result.find(h => h.featureId === 'D')!.series, timePointYear(150), CAL).kind).toBe('absent');
});
