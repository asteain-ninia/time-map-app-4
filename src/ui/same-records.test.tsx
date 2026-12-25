// 編集の前後の記録が同じかの判定（B519）。「同じ」と言うと変更が記録されないので、違いを見落とさないことを見る。
import { describe, expect, it } from 'vitest';
import type { AnchorEntry } from '../domain/anchor-series';
import { createCoordinate } from '../domain/coordinate';
import { history, leafTile } from '../domain/deletion/fixtures';
import type { LeafFeature } from '../domain/feature';
import { asRingId, asVertexId, type VertexId } from '../domain/ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import type { DomainRoot } from './consistency-context';
import { buildEmptyProject } from './file-ops/save-context';
import { sameRecords } from './same-records';

const outer = leafTile('a', 0, 0, 40, 40);
const inner = leafTile('b', 10, 10, 10, 10);
const leaf = outer.feature as LeafFeature;
const VERTICES = [...outer.vertices, ...inner.vertices];
const OUTER = outer.vertices.map((v) => v.id);
const HOLE = inner.vertices.map((v) => v.id);

const rings = (o: readonly VertexId[], h: readonly VertexId[], names = ['r-a', 'r-hole']): Ring[] => [
  createTerritoryRing(asRingId(names[0]!), o),
  createHoleRing(asRingId(names[1]!), h, asRingId(names[0]!)),
];

/** a（穴つき）が 1000 年と 1200 年に歴史の錨を持つ。`later` は 1200 年の歴史の錨の中身。 */
function root(later: { feature?: LeafFeature; rings?: readonly Ring[]; vertices?: typeof VERTICES; year?: number; end?: number } = {}): DomainRoot {
  const base: LeafFeature = { ...leaf, shape: createShape(rings(OUTER, HOLE)) };
  const feature = later.feature ?? base;
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [
        { year: 1000, features: [base], vertices: VERTICES },
        { year: later.year ?? 1200, ...(later.end === undefined ? {} : { end: later.end }),
          features: [later.rings === undefined ? feature : { ...feature, shape: createShape(later.rings) }],
          vertices: later.vertices ?? VERTICES },
      ]),
    ],
  };
}

const rotated = <T,>(list: readonly T[], by: number): T[] => [...list.slice(by), ...list.slice(0, by)];

describe('sameRecords', () => {
  it.each<[string, DomainRoot]>([
    ['作り直しただけ', root()],
    ['輪の id だけが違う', root({ rings: rings(OUTER, HOLE, ['r-1', 'r-2']) })],
    ['輪の並びだけが違う', root({ rings: rings(OUTER, HOLE).reverse() })],
    ['輪の始まりの頂点と回る向きだけが違う', root({ rings: rings(rotated(OUTER, 2), rotated([...HOLE].reverse(), 1)) })],
  ])('同じ: %s', (_name, after) => {
    expect(sameRecords(root(), after, false)).toBe(true);
  });

  const [flat, hole] = rings(OUTER, HOLE) as [Ring, Ring];
  const moved = VERTICES.map((v) => (v.id === OUTER[0] ? createVertex(v.id, createCoordinate(-1, 0)) : v));
  const other = createVertex(asVertexId('v-other'), VERTICES[0]!.coordinate);
  it.each<[string, DomainRoot]>([
    ['輪の種類（普通か、世界を一周するか）', root({ rings: [createTerritoryRing(flat.id, flat.vertexIds, undefined, 'north'), hole] })],
    ['名前', root({ feature: { ...(root().histories[0]!.series.entries[1]!.anchor.snapshot.features[0] as LeafFeature),
      attributes: { ...leaf.attributes, name: '改名' } } })],
    ['頂点の座標', root({ vertices: moved })],
    ['同じ座標の、別の頂点を引く', root({ rings: rings([other.id, ...OUTER.slice(1)], HOLE), vertices: [other, ...VERTICES.slice(1)] })],
    ['頂点のつながり方', root({ rings: rings([OUTER[0]!, OUTER[2]!, OUTER[1]!, OUTER[3]!], HOLE) })],
    ['穴が無い', root({ rings: rings(OUTER, HOLE).slice(0, 1) })],
    ['穴が飛び地になる', root({ rings: [rings(OUTER, HOLE)[0]!, createTerritoryRing(asRingId('r-hole'), HOLE)] })],
    ['歴史の錨の始まり', root({ year: 1201 })],
    ['存続期間の終わり', root({ end: 1300 })],
    ['歴史の錨の数', { ...root(), histories: [history('a', [{ year: 1000,
      features: root().histories[0]!.series.entries[0]!.anchor.snapshot.features, vertices: VERTICES }])] }],
    ['地物の数', { ...root(), histories: [...root().histories, history('b', [{ year: 1000, features: [inner.feature], vertices: inner.vertices }])] }],
    ['設定', { ...root(), settings: { ...root().settings, gridSpacingDeg: root().settings.gridSpacingDeg + 1 } }],
    ['吸着の書き置き', { ...root(), snapMarks: [{ at: timePointYear(1000), from: OUTER[0]!, to: HOLE[0]! }] }],
    ['作業のまとまり', { ...root(), bundles: [] }],
  ])('違う: %s', (_name, after) => {
    expect(sameRecords(root(), after, false)).toBe(false);
  });

  it('参照が同じ歴史の錨は中身を読まない', () => {
    const before = root();
    const [h] = before.histories;
    const [first, second] = h!.series.entries;
    const untouched = { ...first!, get anchor(): never { throw new Error('触っていない歴史の錨を読んだ'); } };
    const withEntries = (...entries: AnchorEntry[]): DomainRoot =>
      ({ ...before, histories: [{ ...h!, series: { entries } }] });
    expect(sameRecords(withEntries(untouched, second!), withEntries(untouched, { ...second! }), false)).toBe(true);
  });
});
