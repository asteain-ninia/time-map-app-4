// 頂点の削除を、同じ地物のより新しい年の歴史の錨へ引き継ぐ処理（B654。技術方針 §6.22）。UI の
// バインディングを通したテストは `src/ui/consistency-binding.delete-reaches-later.test.tsx`。
import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry, type AnchorSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createLeafFeature, createLineFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { deleteVertices } from './edit-ops';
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
const hole = (id: string, list: readonly string[]): Ring => createHoleRing(asRingId(id), ids(list), asRingId('r-out'));
const leaf = (rings: readonly Ring[], id = 'A'): Feature =>
  createLeafFeature(asFeatureId(id), createBasicAttributes(`${id}の名`, 0, 9999), COLOR, createShape(rings));
const line = (list: readonly string[]): Feature =>
  createLineFeature(A, createBasicAttributes('線', 0, 9999), pointLineColorOf(COLOR), ids(list));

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

/** 地物 A の系列 1 本だけの履歴に引き継ぎを適用した系列（変わらなければ同じ参照）。 */
function applyVertexDeleteCarry(s: AnchorSeries, carries: readonly DeletedCarry[]): AnchorSeries {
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
    if (result.kind === 'feature') expect(result.feature.kind).toBe('leaf');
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
    expect(carriesOf(square, ['a2'], SQUARE)).toMatchObject([
      { id: asVertexId('a2'), before: { lon: 20, lat: 20 }, ring: { id: asRingId('r-out'), stillCiting: new Set() } },
    ]);
  });

  it('形が無くなる削除は引き継がない（材料が空）', () => {
    const triangle = leaf([outer(['a0', 'a1', 'a2'])]);
    expect(carriesOf(triangle, ['a2'], SQUARE)).toEqual([]);
  });
});

describe('輪がなくなる削除の材料（B670）', () => {
  it('なくなった輪は、頂点ごとの材料にせず、輪 1 つの材料にまとめる。中の輪も一緒に消えたことを持つ', () => {
    const bodies = verts([['h0', 1, 1], ['h1', 1, 9], ['h2', 9, 9], ['n0', 2, 6], ['n1', 3, 8], ['n2', 5, 8], ['n3', 4, 6]]);
    const feature = leaf([
      outer(['a0', 'a1', 'a2', 'a3']),
      createTerritoryRing(asRingId('r-n'), ids(['n0', 'n1', 'n2', 'n3']), asRingId('r-h')),
      hole('r-h', ['h0', 'h1', 'h2']),
    ]);
    // 中の飛び地の n0 だけを先に外し、その後で穴がなくなる。
    expect(carriesOf(feature, ['a2', 'n0', 'h0', 'h1'], [...SQUARE, ...bodies])).toMatchObject([
      { id: asVertexId('a2'), before: { lon: 20, lat: 20 }, ring: { id: asRingId('r-out') } },
      {
        vanished: { id: asRingId('r-h') },
        before: new Map([
          [asRingId('r-n'), { points: bodies.slice(3).map((v) => ({ id: v.id, coordinate: v.coordinate })) }],
          [asRingId('r-h'), { points: bodies.slice(0, 3).map((v) => ({ id: v.id, coordinate: v.coordinate })) }],
        ]),
      },
    ]);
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
    // T では外周から a2 を外した。1300 年の記録では、外周は a2 を参照せず、飛び地だけが a2 を
    // 参照している。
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

  describe('T で外した輪が頂点を引いていない錨では、同じ土地を囲む輪から外す（B684）', () => {
    const ring = (id: string, list: readonly string[]): Ring => createTerritoryRing(asRingId(id), ids(list));
    const V = [...SQUARE, ...verts([['b0', 8, 0], ['b3', 8, 20], ['c0', 12, 0], ['c3', 12, 20]])];
    const WEST = ['a0', 'b0', 'b3', 'a3'];
    const EAST = ['c0', 'a1', 'a2', 'c3'];
    const later = (features: Feature): AnchorSeries => series([{ year: 1300, features: [features], vertices: V }]);

    it('T で 2 つに分かれている土地の、新しい id の片の角を、分かれていない錨の輪からも外す', () => {
      const split = leaf([ring('r-out', EAST), ring('r-new', WEST)]);
      expect(listsOf(applyVertexDeleteCarry(later(square), carriesOf(split, ['a0'], V)))).toEqual(['1300: a1 a2 a3']);
    });

    it('T の分かれていない土地の角を、2 つに分かれている錨の、その角を持つ片からも外す', () => {
      const split = leaf([ring('r-out', EAST), ring('r-new', WEST)]);
      expect(listsOf(applyVertexDeleteCarry(later(split), carriesOf(square, ['a0'], V)))).toEqual(['1300: c0 a1 a2 c3 / b0 b3 a3']);
    });

    it('穴の片の角も同じ。同じ頂点を引く外周は変えない', () => {
      const all = [...verts([['o0', -5, -5], ['o1', 25, -5], ['o2', 25, 25], ['o3', -5, 25]]), ...V];
      const frame = outer(['o0', 'o1', 'o2', 'o3']);
      const split = leaf([frame, hole('r-h', EAST), hole('r-new', WEST)]);
      const whole = leaf([outer(['o0', 'a0', 'o1', 'o2', 'o3']), hole('r-h', ['a0', 'a1', 'a2', 'a3'])]);
      const s = series([{ year: 1300, features: [whole], vertices: all }]);
      expect(listsOf(applyVertexDeleteCarry(s, carriesOf(split, ['a0'], all)))).toEqual(['1300: o0 a0 o1 o2 o3 / a1 a2 a3']);
    });

    it('角を共有するだけで別の土地を囲む輪からは外さない', () => {
      // T の土地は南半分、1300 年の土地は北半分で、境の両端 m1・m3 だけが同じ頂点である。
      const halves = [...SQUARE, ...verts([['m1', 20, 10], ['m3', 0, 10]])];
      const south = leaf([ring('r-south', ['a0', 'a1', 'm1', 'm3'])]);
      const s = series([{ year: 1300, features: [leaf([ring('r-north', ['m3', 'm1', 'a2', 'a3'])])], vertices: halves }]);
      expect(applyVertexDeleteCarry(s, carriesOf(south, ['m1'], halves))).toBe(s);
    });

    it('T の削除の後もその頂点を引いている輪からは、囲む土地が重なっていても外さない', () => {
      // T では 2 つの片が a1 で接していて、新しい id の片からだけ a1 を外す。1300 年の輪は、a1 を参照したままの片と
      // 同じ id。
      const all = [...SQUARE, ...verts([['d1', 20, -20], ['d2', 40, -20], ['d3', 40, 0]])];
      const touching = leaf([ring('r-new', ['a0', 'a1', 'a2', 'a3']), ring('r-out', ['a1', 'd1', 'd2', 'd3'])]);
      const s = series([{ year: 1300, features: [leaf([ring('r-out', ['a0', 'a1', 'd1', 'd2', 'd3', 'a2', 'a3'])])], vertices: all }]);
      expect(applyVertexDeleteCarry(s, carriesOf(touching, ['a1'], all))).toBe(s);
    });

    it('なくなった片は、id が違っても写しのままなら外し、同じ土地を囲む描き直した輪で止まる（B670）', () => {
      const split = leaf([ring('r-out', EAST), ring('r-new', WEST)]);
      const again = leaf([ring('r-out', EAST), ring('r-1300', WEST)]);
      const redrawn = leaf([ring('r-out', EAST), ring('r-1500', ['a0', 'b0', 'a3'])]);
      const s = series([
        { year: 1300, features: [again], vertices: V },
        { year: 1500, features: [redrawn], vertices: V },
        { year: 1800, features: [again], vertices: V },
      ]);
      expect(listsOf(applyVertexDeleteCarry(s, carriesOf(split, WEST, V)))).toEqual([
        '1300: c0 a1 a2 c3', '1500: c0 a1 a2 c3 / a0 b0 a3', '1800: c0 a1 a2 c3 / a0 b0 b3 a3',
      ]);
      // 分かれていない輪も、描き直した形と同じに扱う。
      const joined = series([{ year: 1300, features: [leaf([ring('r-3', ['a0', 'a1', 'a2', 'a3'])])], vertices: V }, { year: 1800, features: [again], vertices: V }]);
      expect(applyVertexDeleteCarry(joined, carriesOf(split, WEST, V))).toBe(joined);
    });

    it('なくなった飛び地が、元の頂点を 1 つも引かない形に削られている錨でも、描き直した形として止まる（B670）', () => {
      const all = [...SQUARE, ...verts([['e0', 50, 0], ['e1', 60, 0], ['e2', 60, 10], ['e3', 50, 10], ['n0', 55, 0], ['n1', 60, 5], ['n2', 55, 10], ['n3', 50, 5]])];
      const EX = ['e0', 'e1', 'e2', 'e3'];
      const whole = leaf([ring('r-out', ['a0', 'a1', 'a2', 'a3']), ring('r-ex', EX)]);
      const trimmed = leaf([ring('r-out', ['a0', 'a1', 'a2', 'a3']), ring('r-new', ['n0', 'n1', 'n2', 'n3'])]);
      const s = series([{ year: 1300, features: [trimmed], vertices: all }, { year: 1500, features: [whole], vertices: all }]);
      expect(applyVertexDeleteCarry(s, carriesOf(whole, EX, all))).toBe(s);
    });

    it('穴の中の飛び地がなくなったとき、その飛び地が無い錨は、外周が囲んでいても止まらずに飛ばす', () => {
      const all = [...SQUARE, ...verts([['h0', 2, 2], ['h1', 2, 18], ['h2', 18, 18], ['h3', 18, 2], ['n0', 5, 5], ['n1', 9, 5], ['n2', 5, 9]])];
      const frame = [outer(['a0', 'a1', 'a2', 'a3']), hole('r-h', ['h0', 'h1', 'h2', 'h3'])];
      const island = createTerritoryRing(asRingId('r-n'), ids(['n0', 'n1', 'n2']), asRingId('r-h'));
      const [without, within] = [leaf(frame), leaf([...frame, island])];
      const s = series([{ year: 1300, features: [without], vertices: all }, { year: 1500, features: [within], vertices: all }]);
      expect(listsOf(applyVertexDeleteCarry(s, carriesOf(within, ['n0'], all)))[1]).toBe('1500: a0 a1 a2 a3 / h0 h1 h2 h3');
    });

    describe('利用者が新しく描いた飛び地からは外さない', () => {
      // 1300 年に、本土を角 a2 の無い形へ縮め、a2 を角に使う飛び地を描いた。
      const MAIN = ring('r-out', ['a0', 'a1', 'k', 'a3']);
      const DRAWN = ['a2', 'e1', 'e2', 'e3', 'e4'];
      const bodies = (extra: Parameters<typeof verts>[0]) => [...SQUARE, ...verts([['k', 10, 10], ...extra])];
      const overlapping = bodies([['e1', 30, 20], ['e2', 30, 30], ['e3', 18, 30], ['e4', 18, 18]]);
      const deletion = carriesOf(square, ['a2'], SQUARE);
      const at = (year: number, rings: readonly Ring[], vertices: readonly Vertex[]): EntrySpec => ({ year, features: [leaf(rings)], vertices });
      const T_ENTRY: EntrySpec = { year: 1000, features: [square], vertices: SQUARE };

      it('元の土地と少し重なる飛び地の角は残し、そこで止まる', () => {
        const s = series([T_ENTRY, at(1300, [MAIN, ring('r-ex', DRAWN)], overlapping), at(1500, [MAIN, ring('r-ex', DRAWN)], overlapping), { ...T_ENTRY, year: 1800 }]);
        expect(applyVertexDeleteCarry(s, deletion)).toBe(s);
      });

      it('元の土地の中に収まる飛び地でも、角がどの辺にも乗らず、だれとも共有していなければ残す', () => {
        const inside = bodies([['e1', 19, 13], ['e2', 14, 13], ['e3', 13, 18]]);
        const s = series([T_ENTRY, at(1300, [MAIN, ring('r-ex', ['a2', 'e1', 'e2', 'e3'])], inside)]);
        expect(applyVertexDeleteCarry(s, deletion)).toBe(s);
      });

      it('ほかの角を全部、隣の面情報と共有していても、元の土地の外へ出る飛び地の角は残す', () => {
        const s = series([T_ENTRY, at(1300, [MAIN, ring('r-ex', DRAWN)], overlapping)]);
        const n = series([{ year: 1000, features: [leaf([ring('r-n', ['e1', 'e2', 'e3', 'e4'])], 'N')], vertices: overlapping }]);
        const histories = [{ featureId: A, series: s }, { featureId: asFeatureId('N'), series: n }];
        expect(carryVertexDeleteIntoLaterAnchors(histories, A, T, deletion, calendar)).toBe(histories);
      });

      it('本土が同じ角を引き続けている錨では本土からだけ外し、その先で飛び地だけが引く錨でも、飛び地の角は残す', () => {
        const s = series([T_ENTRY, at(1300, [outer(['a0', 'a1', 'a2', 'a3']), ring('r-ex', DRAWN)], overlapping), at(1500, [MAIN, ring('r-ex', DRAWN)], overlapping)]);
        expect(listsOf(applyVertexDeleteCarry(s, deletion)).slice(1)).toEqual(['1300: a0 a1 a3 / a2 e1 e2 e3 e4', '1500: a0 a1 k a3 / a2 e1 e2 e3 e4']);
      });

      it('重なりの解決で切り分けた、元の角が 1 つだけの片からは外す', () => {
        // 面情報 N が角 a2 の手前を L 字に削り、a2 の片が残った。片のほかの角は、元の辺の上か、N の角である。
        const cut = bodies([['p', 20, 12], ['q', 12, 12], ['r', 12, 20]]);
        const s = series([T_ENTRY, at(1300, [MAIN, ring('r-cut', ['a2', 'r', 'q', 'p'])], cut)]);
        const n = series([{ year: 1300, features: [leaf([ring('r-n', ['p', 'q', 'r', 'k'])], 'N')], vertices: cut }]);
        const histories = [{ featureId: A, series: s }, { featureId: asFeatureId('N'), series: n }];
        const after = carryVertexDeleteIntoLaterAnchors(histories, A, T, deletion, calendar);
        expect(listsOf(after[0]!.series)[1]).toBe('1300: a0 a1 k a3 / r q p');
      });

      it('元の角を 2 つ引き継いだ飛び地からは、これまでどおり外す', () => {
        const s = series([T_ENTRY, at(1300, [ring('r-out', ['a0', 'k', 'a3']), ring('r-ex', ['a1', 'e1', 'a2', 'k'])], overlapping)]);
        expect(listsOf(applyVertexDeleteCarry(s, deletion))[1]).toBe('1300: a0 k a3 / a1 e1 k');
      });
    });

    it('その角を別の位置に持つ錨では止まり、その先の錨にも反映しない', () => {
      const split = leaf([ring('r-out', EAST), ring('r-new', WEST)]);
      const moved = V.map((v) => (v.id === asVertexId('a0') ? createVertex(v.id, { lon: -3, lat: -3 }) : v));
      const s = series([
        { year: 1300, features: [square], vertices: moved },
        { year: 1500, features: [square], vertices: V },
      ]);
      expect(applyVertexDeleteCarry(s, carriesOf(split, ['a0'], V))).toBe(s);
    });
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
    // 落ちる頂点が無ければ、頂点の置き場そのものを変えない。
    expect(snapshot.vertices).toBe(s.entries[1]!.anchor.snapshot.vertices);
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
    expect(carries.map((c) => ('ring' in c ? String(c.ring?.id) : ''))).toEqual(['r-out', 'r-h']);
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

describe('T で輪がなくなる削除は、写しのままの輪だけをより新しい年からもなくし、描き直してある輪で止まる（B670）', () => {
  const V = verts([
    ['a0', 0, 0], ['a1', 40, 0], ['a2', 40, 40], ['a3', 0, 40],
    ['e0', 50, 0], ['e1', 60, 0], ['e2', 60, 10], ['e3', 50, 10], ['ex', 55, -8],
    ['h0', 5, 5], ['h1', 5, 15], ['h2', 15, 15], ['hx', 15, 5],
    ['n0', 6, 12], ['n1', 7, 14], ['n2', 9, 14],
  ]);
  const square40 = outer(['a0', 'a1', 'a2', 'a3']);
  const exclave = (list: readonly string[]): Ring => createTerritoryRing(asRingId('r-e'), ids(list));
  const nested = createTerritoryRing(asRingId('r-n'), ids(['n0', 'n1', 'n2']), asRingId('r-h'));
  const withExclave = leaf([square40, exclave(['e0', 'e1', 'e2', 'e3'])]);
  const all = ['e0', 'e1', 'e2', 'e3'];
  /** 1000 年の `before` から `deleted` を削除し、1300 年と 1500 年の錨へ引き継ぐ。 */
  const carried = (before: Feature, deleted: readonly string[], later: Feature, bodies: readonly Vertex[] = V) => {
    const s = series([
      { year: 1000, features: [before], vertices: V },
      { year: 1300, features: [later], vertices: bodies },
      { year: 1500, features: [before], vertices: V },
    ]);
    return { s, after: applyVertexDeleteCarry(s, carriesOf(before, deleted, V)) };
  };

  it('飛び地の頂点を全部削除したら、写しのままの飛び地を丸ごとなくす。引かれなくなった頂点の体も残さない', () => {
    const { after } = carried(withExclave, all, withExclave);
    expect(listsOf(after)).toEqual([
      '1000: a0 a1 a2 a3 / e0 e1 e2 e3',
      '1300: a0 a1 a2 a3',
      '1500: a0 a1 a2 a3',
    ]);
    const store = after.entries[1]!.anchor.snapshot.vertices;
    for (const id of all) expect(getVertex(store, asVertexId(id))).toBeUndefined();
  });

  it('頂点を追加・削除してある錨で止まり、描き直した形を 1 点も変えない。その先の写しのままの錨も変えない', () => {
    for (const redrawn of [['e0', 'ex', 'e1', 'e2', 'e3'], ['e0', 'e1', 'e2']]) {
      const { s, after } = carried(withExclave, all, leaf([square40, exclave(redrawn)]));
      expect(after).toBe(s);
    }
  });

  it('頂点を移動してある錨で止まり、描き直した形を 1 点も変えない', () => {
    const moved = V.map((v) => (String(v.id) === 'e1' ? createVertex(v.id, { lon: 70, lat: -5 }) : v));
    const { s, after } = carried(withExclave, all, withExclave, moved);
    expect(after).toBe(s);
  });

  it('頂点が同じでも、世界を一周する輪に変えてある錨で止まる', () => {
    const circling = leaf([square40, createTerritoryRing(asRingId('r-e'), ids(all), undefined, 'north')]);
    const { s, after } = carried(withExclave, all, circling);
    expect(after).toBe(s);
  });

  it('描き直してある錨より古い、写しのままの錨からはなくす', () => {
    const s = series([
      { year: 1000, features: [withExclave], vertices: V },
      { year: 1300, features: [withExclave], vertices: V },
      { year: 1500, features: [leaf([square40, exclave(['e0', 'ex', 'e1', 'e2', 'e3'])])], vertices: V },
    ]);
    const after = applyVertexDeleteCarry(s, carriesOf(withExclave, all, V));
    expect(listsOf(after)[1]).toBe('1300: a0 a1 a2 a3');
    expect(after.entries[2]).toBe(s.entries[2]);
  });

  it('外周だけを描き直してある錨では、写しのままの飛び地をなくす', () => {
    const moved = V.map((v) => (String(v.id) === 'a2' ? createVertex(v.id, { lon: 45, lat: 45 }) : v));
    const { after } = carried(withExclave, all, withExclave, moved);
    expect(listsOf(after).slice(1)).toEqual(['1300: a0 a1 a2 a3', '1500: a0 a1 a2 a3']);
  });

  it('3 点の穴の頂点を 1 つ削除したときも、写しのままの穴はなくし、頂点を足してある穴で止まる', () => {
    const three = leaf([square40, hole('r-h', ['h0', 'h1', 'h2'])]);
    expect(listsOf(carried(three, ['h1'], three).after).slice(1)).toEqual(['1300: a0 a1 a2 a3', '1500: a0 a1 a2 a3']);
    const { s, after } = carried(three, ['h1'], leaf([square40, hole('r-h', ['h0', 'h1', 'h2', 'hx'])]));
    expect(after).toBe(s);
  });

  it('その輪が無い錨は飛ばして、その先の錨には反映する', () => {
    const { s, after } = carried(withExclave, all, leaf([square40]));
    expect(after.entries[1]).toBe(s.entries[1]);
    expect(listsOf(after)[2]).toBe('1500: a0 a1 a2 a3');
  });

  it('その輪しか残っていない錨で止まり、輪を元のまま残す（地物はなくさない）', () => {
    const { s, after } = carried(withExclave, all, leaf([exclave(all)]));
    expect(after).toBe(s);
  });

  it('穴の中に、T には無い飛び地がある錨で止まり、穴を元のまま残す', () => {
    const { s, after } = carried(
      leaf([square40, hole('r-h', ['h0', 'h1', 'h2'])]),
      ['h0', 'h1', 'h2'],
      leaf([square40, hole('r-h', ['h0', 'h1', 'h2']), nested]),
    );
    expect(after).toBe(s);
  });

  it('穴と一緒に T で消えた飛び地は、より新しい年の錨でも穴と一緒になくす', () => {
    const { after } = carried(
      leaf([square40, hole('r-h', ['h0', 'h1', 'h2']), nested]),
      ['h0', 'h1', 'h2'],
      leaf([square40, hole('r-h', ['h0', 'h1', 'h2']), nested]),
    );
    expect(listsOf(after).slice(1)).toEqual(['1300: a0 a1 a2 a3', '1500: a0 a1 a2 a3']);
  });

  it('穴は写しのままでも、T で一緒に消えた中の飛び地を描き直してある錨で止まる', () => {
    const before = leaf([square40, hole('r-h', ['h0', 'h1', 'h2']), nested]);
    const moved = V.map((v) => (String(v.id) === 'n2' ? createVertex(v.id, { lon: 10, lat: 14 }) : v));
    const { s, after } = carried(before, ['h0', 'h1', 'h2'], before, moved);
    expect(after).toBe(s);
  });

  it('外周の頂点と一緒に削除したときは、外周の頂点と飛び地が別々に止まる', () => {
    const moved = V.map((v) => (String(v.id) === 'a2' ? createVertex(v.id, { lon: 45, lat: 45 }) : v));
    const outerMoved = carried(withExclave, ['a2', ...all], withExclave, moved).after;
    expect(listsOf(outerMoved).slice(1)).toEqual(['1300: a0 a1 a2 a3', '1500: a0 a1 a2 a3']);
    const redrawn = carried(withExclave, ['a2', ...all], leaf([square40, exclave(['e0', 'ex', 'e1', 'e2', 'e3'])])).after;
    expect(listsOf(redrawn).slice(1)).toEqual(['1300: a0 a1 a3 / e0 ex e1 e2 e3', '1500: a0 a1 a3 / e0 e1 e2 e3']);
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
  // A の辺 a0–a1 の途中の m。B は 1300 年から m の点を角に持つ（同じ頂点を参照する形と、別の頂点を同じ点に持つ
  // 形）。
  const V = verts([['a0', 0, 0], ['m', 10, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
  const withMid = leaf([outer(['a0', 'm', 'a1', 'a2', 'a3'])]);
  const own = series([
    { year: 1000, features: [withMid], vertices: V },
    { year: 1200, features: [withMid], vertices: V },
    { year: 1300, features: [withMid], vertices: V },
  ]);

  for (const [label, corner] of [['同じ頂点を引く隣', 'm'], ['同じ点に別の頂点を持つ隣', 'bm']] as const) {
    it(`${label}: 隣の居ない 1200 年の錨からは外し、隣が角を持つ 1300 年の錨には残す`, () => {
      const neighbour = leaf([createTerritoryRing(asRingId('r-b'), ids([corner, 'b1', 'b2']))], 'B');
      const histories = [
        { featureId: A, series: own },
        {
          featureId: B,
          series: series([
            { year: 1300, features: [neighbour], vertices: verts([[corner, 10, 0], ['b1', 5, -10], ['b2', 15, -10]]) },
          ]),
        },
      ];
      const after = carryVertexDeleteIntoLaterAnchors(histories, A, T, carriesOf(withMid, ['m'], V), calendar);
      expect(listsOf(after[0]!.series)).toEqual(['1000: a0 m a1 a2 a3', '1200: a0 a1 a2 a3', '1300: a0 m a1 a2 a3']);
      expect(after[0]!.series.entries[2]).toBe(own.entries[2]);
      expect(after[1]).toBe(histories[1]);
    });
  }
});

describe('carryVertexDeleteIntoLaterAnchors の境目の判定', () => {
  it('地物が履歴に無い・材料が空のときは、履歴をそのまま返す', () => {
    const s = series([{ year: 1300, features: [square], vertices: SQUARE }]);
    const histories = [{ featureId: A, series: s }];
    const carries = carriesOf(square, ['a2'], SQUARE);
    expect(carryVertexDeleteIntoLaterAnchors(histories, asFeatureId('Z'), T, carries, calendar)).toBe(histories);
    expect(carryVertexDeleteIntoLaterAnchors(histories, A, T, [], calendar)).toBe(histories);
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
      { featureId: B, series: series([{ year: 1300, features: [neighbour], vertices: neighbourVerts }]) },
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
      { featureId: B, series: series([{ year: 1300, features: [neighbour], vertices: neighbourVerts }]) },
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
        series: series([
          { year: 1300, features: [neighbour], vertices: verts([['bm', 10, 0], ['b1', 5, -10], ['b2', 15, -10]]) },
          { year: 1500, features: [neighbour], vertices: verts([['bm', 10, -30], ['b1', 5, -40], ['b2', 15, -40]]) },
        ]),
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
