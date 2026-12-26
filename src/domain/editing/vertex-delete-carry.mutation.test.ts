// vertex-delete-carry.ts の変異検査で、既存の検査では落ちなかった判定を固定する。
import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry, type AnchorSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, createLineFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing, type Ring } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { carryVertexDeleteIntoLaterAnchors, deletedVertexCarries, type DeletedCarry } from './vertex-delete-carry';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const T = timePointYear(1100);
const A = asFeatureId('A');
const B = asFeatureId('B');

const verts = (pairs: ReadonlyArray<readonly [string, number, number]>): Vertex[] =>
  pairs.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));
const ids = (list: readonly string[]) => list.map(asVertexId);
const outer = (list: readonly string[]): Ring => createTerritoryRing(asRingId('r-out'), ids(list));
const leaf = (rings: readonly Ring[], id = 'A'): Feature =>
  createLeafFeature(asFeatureId(id), createBasicAttributes(`${id}の名`, 0, 9999), COLOR, createShape(rings));
const line = (list: readonly string[]): Feature =>
  createLineFeature(A, createBasicAttributes('線', 0, 9999), COLOR, ids(list));

interface EntrySpec {
  readonly year: number;
  readonly features: readonly Feature[];
  readonly vertices: readonly Vertex[];
}
const series = (entries: readonly EntrySpec[]): AnchorSeries => ({
  entries: entries.map((e) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`a-${String(e.year)}`), { features: e.features, vertices: createVertexStore(e.vertices) }),
      timePointYear(e.year),
    ),
  ),
});

function listsOf(s: AnchorSeries): string[] {
  return s.entries.map((e) => {
    const f = e.anchor.snapshot.features.find((x) => x.id === A);
    if (f === undefined) return `${String(e.start.year)}: 居ない`;
    const lists = f.kind === 'leaf' ? f.shape.rings.map((r) => r.vertexIds) : f.kind === 'line' ? [f.vertexIds] : [];
    return `${String(e.start.year)}: ${lists.map((l) => l.join(' ')).join(' / ')}`;
  });
}

const SQUARE = verts([['a0', 0, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
const square = leaf([outer(['a0', 'a1', 'a2', 'a3'])]);
const carriesOf = (feature: Feature, deleted: readonly string[], store: readonly Vertex[]) =>
  deletedVertexCarries(feature, ids(deleted), createVertexStore(store));

function applyVertexDeleteCarry(s: AnchorSeries, carries: readonly DeletedCarry[]): AnchorSeries {
  const histories = [{ featureId: A, series: s }];
  const after = carryVertexDeleteIntoLaterAnchors(histories, A, T, carries, calendar);
  return after === histories ? s : after[0]!.series;
}

describe('vertex-delete-carry の変異検査で足した検査', () => {
  it('線情報の材料には ringId の欄そのものが無い', () => {
    const LINE = verts([['l0', 0, 0], ['l1', 10, 0], ['l2', 20, 5]]);
    const carries = carriesOf(line(['l0', 'l1', 'l2']), ['l2'], LINE);
    expect(carries).toHaveLength(1);
    expect(carries[0]).not.toHaveProperty('ringId');
  });

  it('ほかの地物が引いていて体の落ちないときは、頂点の置き場そのものを変えない', () => {
    const sibling = leaf([createTerritoryRing(asRingId('r-b'), ids(['a2', 'b1', 'b2']))], 'B');
    const all = [...SQUARE, ...verts([['b1', 30, 20], ['b2', 30, 30]])];
    const s = series([
      { year: 1000, features: [square, sibling], vertices: all },
      { year: 1300, features: [square, sibling], vertices: all },
    ]);
    const after = applyVertexDeleteCarry(s, carriesOf(square, ['a2'], SQUARE));
    expect(listsOf(after)).toEqual(['1000: a0 a1 a2 a3', '1300: a0 a1 a3']);
    expect(after.entries[1]!.anchor.snapshot.vertices).toBe(s.entries[1]!.anchor.snapshot.vertices);
    expect(getVertex(after.entries[1]!.anchor.snapshot.vertices, asVertexId('a2'))).toBeDefined();
  });

  it('地物が履歴に無い・材料が空のときは、履歴をそのまま返す', () => {
    const s = series([{ year: 1300, features: [square], vertices: SQUARE }]);
    const histories = [{ featureId: A, series: s }];
    const carries = carriesOf(square, ['a2'], SQUARE);
    expect(carryVertexDeleteIntoLaterAnchors(histories, asFeatureId('Z'), T, carries, calendar)).toBe(histories);
    expect(carryVertexDeleteIntoLaterAnchors(histories, A, T, [], calendar)).toBe(histories);
  });

  it('系列の最初の錨が T より新しい年でも、その錨から外す', () => {
    const s = series([{ year: 1300, features: [square], vertices: SQUARE }]);
    expect(listsOf(applyVertexDeleteCarry(s, carriesOf(square, ['a2'], SQUARE)))).toEqual(['1300: a0 a1 a3']);
  });

  it('同じ写しにほかの面情報が居ても、新しい T 字ができる錨では止まる', () => {
    const V = verts([['a0', 0, 0], ['m', 10, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
    const withMid = leaf([outer(['a0', 'm', 'a1', 'a2', 'a3'])]);
    const neighbour = leaf([createTerritoryRing(asRingId('r-b'), ids(['bm', 'b1', 'b2']))], 'B');
    const neighbourVerts = verts([['bm', 10, 0], ['b1', 5, -10], ['b2', 15, -10]]);
    const own = series([
      { year: 1000, features: [withMid], vertices: V },
      { year: 1300, features: [withMid, neighbour], vertices: [...V, ...neighbourVerts] },
    ]);
    const histories = [
      { featureId: A, series: own },
      {
        featureId: B,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('b-1300'), { features: [neighbour], vertices: createVertexStore(neighbourVerts) }),
              timePointYear(1300),
            ),
          ],
        },
      },
    ];
    const after = carryVertexDeleteIntoLaterAnchors(histories, A, T, carriesOf(withMid, ['m'], V), calendar);
    expect(listsOf(after[0]!.series)).toEqual(['1000: a0 m a1 a2 a3', '1300: a0 m a1 a2 a3']);
    expect(after[0]!.series.entries[1]).toBe(own.entries[1]);
  });

  it('2 つの頂点をまとめて外すと T 字ができないときは、片方だけでは T 字ができても両方外す', () => {
    // m だけ外すと辺 a0–a1 の途中に隣の角 p が乗る。m と a1 を両方外すと辺 a0–a2 は p を通らない。
    const V = verts([['a0', 0, 0], ['m', 5, 5], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
    const bent = leaf([outer(['a0', 'm', 'a1', 'a2', 'a3'])]);
    const neighbour = leaf([createTerritoryRing(asRingId('r-b'), ids(['p', 'b1', 'b2']))], 'B');
    const neighbourVerts = verts([['p', 10, 0], ['b1', 5, -10], ['b2', 15, -10]]);
    const own = series([
      { year: 1000, features: [bent], vertices: V },
      { year: 1300, features: [bent], vertices: V },
    ]);
    const histories = [
      { featureId: A, series: own },
      {
        featureId: B,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('b-1300'), { features: [neighbour], vertices: createVertexStore(neighbourVerts) }),
              timePointYear(1300),
            ),
          ],
        },
      },
    ];
    const after = carryVertexDeleteIntoLaterAnchors(histories, A, T, carriesOf(bent, ['m', 'a1'], V), calendar);
    expect(listsOf(after[0]!.series)).toEqual(['1000: a0 m a1 a2 a3', '1300: a0 a2 a3']);
  });

  it('T 字で止まった頂点は、隣が居なくなった後の錨にも反映しない', () => {
    const V = verts([['a0', 0, 0], ['m', 10, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
    const withMid = leaf([outer(['a0', 'm', 'a1', 'a2', 'a3'])]);
    const neighbour = leaf([createTerritoryRing(asRingId('r-b'), ids(['bm', 'b1', 'b2']))], 'B');
    const own = series([
      { year: 1000, features: [withMid], vertices: V },
      { year: 1300, features: [withMid], vertices: V },
      { year: 1500, features: [withMid], vertices: V },
    ]);
    const histories = [
      { featureId: A, series: own },
      {
        featureId: B,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('b-1300'), {
                features: [neighbour],
                vertices: createVertexStore(verts([['bm', 10, 0], ['b1', 5, -10], ['b2', 15, -10]])),
              }),
              timePointYear(1300),
            ),
            createAnchorEntry(
              createAnchor(asAnchorId('b-1500'), {
                features: [neighbour],
                vertices: createVertexStore(verts([['bm', 10, -30], ['b1', 5, -40], ['b2', 15, -40]])),
              }),
              timePointYear(1500),
            ),
          ],
        },
      },
    ];
    const after = carryVertexDeleteIntoLaterAnchors(histories, A, T, carriesOf(withMid, ['m'], V), calendar);
    expect(listsOf(after[0]!.series)).toEqual([
      '1000: a0 m a1 a2 a3',
      '1300: a0 m a1 a2 a3',
      '1500: a0 m a1 a2 a3',
    ]);
  });
});
