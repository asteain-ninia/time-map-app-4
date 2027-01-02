// 世界を一周する輪郭（技術方針 §6.27）の種類と極の側が、保存・読み込み・比較・検査を通ること。
import { describe, expect, it } from 'vitest';

import { anchorRecordKey } from '../affiliation/absorb-repeated-anchors';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { history } from '../deletion/fixtures';
import { sameOutline } from '../editing/rewrite-breaks';
import { createLeafFeature, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { shapeKey } from '../merge/result-series';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  withRingVertexIds,
  type PoleSide,
  type Ring,
} from '../ring';
import { deleteRingAndReorganize, RING_VIOLATION, validateRingHierarchy } from '../ring-hierarchy';
import { sameRecordedShape } from '../shape-record';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { isParsed, parseManifest } from './boundary';
import { checkConsistency, detectTerritoryRingNotices } from './consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { deserialize, projectsEqual, serialize, type DomainProject } from './serialize';

type Points = readonly (readonly [number, number])[];
interface Spec {
  readonly id: string;
  readonly points: Points;
  readonly side?: PoleSide;
  readonly holeOf?: string;
  readonly inHole?: string;
}

/** 輪の並びから、末端地物 1 件と頂点を作る。 */
function record(...specs: Spec[]): { readonly feature: LeafFeature; readonly vertices: Vertex[] } {
  const vertices: Vertex[] = [];
  const rings = specs.map(({ id, points, side, holeOf, inHole }): Ring => {
    const own = points.map(([lon, lat], i) => createVertex(asVertexId(`${id}:${String(i)}`), { lon, lat }));
    vertices.push(...own);
    const ids = own.map((v) => v.id);
    return holeOf === undefined
      ? createTerritoryRing(asRingId(id), ids, inHole === undefined ? undefined : asRingId(inHole), side)
      : createHoleRing(asRingId(id), ids, asRingId(holeOf), side);
  });
  return {
    feature: createLeafFeature(asFeatureId('A'), createBasicAttributes('南の大陸', 0, 1),
      createColorInfo(true, '#102030', '#405060', '#708090'), createShape(rings)),
    vertices,
  };
}
const projectOf = (...specs: Spec[]): DomainProject => {
  const { feature, vertices } = record(...specs);
  return {
    histories: [history('A', [{ year: 0, features: [feature], vertices }])],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
};
const box = (west: number, south: number, east: number, north: number): Points =>
  [[west, south], [east, south], [east, north], [west, north]];

/** 1 点の外周に、一周の穴、その中の一周の飛び地、普通の穴。 */
const NESTED: readonly Spec[] = [
  { id: 'outer', points: [[30, 10]], side: 'north' },
  { id: 'hole', points: [[0, 50], [120, 55], [-120, 50]], side: 'north', holeOf: 'outer' },
  { id: 'island', points: [[5, 70]], side: 'north', inHole: 'hole' },
  { id: 'lake', points: box(170, 20, -170, 30), holeOf: 'outer' },
];

describe('保存と読み込み', () => {
  it('種類と極の側が、点の数によらず往復で残る', () => {
    const project = projectOf(...NESTED);
    const text = JSON.stringify(serialize(project));
    const parsed = parseManifest(JSON.parse(text));
    if (!isParsed(parsed)) throw new Error('not parsed');
    const back = deserialize(parsed.manifest);
    expect(projectsEqual(project, back)).toBe(true);
    const leaf = back.histories[0]!.series.entries[0]!.anchor.snapshot.features[0] as LeafFeature;
    expect(leaf.shape.rings.map((ring) => ring.circlingSide)).toEqual(['north', 'north', 'north', undefined]);
    // 普通の輪には欄を書かない。
    expect(text.match(/circlingSide/g)).toHaveLength(3);
  });

  it('知らない側と、世界の全部を囲む外周でない点の無い一周の輪は受け付けない', () => {
    const outcome = (change: (ring: Record<string, unknown>) => void, at = 0): boolean => {
      const manifest = JSON.parse(JSON.stringify(serialize(projectOf(...NESTED)))) as unknown;
      const firstRing = (value: unknown): Record<string, unknown> | undefined => {
        if (typeof value !== 'object' || value === null) return undefined;
        const { rings } = value as { rings?: Record<string, unknown>[] };
        if (rings !== undefined) return rings[at];
        for (const child of Object.values(value)) {
          const found = firstRing(child);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      change(firstRing(manifest)!);
      return isParsed(parseManifest(manifest));
    };
    expect(outcome(() => undefined)).toBe(true);
    expect(outcome((ring) => { ring.circlingSide = 'east'; })).toBe(false);
    expect(outcome((ring) => { ring.vertexIds = []; })).toBe(true);
    expect(outcome((ring) => { ring.vertexIds = []; ring.circlingSide = 'south'; })).toBe(false);
    // 穴と、穴の中の飛び地。
    expect(outcome((ring) => { ring.vertexIds = []; }, 1)).toBe(false);
    expect(outcome((ring) => { ring.vertexIds = []; }, 2)).toBe(false);
  });
});

describe('世界の全部（点が 0 個の外周）', () => {
  const WHOLE: Spec = { id: 'w', points: [], side: 'north' };
  const LAKE: Spec = { id: 'h', points: box(170, 20, -170, 30), holeOf: 'w' };
  const PATCH: Spec = { id: 'p', points: box(-179, 22, -175, 28), inHole: 'h' };

  it.each([['外周だけ', [WHOLE]], ['普通の穴と、その中の飛び地', [WHOLE, LAKE, PATCH]]] as const)(
    '%s の記録に、検査の知らせも食い違いも無く、保存と開き直しで同じになる', (_, specs) => {
      const project = projectOf(...specs);
      expect(checkConsistency(project, CAL).inconsistencies).toEqual([]);
      expect(detectTerritoryRingNotices(project.histories, CAL)).toEqual([]);
      const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(project))));
      if (!isParsed(parsed)) throw new Error('not parsed');
      expect(projectsEqual(project, deserialize(parsed.manifest))).toBe(true);
    });

  it('輪が 1 本も無い形は、今までどおり形が無いと知らせる', () => {
    expect(checkConsistency(projectOf(), CAL).inconsistencies.map((row) => row.detail)).toContain('leaf-empty-shape');
  });

  it('穴の重なりと、外周のほかの最上位の領土は、入れ子の違反として知らせる', () => {
    const violations = (...specs: Spec[]) => {
      const { feature, vertices } = record(...specs);
      return validateRingHierarchy(feature.shape, createVertexStore(vertices)).violations.map((v) => v.kind);
    };
    expect(violations(WHOLE, LAKE, { id: 'h2', points: box(175, 25, -175, 35), holeOf: 'w' })).toEqual([RING_VIOLATION.SiblingsOverlap]);
    expect(violations(WHOLE, { id: 'x', points: box(0, 0, 10, 10) })).toEqual([RING_VIOLATION.EnclavesOverlap]);
  });
});

describe('比べと組み直し', () => {
  const north = record({ id: 'r', points: [[0, 60], [120, 60], [-120, 60]], side: 'north' });
  const others = (['south', undefined] as const).map((side) =>
    record({ id: 'r', points: [[0, 60], [120, 60], [-120, 60]], ...(side === undefined ? {} : { side }) }));

  it('点が同じでも、種類か側が違えば違う記録と読む', () => {
    const store = createVertexStore(north.vertices);
    const entry = (r: typeof north) => history('A', [{ year: 0, features: [r.feature], vertices: r.vertices }]).series.entries[0]!;
    expect(sameRecordedShape(north.feature, store, north.feature, store)).toBe(true);
    for (const other of others) {
      expect(sameRecordedShape(north.feature, store, other.feature, store)).toBe(false);
      expect(sameOutline(north.feature, store, other.feature, store)).toBe(false);
      expect(shapeKey(north.feature.shape, store)).not.toBe(shapeKey(other.feature.shape, store));
      expect(anchorRecordKey(entry(north))).not.toBe(anchorRecordKey(entry(other)));
      const at = (r: typeof north): DomainProject =>
        ({ ...projectOf(), histories: [history('A', [{ year: 0, features: [r.feature], vertices: r.vertices }])] });
      expect(projectsEqual(at(north), at(other))).toBe(false);
    }
  });

  it('輪を作り直す口は、種類と側を落とさない', () => {
    const outer = createTerritoryRing(asRingId('t'), [asVertexId('a')], asRingId('h'), 'south');
    const hole = createHoleRing(asRingId('h'), [asVertexId('a')], asRingId('t'), 'south');
    for (const ring of [
      withRingVertexIds(outer, []), withRingVertexIds(hole, []),
      createTerritoryRing(outer.id, outer.vertexIds, undefined, outer.circlingSide), createHoleRing(hole.id, hole.vertexIds, asRingId('x'), hole.circlingSide),
    ]) expect(ring.circlingSide).toBe('south');
    // 穴を消すと、中の飛び地も吸収される。外周を消すと、穴の中の飛び地が最上位へ上がる。
    const { feature } = record(...NESTED);
    const lifted = deleteRingAndReorganize(feature.shape, asRingId('outer'));
    expect(lifted.rings.map((ring) => [String(ring.id), ring.parentRingId, ring.circlingSide])).toEqual([['island', undefined, 'north']]);
  });
});

describe('検査', () => {
  const violations = (...specs: Spec[]) => {
    const { feature, vertices } = record(...specs);
    return validateRingHierarchy(feature.shape, createVertexStore(vertices)).violations.map((v) => v.kind);
  };

  it('一周の輪の入れ子は、球の上の収まりと重なりで判定する', () => {
    expect(violations(...NESTED)).toEqual([]);
    const [outer] = NESTED as [Spec];
    expect(violations(outer, { id: 'h', points: [[0, 5]], side: 'north', holeOf: 'outer' })).toEqual([RING_VIOLATION.HoleNotContained]);
    expect(violations(outer, { id: 'h', points: box(0, 5, 10, 20), holeOf: 'outer' })).toEqual([RING_VIOLATION.HoleCrossesParent]);
    expect(violations(outer, { id: 'x', points: [[0, 40]], side: 'north' })).toEqual([RING_VIOLATION.EnclavesOverlap]);
    expect(violations(outer, { id: 'x', points: [[0, 0]], side: 'south' })).toEqual([]);
    expect(violations(NESTED[0]!, NESTED[1]!, { id: 'h2', points: box(0, 60, 10, 70), holeOf: 'outer' })).toEqual([RING_VIOLATION.SiblingsOverlap]);
  });

  it('頂点が同じでも、輪の種類が変わった年は検査し直す', () => {
    const outer: Spec = { id: 'r', points: [[0, 60], [120, 60], [-120, 60]], side: 'north' };
    const hole: Spec = { id: 'h', points: box(10, 75, 20, 80), holeOf: 'r' };
    const later = (spec: Spec) => {
      const years = [record(outer, hole), record(spec, hole)].map((r, year) => ({ year, features: [r.feature], vertices: r.vertices }));
      return checkConsistency({ ...projectOf(), histories: [history('A', years)] }, CAL).inconsistencies.length;
    };
    expect(later(outer)).toBe(0);
    expect(later({ id: outer.id, points: outer.points })).toBeGreaterThan(0);
  });

  it('一周と記録された輪は知らせず、普通の輪と記録されたまま一周する輪と、記録どおりに一周しない輪だけを知らせる', () => {
    const kinds = (...specs: Spec[]) => detectTerritoryRingNotices(projectOf(...specs).histories, CAL).map((row) => row.kind);
    const around: Points = [[0, 60], [120, 60], [-120, 60]];
    expect(kinds({ id: 'r', points: [[0, 60]], side: 'north' })).toEqual([]);
    expect(kinds({ id: 'r', points: around, side: 'south' })).toEqual([]);
    expect(kinds({ id: 'r', points: around })).toEqual(['world-circling-ring']);
    expect(kinds({ id: 'r', points: box(0, 0, 10, 10), side: 'north' })).toEqual(['broken-territory-ring']);
  });

  it('一周と記録された輪の傷は、普通の輪の傷と同じ種類で知らせる', () => {
    const details = (points: Points, side?: PoleSide) =>
      detectTerritoryRingNotices(projectOf({ id: 'r', points, ...(side === undefined ? {} : { side }) }).histories, CAL)
        .map((row) => [row.kind, row.detail]);
    const crossed: Points = [[0, 60], [100, 60], [40, 70], [80, 50], [-120, 60]];
    const repeated: Points = [[0, 60], [120, 60], [120, 60], [-120, 60]];
    // 西の端の入り江が、隣の周の海岸線と交わる形。
    const overTurn: Points = [[0, 60], [100, 60], [-160, 60], [-60, 60], [40, 70], [-10, 50]];
    expect(details([[0, 0], [10, 10], [10, 0], [0, 10]])).toEqual([['broken-territory-ring', 'self-cross']]);
    for (const side of ['north', 'south'] as const) {
      expect(details(crossed, side)).toEqual([['broken-territory-ring', 'self-cross']]);
      expect(details(overTurn, side)).toEqual([['broken-territory-ring', 'self-cross']]);
      expect(details(repeated, side)).toEqual(details([[0, 0], [10, 0], [10, 0], [10, 10]]));
    }
  });

  it('ちょうど 180 度離れた 2 点の輪は、2 点の並びと経度の表記によらず、同じに検査を通る', () => {
    const hole: Spec = { id: 'h', points: box(80, 65, 100, 75), holeOf: 'r' };
    const outside: Spec = { id: 'h', points: box(80, 55, 100, 75), holeOf: 'r' };
    for (const points of [[[0, 50], [180, 70]], [[180, 70], [0, 50]], [[0, 50], [-180, 70]], [[-180, 70], [0, 50]]] as const) {
      const outer: Spec = { id: 'r', points, side: 'north' };
      expect(checkConsistency(projectOf(outer, hole), CAL).inconsistencies).toEqual([]);
      expect(violations(outer, outside)).toEqual([RING_VIOLATION.HoleCrossesParent]);
    }
  });

  it('記録どおりに一周しない輪は、1 度だけ知らせる', () => {
    const noticed = (...specs: Spec[]) =>
      detectTerritoryRingNotices(projectOf(...specs).histories, CAL)
        .filter((row) => row.kind === 'broken-territory-ring').map((row) => String(row.ringId));
    const notCircling = { points: box(0, 20, 10, 30), side: 'north' } as const;
    const [outer, sea] = NESTED as [Spec, Spec];
    // 領土の輪は壊れた輪として通知するため、親とも、中の穴とも、兄弟とも比較しない。
    const island: Spec = { id: 'x', ...notCircling, inHole: 'hole' };
    expect([violations(outer, sea, island), noticed(outer, sea, island)]).toEqual([[], ['x']]);
    const lake: Spec = { id: 'h', points: box(50, 50, 60, 60), holeOf: 'x' };
    const base: Spec = { id: 'x', ...notCircling };
    expect([violations(base, lake), noticed(base, lake)]).toEqual([[], ['x']]);
    // 穴は壊れた輪の通知に含まれないため、親に収まらない穴としてだけ報告する。
    const hole: Spec = { id: 'h', ...notCircling, holeOf: 'outer' };
    const sibling: Spec = { id: 'lake', points: box(5, 25, 15, 35), holeOf: 'outer' };
    const inner: Spec = { id: 'inner', points: box(50, 50, 60, 60), inHole: 'h' };
    expect([violations(outer, hole, sibling, inner), noticed(outer, hole, sibling, inner)])
      .toEqual([[RING_VIOLATION.HoleNotContained], []]);
  });
});
