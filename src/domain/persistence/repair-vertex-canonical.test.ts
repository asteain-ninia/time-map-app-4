// 共有頂点の座標が食い違っている場合の修復で、正とする版の選び方と、食い違いに関わらない歴史を
// 変更しないことを固定する。条件の反転や等号の削除を 1 つずつ試す検査（変異検査）で、既存の検査が
// 検出できなかった箇所だけを追加したもの。本体の挙動は変えていない。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { checkConsistency, INCONSISTENCY } from './consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { REPAIR_OPTION } from './repair';
import { repairAndRecheck } from './fixtures-repair';
import type { DomainProject, FeatureHistory } from './serialize';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);

type Pt = readonly [string, number, number];

let anchorNo = 0;
function entry(featureId: string, points: readonly Pt[], start: number): AnchorEntry {
  const body = (p: Pt): Vertex => createVertex(asVertexId(p[0]), createCoordinate(p[1], p[2]));
  const feature = createLeafFeature(
    asFeatureId(featureId),
    createBasicAttributes(featureId, 0, 0),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${featureId}-r`), points.map((p) => asVertexId(p[0])))]),
  );
  anchorNo += 1;
  return createAnchorEntry(
    createAnchor(
      asAnchorId(`a${String(anchorNo)}`),
      createAnchorSnapshot([feature], createVertexStore(points.map(body))),
    ),
    timePointYear(start),
    null,
  );
}

const history = (featureId: string, entries: readonly AnchorEntry[]): FeatureHistory => ({
  featureId: asFeatureId(featureId),
  series: { entries },
});

const projectOf = (histories: readonly FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

function repaired(project: DomainProject): DomainProject {
  const inc = checkConsistency(project, CAL).inconsistencies.find(
    (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
  );
  if (inc === undefined) throw new Error('食い違いが検出されない（試験の組み方の誤り）');
  const applied = repairAndRecheck(project, inc, REPAIR_OPTION.ReconcileVertexCoordinate, CAL);
  expect(applied.resolved).toBe(true);
  return applied.project;
}

function coordAt(
  project: DomainProject,
  featureId: string,
  year: number,
  vertexId: string,
): readonly [number, number] {
  const h = project.histories.find((x) => x.featureId === asFeatureId(featureId))!;
  const r = resolveAt(h.series, timePointYear(year), CAL);
  if (r.kind !== 'present') throw new Error(`${featureId} は ${String(year)} 年に居ない`);
  const v = r.entry.anchor.snapshot.vertices.byId.get(asVertexId(vertexId))!;
  return [v.coordinate.lon, v.coordinate.lat];
}

/** F: 正方形。左下 a1 と右下 a2 を隣と共有する。 */
const F = (a1: readonly [number, number], a2: readonly [number, number]): Pt[] => [
  ['a1', a1[0], a1[1]],
  ['a2', a2[0], a2[1]],
  ['f2', 10, 10],
  ['f3', 0, 10],
];
/** G: F の左下で a1 だけで接する正方形。 */
const G = (a1: readonly [number, number]): Pt[] => [
  ['a1', a1[0], a1[1]],
  ['g1', -10, 0],
  ['g2', -10, -10],
  ['g3', 0, -10],
];
/** H: F の右下で a2 だけで接する正方形。 */
const H = (a2: readonly [number, number]): Pt[] => [
  ['a2', a2[0], a2[1]],
  ['h1', 20, 0],
  ['h2', 20, -10],
  ['h3', 10, -10],
];

describe('共有頂点の座標を揃える修復', () => {
  it('両側が同じ年に同じ角を別々に動かしたら、走査順で先の版を正とする', () => {
    const project = projectOf([
      history('F', [entry('F', F([0, 0], [10, 0]), 1000), entry('F', F([1, 0], [10, 0]), 1500)]),
      history('G', [entry('G', G([0, 0]), 1000), entry('G', G([2, 0]), 1500)]),
    ]);
    const after = repaired(project);
    // どちらも 1500 年に動かした記録があるので、同点は走査順で先の F の版。
    expect(coordAt(after, 'F', 1500, 'a1')).toEqual([1, 0]);
    expect(coordAt(after, 'G', 1500, 'a1')).toEqual([1, 0]);
    expect(coordAt(after, 'F', 1200, 'a1')).toEqual([0, 0]);

    // 歴史の並びを入れ替えると、今度は G の版が正になる（名前の順ではない）。
    const reversed = projectOf([
      history('G', [entry('G', G([0, 0]), 1000), entry('G', G([2, 0]), 1500)]),
      history('F', [entry('F', F([0, 0], [10, 0]), 1000), entry('F', F([1, 0], [10, 0]), 1500)]),
    ]);
    const afterReversed = repaired(reversed);
    expect(coordAt(afterReversed, 'F', 1500, 'a1')).toEqual([2, 0]);
    expect(coordAt(afterReversed, 'G', 1500, 'a1')).toEqual([2, 0]);
  });

  it('食い違いに関わらない歴史の錨は、そのまま残す', () => {
    const far = history('Z', [
      entry(
        'Z',
        [
          ['z0', 100, 40],
          ['z1', 110, 40],
          ['z2', 110, 50],
          ['z3', 100, 50],
        ],
        1000,
      ),
    ]);
    const project = projectOf([
      history('F', [entry('F', F([0, 0], [10, 0]), 1000)]),
      history('G', [entry('G', G([0, 0]), 1000), entry('G', G([1, 0]), 1500)]),
      far,
    ]);
    const after = repaired(project);
    expect(coordAt(after, 'F', 1500, 'a1')).toEqual([1, 0]);
    expect(after.histories.find((h) => h.featureId === asFeatureId('Z'))).toBe(far);
  });

  it('角ごとに食い違う年がずれていれば、その年ごとにその角だけを揃える', () => {
    const project = projectOf([
      history('F', [entry('F', F([0, 0], [10, 0]), 1000)]),
      history('G', [
        entry('G', G([0, 0]), 1000),
        entry('G', G([1, 0]), 1200),
        entry('G', G([0, 0]), 1400),
      ]),
      history('H', [
        entry('H', H([10, 0]), 1000),
        entry('H', H([11, 0]), 1400),
        entry('H', H([10, 0]), 1600),
      ]),
    ]);
    const after = repaired(project);
    // 1200〜1400 年は a1 だけ、1400〜1600 年は a2 だけが F の側で書き換わる。
    expect(coordAt(after, 'F', 1300, 'a1')).toEqual([1, 0]);
    expect(coordAt(after, 'F', 1300, 'a2')).toEqual([10, 0]);
    expect(coordAt(after, 'F', 1500, 'a1')).toEqual([0, 0]);
    expect(coordAt(after, 'F', 1500, 'a2')).toEqual([11, 0]);
    expect(coordAt(after, 'F', 1700, 'a1')).toEqual([0, 0]);
    expect(coordAt(after, 'F', 1700, 'a2')).toEqual([10, 0]);
    const starts = after.histories
      .find((h) => h.featureId === asFeatureId('F'))!
      .series.entries.map((e) => e.start.year);
    expect(starts).toEqual([1000, 1200, 1400, 1600]);
  });
});
