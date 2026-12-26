// 合体（結合）の結果地物の、より新しい年の形（result-series.ts）の部品の境目。
// 変異検査で広い範囲の検査でも生き残った所を、部品を直接呼んで固定する。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes } from '../attributes';
import { createCoordinate } from '../coordinate';
import { aggregate, anchorOf, leafTile } from '../deletion/fixtures';
import { createLeafFeature, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing, RING_KIND, type Shape } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { COLOR } from './fixtures';
import {
  createLandReader,
  directDomainHistoriesOf,
  outlineKey,
  previewMergeResultSeries,
  previewIds,
  shapeKey,
  walkMergedLand,
  type TargetLand,
} from './result-series';

const calendar = getCalendar('gregorian');
const y = (year: number) => timePointYear(year);

function verticesOf(points: readonly (readonly [string, number, number])[]): Vertex[] {
  return points.map(([id, lon, lat]) => createVertex(asVertexId(id), createCoordinate(lon, lat)));
}

function leafWithShape(id: string, shape: Shape): LeafFeature {
  return createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 100), COLOR, shape);
}

function landOf(feature: LeafFeature, vertices: readonly Vertex[], key: string): TargetLand {
  return {
    featureId: feature.id,
    leaves: [{ feature, store: createVertexStore(vertices) }],
    childOnly: [],
    key,
  };
}

function history(id: string, records: readonly (readonly [number, LeafFeature | ReturnType<typeof aggregate>, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map(([start, feature, vertices], i) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(i)}`, [feature], vertices), y(start), null),
      ),
    },
  };
}

describe('shapeKey / outlineKey の向き', () => {
  it('輪の並びを逆向きに書いても、始点をずらしても同じ鍵になる', () => {
    const vertices = verticesOf([['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]]);
    const store = createVertexStore(vertices);
    const ids = vertices.map((v) => v.id);
    const forward = createShape([createTerritoryRing(asRingId('r1'), ids)]);
    const reversed = createShape([createTerritoryRing(asRingId('r2'), [...ids].reverse())]);
    const rotated = createShape([createTerritoryRing(asRingId('r3'), [ids[2]!, ids[3]!, ids[0]!, ids[1]!])]);
    expect(shapeKey(reversed, store)).toBe(shapeKey(forward, store));
    expect(shapeKey(rotated, store)).toBe(shapeKey(forward, store));
    expect(outlineKey(reversed, store)).toBe(outlineKey(forward, store));
  });
});

describe('walkMergedLand の輪の番号', () => {
  it('外周・穴・穴の中の飛び地の種類と親の指し先を保つ', () => {
    const vertices = verticesOf([
      ['a', 0, 0], ['b', 30, 0], ['c', 30, 30], ['d', 0, 30],
      ['e', 5, 5], ['f', 25, 5], ['g', 25, 25], ['h', 5, 25],
      ['i', 10, 10], ['j', 20, 10], ['k', 20, 20], ['l', 10, 20],
    ]);
    const id = (s: string): VertexId => asVertexId(s);
    const shape = createShape([
      createTerritoryRing(asRingId('outer'), [id('a'), id('b'), id('c'), id('d')]),
      createHoleRing(asRingId('hole'), [id('e'), id('f'), id('g'), id('h')], asRingId('outer')),
      createTerritoryRing(asRingId('enclave'), [id('i'), id('j'), id('k'), id('l')], asRingId('hole')),
    ]);
    const land = landOf(leafWithShape('A', shape), vertices, 'k1');
    const walked = walkMergedLand({
      times: [y(1900)],
      landsAt: () => [land],
      reusable: () => () => true,
      ids: previewIds,
    });
    expect(walked.kind).toBe('ok');
    if (walked.kind !== 'ok') return;
    const rings = walked.steps[0]!.land!.shape.rings;
    expect(rings.map((r) => r.kind)).toEqual([RING_KIND.Territory, RING_KIND.Hole, RING_KIND.Territory]);
    expect(rings[1]!.parentRingId).toBe(rings[0]!.id);
    expect(rings[2]!.parentRingId).toBe(rings[1]!.id);
    expect(new Set(rings.map((r) => r.id)).size).toBe(3);
  });

  it('前の年の輪の番号は、同じ種類で頂点を共有する輪にだけ引き継ぐ', () => {
    const before = verticesOf([['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 2, 2], ['e', 8, 2], ['f', 8, 8]]);
    const startShape = createShape([
      createTerritoryRing(asRingId('prev-outer'), [asVertexId('a'), asVertexId('b'), asVertexId('c')]),
      createHoleRing(asRingId('prev-hole'), [asVertexId('d'), asVertexId('e'), asVertexId('f')], asRingId('prev-outer')),
    ]);
    const nextVertices = verticesOf([['a', 0, 0], ['g', 1, 1], ['h', 2, 1], ['b', 10, 0], ['i', 20, 0], ['j', 20, 10]]);
    // 穴は前の外周とだけ頂点を共有し、外周は前の外周と頂点を共有する。
    const nextShape = createShape([
      createHoleRing(asRingId('next-hole'), [asVertexId('a'), asVertexId('g'), asVertexId('h')], asRingId('next-outer')),
      createTerritoryRing(asRingId('next-outer'), [asVertexId('b'), asVertexId('i'), asVertexId('j')]),
    ]);
    const prevLand: TargetLand = { featureId: asFeatureId('A'), leaves: [], childOnly: [], key: 'before' };
    const nextLand = landOf(leafWithShape('A', nextShape), nextVertices, 'after');
    const walked = walkMergedLand({
      times: [y(1900)],
      landsAt: () => [nextLand],
      reusable: () => () => true,
      start: { shape: startShape, vertices: before, remap: new Map(), lands: [prevLand] },
      ids: previewIds,
    });
    expect(walked.kind).toBe('ok');
    if (walked.kind !== 'ok') return;
    const rings = walked.steps[0]!.land!.shape.rings;
    expect(rings[1]!.id).toBe(asRingId('prev-outer'));
    expect(rings[0]!.id).not.toBe(asRingId('prev-outer'));
    expect(rings[0]!.id).not.toBe(asRingId('prev-hole'));
    expect(rings[0]!.parentRingId).toBe(rings[1]!.id);
  });

  it('頂点の付け替えが無い和では、付け替えを出さない', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    const b = leafTile('B', 20, 0, 10, 10);
    const lands = [
      landOf(a.feature as LeafFeature, a.vertices, 'ka'),
      landOf(b.feature as LeafFeature, b.vertices, 'kb'),
    ];
    const walked = walkMergedLand({
      times: [y(1900)],
      landsAt: () => lands,
      reusable: () => () => true,
      ids: previewIds,
    });
    expect(walked.kind).toBe('ok');
    if (walked.kind !== 'ok') return;
    expect(walked.steps).toHaveLength(1);
    expect(walked.remaps).toEqual([]);
  });
});

describe('directDomainHistoriesOf', () => {
  it('自分の記録が直轄領で、その上位領域を指す歴史だけを返す', () => {
    const direct = leafTile('D', 0, 0, 10, 10).feature as LeafFeature;
    const directFeature: LeafFeature = { ...direct, parentId: asFeatureId('P'), directDomain: true };
    const ordinary = leafTile('X', 20, 0, 10, 10, 'P');
    const otherDirect = leafTile('E', 40, 0, 10, 10).feature as LeafFeature;
    const histories: FeatureHistory[] = [
      history('D', [[1800, directFeature, leafTile('D', 0, 0, 10, 10).vertices]]),
      {
        featureId: asFeatureId('X'),
        series: {
          entries: [
            createAnchorEntry(
              anchorOf('anc-X-0', [ordinary.feature, { ...otherDirect, parentId: asFeatureId('P'), directDomain: true }], ordinary.vertices),
              y(1800),
              null,
            ),
          ],
        },
      },
    ];
    expect(directDomainHistoriesOf(histories, asFeatureId('P')).map((h) => String(h.featureId))).toEqual(['D']);
  });
});

describe('createLandReader', () => {
  it('集約地物の土地は直轄領だけを数え、ふつうの下位領域は仮の土地に回す', () => {
    const child = leafTile('C', 0, 0, 10, 10, 'P');
    const histories = [
      history('P', [[1800, aggregate('P'), []]]),
      history('C', [[1800, child.feature as LeafFeature, child.vertices]]),
    ];
    const land = createLandReader(histories, calendar, true)(asFeatureId('P'), y(1900));
    expect(land.leaves).toEqual([]);
    expect(land.childOnly.map((l) => String(l.feature.id))).toEqual(['C']);
  });

  it('直轄領でなくなった記録は、集約地物の土地に数えない', () => {
    const drawn = leafTile('D', 0, 0, 10, 10);
    const direct: LeafFeature = { ...(drawn.feature as LeafFeature), parentId: asFeatureId('P'), directDomain: true };
    const ordinary = leafTile('D', 0, 0, 10, 10, 'P');
    const histories = [
      history('P', [[1800, aggregate('P'), []]]),
      history('D', [
        [1800, direct, drawn.vertices],
        [1850, ordinary.feature as LeafFeature, ordinary.vertices],
      ]),
    ];
    const land = createLandReader(histories, calendar, true)(asFeatureId('P'), y(1900));
    expect(land.leaves).toEqual([]);
  });

  it('下位領域が集約地物だけなら、仮の土地は無い', () => {
    const histories = [
      history('P', [[1800, aggregate('P'), []]]),
      history('Q', [[1800, aggregate('Q', 'P'), []]]),
    ];
    const land = createLandReader(histories, calendar, true)(asFeatureId('P'), y(1900));
    expect(land.leaves).toEqual([]);
    expect(land.childOnly).toEqual([]);
  });
});

describe('previewMergeResultSeries', () => {
  it('集約地物の記録が合体した年より古い錨だけでも、下位領域の形の変化を引き継ぐ', () => {
    // 合体した年（1867 年）に P の下位領域は居ない。C は 1880 年に P の下に現れ、
    // A が終わる 1880 年からは C の形が結果地物の仮の形になる。C の形は 1900 年に
    // 変わる。P 自身の錨は 1800 年の 1 本だけ。
    const a = leafTile('A', 0, 0, 10, 10);
    const cBefore = leafTile('C', 20, 0, 10, 10, 'P');
    const cAfter = leafTile('C', 20, 0, 5, 10, 'P');
    const histories: FeatureHistory[] = [
      {
        featureId: asFeatureId('A'),
        series: { entries: [createAnchorEntry(anchorOf('anc-A-0', [a.feature], a.vertices), y(1800), y(1880))] },
      },
      history('P', [[1800, aggregate('P'), []]]),
      history('C', [
        [1880, cBefore.feature as LeafFeature, cBefore.vertices],
        [1900, cAfter.feature as LeafFeature, cAfter.vertices],
      ]),
    ];
    const plan = previewMergeResultSeries(histories, [asFeatureId('A'), asFeatureId('P')], y(1867), calendar);
    expect(plan?.kind).toBe('ok');
    if (plan?.kind !== 'ok') return;
    expect(plan.steps.map((s) => s.at)).toEqual([y(1880), y(1900)]);
  });
});
