import { describe, expect, it } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { recordChangeFlags } from '../affiliation/interval-edit';
import { anchorEditTable, ANCHOR_EDIT_CELL } from '../editing/anchor-edit';
import { FEATURE_KIND, withPointAppearance, type PointFeature } from '../feature';
import { asAnchorId } from '../ids';
import { POINT_ICON, POINT_SIZE, pointIconOf, pointSizeOf, type PointAppearance } from '../point-appearance';
import { timePointYear } from '../time/time-point';
import { createVertexStore } from '../vertex';
import { CAL, pointFeature, richValidProject } from './fixtures';
import { featureSchema, manifestSchema } from './schema';
import { featuresEqual, manifestToProject, serialize, projectsEqual } from './serialize';

const { feature, vertex } = pointFeature('p', '城', 4, 5);
const values = Object.values(POINT_ICON).flatMap(pointIcon => Object.values(POINT_SIZE).map(pointSize => ({ pointIcon, pointSize })));
const canonical = (v: PointAppearance) => withPointAppearance(feature, pointIconOf(v), pointSizeOf(v));
const makeEntry = (f: PointFeature, i: number) => createAnchorEntry(
  createAnchor(asAnchorId(`a-${i}`), createAnchorSnapshot([f], createVertexStore([vertex]))), timePointYear(1000 + i), null);
const makeHistory = (...points: PointFeature[]) => ({ featureId: feature.id, series: { entries: points.map(makeEntry) } });
const material = (...points: PointFeature[]) => ({ ...richValidProject(), histories: [makeHistory(...points)] });

describe('点だけのアイコン・大きさの記録', () => {
  it('15通り全部が保存と読込で往復し、既定値だけ鍵を省略する。225組の比較も実値と同じ', () => {
    const p = material(...values.map(canonical));
    const manifest = serialize(p);
    expect(manifestSchema.safeParse(manifest).success).toBe(true);
    const read = manifestToProject(manifest);
    expect(projectsEqual(p, read)).toBe(true);
    expect(serialize(read)).toEqual(manifest);
    const actual = manifest.histories[0]!.entries.map(e => {
      const f = e.anchor.snapshot.features[0]!;
      if (f.kind !== FEATURE_KIND.Point) throw new Error('not a point');
      return f;
    });
    for (const [i, v] of values.entries()) {
      expect(actual[i]!.pointIcon).toBe(v.pointIcon === POINT_ICON.Circle ? undefined : v.pointIcon);
      expect(actual[i]!.pointSize).toBe(v.pointSize === POINT_SIZE.Medium ? undefined : v.pointSize);
      for (const w of values) expect(featuresEqual(canonical(v), canonical(w))).toBe(v.pointIcon === w.pointIcon && v.pointSize === w.pointSize);
    }
  });

  it('明示された既定値は欠落と同じ。読み直した記録も、錨の中身の変化にも、コピー表にも新しい差を作らない', () => {
    const explicit = { ...feature, pointIcon: POINT_ICON.Circle, pointSize: POINT_SIZE.Medium };
    expect(featuresEqual(feature, explicit)).toBe(true);
    const history = makeHistory(feature, explicit, canonical({ pointSize: POINT_SIZE.Large }));
    const p = { ...richValidProject(), histories: [history] };
    expect(recordChangeFlags(history.series.entries, feature.id, p.histories, CAL)).toEqual([true, false, true]);
    expect(recordChangeFlags(history.series.entries, feature.id, p.histories, CAL, true)).toEqual([true, false, true]);
    const table = anchorEditTable(history.series, feature.id, history.series.entries[1]!.anchor.id, { histories: p.histories, calendar: CAL })!;
    expect(table.rows.find(r => r.item === 'pointIcon')?.cells.older).toBe(ANCHOR_EDIT_CELL.Same);
    expect(table.rows.find(r => r.item === 'pointSize')?.cells.older).toBe(ANCHOR_EDIT_CELL.Same);
    const manifest = serialize(material(feature));
    const old = manifest.histories[0]!.entries[0]!.anchor.snapshot.features[0]!;
    const withExplicit = { ...old, pointIcon: POINT_ICON.Circle, pointSize: POINT_SIZE.Medium };
    const parsed = featureSchema.safeParse(withExplicit);
    expect(parsed.success).toBe(true);
    const snapshot = manifest.histories[0]!.entries[0]!.anchor.snapshot;
    const entry = manifest.histories[0]!.entries[0]!;
    const raw = { ...manifest, histories: [{
      ...manifest.histories[0]!, entries: [{ ...entry, anchor: { ...entry.anchor, snapshot: { ...snapshot, features: [withExplicit] } } }],
    }] };
    expect(serialize(manifestToProject(manifestSchema.parse(raw)))).toEqual(manifest);
  });

  it('点以外の記録にアイコンや大きさを混ぜられず、点も未知の値を保存境界で拒む', () => {
    const all = serialize(richValidProject()).histories.flatMap(h => h.entries.flatMap(e => e.anchor.snapshot.features));
    const nonPoints = all.filter(f => f.kind !== FEATURE_KIND.Point);
    expect(new Set(nonPoints.map(f => f.kind))).toEqual(new Set([FEATURE_KIND.Line, FEATURE_KIND.Leaf, FEATURE_KIND.Aggregate]));
    for (const f of nonPoints) {
      for (const v of [{ pointIcon: 'circle' }, { pointIcon: 'star' }, { pointSize: 'medium' }, { pointSize: 'large' }]) {
        expect(featureSchema.safeParse({ ...f, ...v }).success).toBe(false);
      }
    }
    const pt = all.find(f => f.kind === FEATURE_KIND.Point)!;
    for (const v of [{ pointIcon: 'hexagon' }, { pointSize: 'huge' }, { pointSize: 5 }, { pointIcon: null }]) {
      expect(featureSchema.safeParse({ ...pt, ...v }).success).toBe(false);
    }
  });
});
