// 頂点の削除を、同じ地物のより新しい年の歴史の錨へ引き継ぐ部品（B654。技術方針 §6.22）。
// 画面の束ねを通した検査は `src/ui/consistency-binding.delete-reaches-later.test.tsx`。
import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry, type AnchorSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, createLineFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { deleteVertices } from './edit-ops';
import { carryVertexDeleteIntoLaterAnchors, deletedVertexCarries, type DeletedVertexCarry } from './vertex-delete-carry';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const T = timePointYear(1100);
const A = asFeatureId('A');

const verts = (pairs: ReadonlyArray<readonly [string, number, number]>): Vertex[] =>
  pairs.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));
const ids = (list: readonly string[]) => list.map(asVertexId);
const outer = (list: readonly string[]): Ring => createTerritoryRing(asRingId('r-out'), ids(list));
const hole = (id: string, list: readonly string[]): Ring => createHoleRing(asRingId(id), ids(list), asRingId('r-out'));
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

/** 系列の錨ごとの、地物 A の輪（線）の頂点 id の並び。 */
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

/** 地物 A の系列 1 本だけの履歴に引き継ぎを当てた系列（変わらなければ同じ参照）。 */
function applyVertexDeleteCarry(s: AnchorSeries, carries: readonly DeletedVertexCarry[]): AnchorSeries {
  const histories = [{ featureId: A, series: s }];
  const after = carryVertexDeleteIntoLaterAnchors(histories, A, T, carries, calendar);
  return after === histories ? s : after[0]!.series;
}

describe('deleteVertices（頂点を順に削除する 1 本）', () => {
  it('削除のたびに結果の地物から輪を引き直し、実際に削除した頂点と、外した輪・消えた輪を返す', () => {
    const feature = leaf([outer(['a0', 'a1', 'a2', 'a3']), hole('r-h', ['h0', 'h1', 'h2'])]);
    const result = deleteVertices(feature, ids(['a2', 'ghost', 'h1']));
    expect(result.kind).toBe('feature');
    expect(result.steps).toEqual([
      { vertexId: asVertexId('a2'), ringId: asRingId('r-out'), removedRingIds: [] },
      { vertexId: asVertexId('h1'), ringId: asRingId('r-h'), removedRingIds: [asRingId('r-h')] },
    ]);
    if (result.kind === 'feature' && result.feature.kind === 'leaf') {
      expect(result.feature.shape.rings.map((r) => r.vertexIds.join(' '))).toEqual(['a0 a1 a3']);
    }
  });

  it('形が成り立たなくなったら、そこで止めて地物ごとの削除を返す', () => {
    const result = deleteVertices(line(['l0', 'l1', 'l2']), ids(['l0', 'l1', 'l2']));
    expect(result.kind).toBe('delete-feature');
    expect(result.steps.map((s) => String(s.vertexId))).toEqual(['l0', 'l1']);
  });
});

describe('deletedVertexCarries（引き継ぎの材料）', () => {
  it('削除した頂点ごとに、T の直前の座標と外した輪を持つ', () => {
    expect(carriesOf(square, ['a2'], SQUARE)).toEqual([
      { id: asVertexId('a2'), before: { lon: 20, lat: 20 }, ringId: asRingId('r-out'), removedRingIds: [] },
    ]);
  });

  it('形が無くなる削除は引き継がない（材料が空）', () => {
    const triangle = leaf([outer(['a0', 'a1', 'a2'])]);
    expect(carriesOf(triangle, ['a2'], SQUARE)).toEqual([]);
  });
});

describe('carryVertexDeleteIntoLaterAnchors（より新しい年の歴史の錨から外す）', () => {
  const carries = carriesOf(square, ['a2'], SQUARE);

  it('T より新しい年の錨が無ければ、同じ系列をそのまま返す', () => {
    const s = series([{ year: 1000, features: [square], vertices: SQUARE }]);
    expect(applyVertexDeleteCarry(s, carries)).toBe(s);
  });

  it('T 以前の錨は変えず、T より新しい年の錨から頂点と体を外す。錨の開始と id は変えない', () => {
    const s = series([
      { year: 1000, features: [square], vertices: SQUARE },
      { year: 1100, features: [square], vertices: SQUARE },
      { year: 1300, features: [square], vertices: SQUARE },
    ]);
    const after = applyVertexDeleteCarry(s, carries);
    expect(listsOf(after)).toEqual(['1000: a0 a1 a2 a3', '1100: a0 a1 a2 a3', '1300: a0 a1 a3']);
    expect(after.entries[0]).toBe(s.entries[0]);
    expect(after.entries[1]).toBe(s.entries[1]);
    expect(after.entries[2]!.anchor.id).toBe(s.entries[2]!.anchor.id);
    expect(after.entries[2]!.start).toBe(s.entries[2]!.start);
    expect(getVertex(after.entries[2]!.anchor.snapshot.vertices, asVertexId('a2'))).toBeUndefined();
  });

  it('頂点を引いていない錨は飛ばして、その先の錨には反映する', () => {
    const triangle = leaf([outer(['a0', 'a1', 'a3'])]);
    const s = series([
      { year: 1000, features: [square], vertices: SQUARE },
      { year: 1300, features: [triangle], vertices: [SQUARE[0]!, SQUARE[1]!, SQUARE[3]!] },
      { year: 1500, features: [square], vertices: SQUARE },
    ]);
    const after = applyVertexDeleteCarry(s, carries);
    expect(listsOf(after)).toEqual(['1000: a0 a1 a2 a3', '1300: a0 a1 a3', '1500: a0 a1 a3']);
    expect(after.entries[1]).toBe(s.entries[1]);
  });

  it('頂点を別の位置に持つ錨で止まり、その先で元の位置に戻った錨にも反映しない', () => {
    const moved = verts([['a0', 0, 0], ['a1', 20, 0], ['a2', 30, 30], ['a3', 0, 20]]);
    const s = series([
      { year: 1000, features: [square], vertices: SQUARE },
      { year: 1300, features: [square], vertices: SQUARE },
      { year: 1500, features: [square], vertices: moved },
      { year: 1800, features: [square], vertices: SQUARE },
    ]);
    const after = applyVertexDeleteCarry(s, carries);
    expect(listsOf(after)).toEqual(['1000: a0 a1 a2 a3', '1300: a0 a1 a3', '1500: a0 a1 a2 a3', '1800: a0 a1 a2 a3']);
    expect(after.entries[2]).toBe(s.entries[2]);
    expect(after.entries[3]).toBe(s.entries[3]);
  });

  it('外すと地物が成り立たなくなる錨で止まり、その先の錨にも反映しない', () => {
    const triangle = leaf([outer(['a0', 'a1', 'a2'])]);
    const s = series([
      { year: 1000, features: [square], vertices: SQUARE },
      { year: 1300, features: [triangle], vertices: SQUARE.slice(0, 3) },
      { year: 1500, features: [square], vertices: SQUARE },
    ]);
    expect(applyVertexDeleteCarry(s, carries)).toBe(s);
  });

  it('T では消えなかった輪が消える錨には反映しない（穴が、より新しい年に三角になっている）', () => {
    const V = verts([
      ['a0', 0, 0], ['a1', 40, 0], ['a2', 40, 40], ['a3', 0, 40],
      ['h0', 5, 5], ['h1', 5, 15], ['h2', 15, 15], ['h3', 15, 5],
    ]);
    const quadHole = leaf([outer(['a0', 'a1', 'a2', 'a3']), hole('r-h', ['h0', 'h1', 'h2', 'h3'])]);
    const triHole = leaf([outer(['a0', 'a1', 'a2', 'a3']), hole('r-h', ['h0', 'h1', 'h2'])]);
    const s = series([
      { year: 1000, features: [quadHole], vertices: V },
      { year: 1300, features: [triHole], vertices: V.slice(0, 7) },
    ]);
    expect(applyVertexDeleteCarry(s, carriesOf(quadHole, ['h2'], V))).toBe(s);
  });

  it('T で外した輪からだけ外す（同じ頂点を引く別の輪は変えない）', () => {
    // T では外周から a2 を外した。1300 年の記録では、外周は a2 を引かず、飛び地だけが a2 を引いている。
    const V = verts([['a0', 0, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20], ['e1', 30, 20], ['e2', 30, 30], ['e3', 20, 30]]);
    const later = leaf([
      outer(['a0', 'a1', 'a3']),
      createTerritoryRing(asRingId('r-ex'), ids(['a2', 'e1', 'e2', 'e3'])),
    ]);
    const s = series([
      { year: 1000, features: [square], vertices: SQUARE },
      { year: 1300, features: [later], vertices: V },
    ]);
    expect(applyVertexDeleteCarry(s, carries)).toBe(s);
  });

  it('同じ写しのほかの地物が引いている頂点の体は残す', () => {
    const sibling = leaf([createTerritoryRing(asRingId('r-b'), ids(['a2', 'b1', 'b2']))], 'B');
    const all = [...SQUARE, ...verts([['b1', 30, 20], ['b2', 30, 30]])];
    const s = series([
      { year: 1000, features: [square, sibling], vertices: all },
      { year: 1300, features: [square, sibling], vertices: all },
    ]);
    const after = applyVertexDeleteCarry(s, carries);
    expect(listsOf(after)).toEqual(['1000: a0 a1 a2 a3', '1300: a0 a1 a3']);
    const snapshot = after.entries[1]!.anchor.snapshot;
    expect(getVertex(snapshot.vertices, asVertexId('a2'))).toBeDefined();
    expect(snapshot.features[1]).toBe(sibling);
  });

  it('同じ頂点を外周と穴の両方が引く面情報は、見ている年と同じに、両方の輪から外す', () => {
    const V = verts([
      ['a0', 0, 0], ['s', 20, 0], ['a2', 40, 0], ['a3', 40, 40], ['a4', 0, 40],
      ['h1', 30, 10], ['h2', 20, 20], ['h3', 10, 10],
    ]);
    const touching = leaf([outer(['a0', 's', 'a2', 'a3', 'a4']), hole('r-h', ['s', 'h1', 'h2', 'h3'])]);
    const s = series([
      { year: 1000, features: [touching], vertices: V },
      { year: 1300, features: [touching], vertices: V },
    ]);
    // 画面の計画は、地物が頂点を引く順（外周、穴）に 2 回削除する。
    const carries = carriesOf(touching, ['s', 's'], V);
    expect(carries.map((c) => String(c.ringId))).toEqual(['r-out', 'r-h']);
    expect(listsOf(applyVertexDeleteCarry(s, carries))).toEqual([
      '1000: a0 s a2 a3 a4 / s h1 h2 h3',
      '1300: a0 a2 a3 a4 / h1 h2 h3',
    ]);
  });

  it('飛び地（穴の中の領土リング）の頂点も外す', () => {
    const V = verts([
      ['a0', 0, 0], ['a1', 40, 0], ['a2', 40, 40], ['a3', 0, 40],
      ['h0', 5, 5], ['h1', 5, 35], ['h2', 35, 35], ['h3', 35, 5],
      ['e0', 10, 10], ['e1', 30, 10], ['e2', 30, 30], ['e3', 10, 30],
    ]);
    const withEnclave = leaf([
      outer(['a0', 'a1', 'a2', 'a3']),
      hole('r-h', ['h0', 'h1', 'h2', 'h3']),
      createTerritoryRing(asRingId('r-e'), ids(['e0', 'e1', 'e2', 'e3']), asRingId('r-h')),
    ]);
    const s = series([
      { year: 1000, features: [withEnclave], vertices: V },
      { year: 1300, features: [withEnclave], vertices: V },
    ]);
    expect(listsOf(applyVertexDeleteCarry(s, carriesOf(withEnclave, ['e2'], V)))).toEqual([
      '1000: a0 a1 a2 a3 / h0 h1 h2 h3 / e0 e1 e2 e3',
      '1300: a0 a1 a2 a3 / h0 h1 h2 h3 / e0 e1 e3',
    ]);
  });

  it('線情報の端の頂点も外す', () => {
    const LINE = verts([['l0', 0, 0], ['l1', 10, 0], ['l2', 20, 5]]);
    const l = line(['l0', 'l1', 'l2']);
    const s = series([
      { year: 1000, features: [l], vertices: LINE },
      { year: 1300, features: [l], vertices: LINE },
    ]);
    expect(listsOf(applyVertexDeleteCarry(s, carriesOf(l, ['l2'], LINE)))).toEqual([
      '1000: l0 l1 l2',
      '1300: l0 l1',
    ]);
  });
});

describe('止まる年は頂点ごとに決まる', () => {
  it('2 つの頂点を削除して、片方だけが 1500 年に動いているなら、もう片方は 1500 年の錨からも外す', () => {
    const a1Moved = verts([['a0', 0, 0], ['a1', 25, -5], ['a2', 20, 20], ['a3', 0, 20], ['a4', -5, 10]]);
    const V = verts([['a0', 0, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20], ['a4', -5, 10]]);
    const five = leaf([outer(['a0', 'a1', 'a2', 'a3', 'a4'])]);
    const s = series([
      { year: 1000, features: [five], vertices: V },
      { year: 1300, features: [five], vertices: V },
      { year: 1500, features: [five], vertices: a1Moved },
    ]);
    expect(listsOf(applyVertexDeleteCarry(s, carriesOf(five, ['a1', 'a2'], V)))).toEqual([
      '1000: a0 a1 a2 a3 a4',
      '1300: a0 a3 a4',
      '1500: a0 a1 a3 a4',
    ]);
  });
});

describe('外すと新しい T 字ができる錨で止まる', () => {
  // A の辺 a0–a1 の途中の m。B は 1300 年から m の点を角に持つ（同じ頂点を引く形と、別の頂点を同じ点に持つ形）。
  const V = verts([['a0', 0, 0], ['m', 10, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
  const withMid = leaf([outer(['a0', 'm', 'a1', 'a2', 'a3'])]);
  const own = series([
    { year: 1000, features: [withMid], vertices: V },
    { year: 1200, features: [withMid], vertices: V },
    { year: 1300, features: [withMid], vertices: V },
  ]);
  const B = asFeatureId('B');

  for (const [label, corner] of [['同じ頂点を引く隣', 'm'], ['同じ点に別の頂点を持つ隣', 'bm']] as const) {
    it(`${label}: 隣の居ない 1200 年の錨からは外し、隣が角を持つ 1300 年の錨には残す`, () => {
      const neighbour = leaf([createTerritoryRing(asRingId('r-b'), ids([corner, 'b1', 'b2']))], 'B');
      const histories = [
        { featureId: A, series: own },
        {
          featureId: B,
          series: {
            entries: [
              createAnchorEntry(
                createAnchor(asAnchorId('b-1300'), {
                  features: [neighbour],
                  vertices: createVertexStore(verts([[corner, 10, 0], ['b1', 5, -10], ['b2', 15, -10]])),
                }),
                timePointYear(1300),
              ),
            ],
          },
        },
      ];
      const after = carryVertexDeleteIntoLaterAnchors(histories, A, T, carriesOf(withMid, ['m'], V), calendar);
      expect(listsOf(after[0]!.series)).toEqual(['1000: a0 m a1 a2 a3', '1200: a0 a1 a2 a3', '1300: a0 m a1 a2 a3']);
      expect(after[0]!.series.entries[2]).toBe(own.entries[2]);
      expect(after[1]).toBe(histories[1]);
    });
  }
});
