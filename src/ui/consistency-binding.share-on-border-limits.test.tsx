// 置いた頂点を隣の境へ入れる部品（`domain/editing/share-on-borders.ts`）の、入れない場合の検査。入る場合は
// `consistency-binding.share-on-border.test.tsx`。
//
//   npx vitest run src/ui/consistency-binding.share-on-border-limits.test.tsx

import { describe, expect, it } from 'vitest';

import { newlyCited, shareResolvedCorners } from '../domain/editing/connect-new-borders';
import { existsDuring, shareOnBorders } from '../domain/editing/share-on-borders';
import { finishProcessSteps } from '../domain/finish-steps';
import { asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';

import { F, Y, aggOf, calendar, hist, leafOf, verts, type EntrySpec } from './fixtures-vanish-shape';
import { face } from './fixtures-world-circling';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[]): EntrySpec => ({
  year, features: [leafOf(id, ring.map(([v]) => v))], vertices: verts(ring),
});
const B: readonly Pt[] = [['b1', 12, -5], ['b2', 20, -5], ['b3', 20, 15], ['b4', 12, 15]];
const touching = (lat: number, lon = 12): readonly Pt[] => [['a1', 0, 0], ['p', lon, lat], ['a4', 0, 10]];
const share = (histories: readonly FeatureHistory[], placed = ['p']): readonly FeatureHistory[] => {
  const holders = newlyCited([], histories);
  const sources = new Map(placed.map(asVertexId).map((id) => [id, holders.get(id)!]));
  return finishProcessSteps(shareOnBorders(histories, sources, Y(1000), calendar, () => asVertexId('x')));
};
const ringsOf = (histories: readonly FeatureHistory[], i: number): readonly (readonly string[])[] =>
  histories[i]!.series.entries.map(({ anchor }) => {
    const [feature] = anchor.snapshot.features;
    return feature?.kind === 'leaf' ? feature.shape.rings[0]!.vertexIds.map(String) : [];
  });

describe('置いた頂点を隣の境へ入れる', () => {
  it.each(['番号変更', '吸着'])('削った面に付いた角が別の番号へ動くとき、付いた年から動く年の手前までだけ共有する（%s）', (kind) => {
    const moved = touching(4, 6).map(([v, x, y]): Pt => [v === 'p' ? 'q' : v, x, y]);
    const a = hist('A', [rec('A', 1000, touching(2)), rec('A', 1500, moved)]);
    const b = hist('B', [rec('B', 0, B)]);
    const histories = [a, b];
    const move = { at: Y(1500), from: asVertexId('p'), to: asVertexId('q') };
    const marks = [kind === '番号変更' ? { ...move, trackedBefore: null } : move];
    const after = finishProcessSteps(shareResolvedCorners(histories, newlyCited([b], histories), Y(1000), calendar,
      () => asVertexId('x'), existsDuring(histories, calendar), marks));
    const entries = after[1]!.series.entries;
    expect(entries.map((e) => e.start.year)).toEqual([0, 1000, 1500]);
    expect(ringsOf(after, 1)[1]).toEqual(['b1', 'b2', 'b3', 'b4', 'p']);
    for (const i of [0, 2]) expect(entries[i]!.anchor.snapshot).toEqual(b.series.entries[0]!.anchor.snapshot);
  });

  it('削った面が持たなくなった角を、その年の別の面の境に配らない', () => {
    const a = hist('A', [rec('A', 1000, touching(2)), rec('A', 1500, touching(2).map(([v, x, y]) => [v === 'p' ? 'q' : v, x, y]))]);
    const neighbour = (x: number): readonly Pt[] => [['p', x, 2], ['n1', x - 1, 4], ['n2', x - 1, 0]];
    const n = hist('N', [rec('N', 1000, [['p', 12, 2], ['n1', 13, 0], ['n2', 13, 4]]), rec('N', 1500, neighbour(32))]);
    const b = hist('B', [rec('B', 1000, B.map(([v, x, y]) => [v, x + 20, y]))]);
    const histories = [a, n, b];
    const after = finishProcessSteps(shareResolvedCorners(histories, newlyCited([n, b], histories), Y(1000), calendar, () => asVertexId('x'), existsDuring(histories, calendar)));
    expect(after[2]).toEqual(b);
  });

  it('隣の角から目盛り 3 つ以内には入れず、4 つ離れていれば入れる', () => {
    const at = (cells: number) => [hist('A', [rec('A', 1000, touching(-5 + cells * 1e-7))]), hist('B', [rec('B', 1000, B)])];
    const near = at(3);
    expect(share(near)).toBe(near);
    expect(ringsOf(share(at(4)), 1)).toEqual([['b1', 'b2', 'b3', 'b4', 'p']]);
  });

  it('最初に動く年まで共有する。隣にその年の錨がある場合と同じになる', () => {
    const moved = [rec('A', 1000, touching(2)), rec('A', 1500, touching(4, 6)), rec('A', 1600, touching(7, 8))];
    const whole = [hist('A', moved), hist('B', [rec('B', 0, B)])];
    const after = share(whole);
    expect(after[1]!.series.entries.map((e) => e.start.year)).toEqual([0, 1000, 1500]);
    expect(after[1]!.series.entries[2]!.anchor.snapshot).toEqual(whole[1]!.series.entries[0]!.anchor.snapshot);
    const cut = share([hist('A', moved), hist('B', [rec('B', 0, B), rec('B', 1500, B)])]);
    expect(ringsOf(after, 1)).toEqual(ringsOf(cut, 1));
    expect(ringsOf(cut, 1)).toEqual([['b1', 'b2', 'b3', 'b4'], ['b1', 'b2', 'b3', 'b4', 'p'], ['b1', 'b2', 'b3', 'b4']]);
  });

  it('直轄領の名前・所属・形と終了年を引き継ぐ。移動より古い年に終わるなら錨を増やさない', () => {
    const country = hist('P', [{ year: 0, features: [aggOf('P')], vertices: [] }]);
    const a = hist('A', [rec('A', 1000, touching(2)), rec('A', 1500, touching(4, 6))]);
    const direct = leafOf('B', B.map(([v]) => v), { parent: 'P', directDomain: true });
    for (const end of [1400, 1500, 1700]) {
      const b = hist('B', [{ year: 0, end, features: [direct], vertices: verts(B) }]);
      const after = share([a, b, country]);
      const entries = after[1]!.series.entries;
      expect(entries.map((e) => e.start.year)).toEqual(end > 1500 ? [0, 1000, 1500] : [0, 1000]);
      expect(ringsOf(after, 1)[1]).toContain('p');
      expect(entries.at(-1)!.end).toEqual(Y(end));
      if (end > 1500) expect(entries[2]!.anchor.snapshot).toEqual(b.series.entries[0]!.anchor.snapshot);
    }
  });

  it('日付変更線をまたぐ辺では、180 度と -180 度を同じ位置として扱う', () => {
    const tip = (lon: number, lat: number): readonly Pt[] => [['a', 175, 0], ['b', -175, 0], ['p', lon, lat]];
    const north: readonly Pt[] = [['c', 170, 10], ['d', -170, 10], ['e', -170, 20], ['f', 170, 20]];
    const after = share([
      hist('A', [rec('A', 1000, tip(180, 10)), rec('A', 1200, tip(-180, 10)), rec('A', 1400, tip(-179, 6))]),
      hist('N', [rec('N', 1000, north)]),
    ]);
    expect(after[1]!.series.entries.map((e) => e.start.year)).toEqual([1000, 1400]);
    expect(ringsOf(after, 1)).toEqual([['c', 'p', 'd', 'e', 'f'], ['c', 'd', 'e', 'f']]);
  });

  it('同じ年に東と北の隣に付けた角をそれぞれが離れる年まで共有する', () => {
    const face = (x: number, y: number): readonly Pt[] => [['a', 0, 0], ['p', x, 2], ['q', 5, y]];
    const north: readonly Pt[] = [['c1', 0, 20], ['c2', 10, 20], ['c3', 10, 25], ['c4', 0, 25]];
    const after = share([
      hist('A', [rec('A', 1000, face(12, 20)), rec('A', 1200, face(8, 20)), rec('A', 1500, face(8, 17))]),
      hist('B', [rec('B', 0, B)]), hist('C', [rec('C', 0, north)]),
    ], ['p', 'q']);
    for (const [i, id, end] of [[1, 'p', 1200], [2, 'q', 1500]] as const) {
      expect(after[i]!.series.entries.map((e) => e.start.year)).toEqual([0, 1000, end]);
      expect(ringsOf(after, i).map((ring) => ring.includes(id))).toEqual([false, true, false]);
    }
  });

  it('角が戻る年にも隣に錨があれば、同じ位置でまた共有する', () => {
    const after = share([
      hist('A', [rec('A', 1000, touching(2)), rec('A', 1200, touching(2, 8)), rec('A', 1500, touching(2))]),
      hist('B', [rec('B', 0, B), rec('B', 1200, B), rec('B', 1500, B)]),
    ]);
    expect(ringsOf(after, 1).map((ring) => ring.includes('p'))).toEqual([false, true, false, true]);
  });

  it('接する隣が途中で入れ替わると、両方に入れて動く年で止める', () => {
    const after = share([
      hist('A', [rec('A', 1000, touching(2)), rec('A', 1500, touching(4, 6))]),
      hist('B', [{ ...rec('B', 0, B), end: 1200 }]), hist('C', [rec('C', 1200, B)]),
    ]);
    expect(ringsOf(after, 1)[1]).toContain('p');
    expect(ringsOf(after, 2)).toEqual([['b1', 'b2', 'b3', 'b4', 'p'], ['b1', 'b2', 'b3', 'b4']]);
  });

  it('同じ辺に付く角が別々の年に離れると、それぞれが動く年まで共有する', () => {
    const west = (p: number, q: number): readonly Pt[] => [['a', 0, 0], ['p', p, 0], ['q', q, 10], ['d', 0, 10]];
    const after = share([
      hist('A', [rec('A', 1000, west(12, 12)), rec('A', 1200, west(8, 12)), rec('A', 1500, west(6, 10))]),
      hist('B', [rec('B', 0, B)]),
    ], ['q', 'p']);
    const b = ['b1', 'b2', 'b3', 'b4'];
    expect(after[1]!.series.entries.map((e) => e.start.year)).toEqual([0, 1000, 1200, 1500]);
    expect(ringsOf(after, 1)).toEqual([b, [...b, 'q', 'p'], [...b, 'q'], b]);
  });

  it('編集した年の隣には乗らず、より新しい年の隣にだけ乗るなら、編集した年に隣の歴史の錨を増やさない', () => {
    // N の西の境は、1000 年に経度 20、1500 年からは経度 10。1200 年に置いた p は、1500 年からの境にだけ乗る。
    const west = (lon: number): readonly Pt[] => [['b1', lon, -5], ['b2', 30, -5], ['b3', 30, 15], ['b4', lon, 15]];
    const N = hist('N', [rec('N', 500, west(20)), rec('N', 1500, west(10))]);
    const after = share([hist('F', [rec('F', 1000, touching(5, 10))]), N]);
    expect(after[1]!.series.entries.map((e) => e.start.year)).toEqual([500, 1500]);
    expect(after[1]!.series.entries[0]).toBe(N.series.entries[0]);
    expect(ringsOf(after, 1)).toEqual([['b1', 'b2', 'b3', 'b4'], ['b1', 'b2', 'b3', 'b4', 'p']]);
  });

  it('入れると別の面と重なる頂点だけを除き、残りは入れる', () => {
    // C は B と同じ境（x=12）を、別の頂点で B の外側から持つ。q は境から目盛り 1 つ外れていて、B へ入れると C に掛かる。
    const a: readonly Pt[] = [['a1', 0, 0], ['p', 12, 2], ['a4', 0, 3]];
    const d: readonly Pt[] = [['d1', 14, 9], ['q', 11.9999999, 8], ['d2', 14, 8]];
    const c: readonly Pt[] = [['c1', 11, 6], ['c2', 12, 6], ['c3', 12, 10], ['c4', 11, 10]];
    const histories = [hist('A', [rec('A', 1000, a)]), hist('B', [rec('B', 1000, B)]), hist('C', [rec('C', 1000, c)]), hist('D', [rec('D', 1000, d)])];
    const both = share(histories, ['p', 'q']);
    const inB = ringsOf(both, 1)[0]!;
    expect(inB).toContain('p');
    expect(inB).not.toContain('q');
    expect(both[2]).toBe(histories[2]);
  });

  it('番号が途中で消えて後の年に別の位置で戻る角は、消えている年の隣に残さない（B1161）', () => {
    // p は 1100 年に番号が消え、1500 年に戻る。q は 1200 年に境へ移り、どちらも 1500 年に別の位置へ動く。
    const west = (p: Pt, q: Pt): readonly Pt[] => [['a', 0, 0], p, q, ['d', 0, 10]];
    const after = share([
      hist('A', [
        rec('A', 1000, west(['p', 12, 2], ['q', 8, 8])), rec('A', 1100, west(['r', 6, 2], ['q', 8, 8])),
        rec('A', 1200, west(['r', 6, 2], ['q', 12, 8])), rec('A', 1500, west(['p', 6, 3], ['q', 6, 8])),
      ]),
      hist('B', [rec('B', 0, B)]),
    ], ['p', 'q']);
    expect(after[1]!.series.entries.map((e) => e.start.year)).toEqual([0, 1000, 1100, 1200, 1500]);
    expect(ringsOf(after, 1).map((ring) => ring.filter((id) => 'pq'.includes(id)))).toEqual([[], ['p'], [], ['q'], []]);
  });

  it.each([0, 1, 2, 3])('同じ位置のまま番号が替わった角は、替わった年から新しい番号で共有する（始まり %i）', (from) => {
    // q は 1200 年に境から離れるので、隣の歴史の錨は 1200 年でも分かれる。p は 1500 年に番号ごと戻る。
    const west = (p: Pt, q: Pt): readonly Pt[] => {
      const ring: readonly Pt[] = [['a', 0, 0], p, q, ['d', 0, 10]];
      return [...ring.slice(from), ...ring.slice(0, from)];
    };
    for (const last of [['p', 12, 2], ['p', 6, 3], ['s', 12, 2]] as const) {
      const after = share([
        hist('A', [
          rec('A', 1000, west(['p', 12, 2], ['q', 12, 8])), rec('A', 1200, west(['r', 12, 2], ['q', 8, 8])), rec('A', 1500, west(last, ['q', 8, 8])),
        ]),
        hist('B', [rec('B', 0, B)]),
      ], ['p', 'q']);
      expect(after[1]!.series.entries.map((e) => e.start.year)).toEqual([0, 1000, 1200, 1500]);
      expect(ringsOf(after, 1).map((ring) => ring.filter((id) => 'pqrs'.includes(id)).sort()))
        .toEqual([[], ['p', 'q'], ['r'], last[1] === 12 ? [last[0]] : []]);
    }
  });

  it.each([1500, 1450])('角が隣の頂点から元の番号へ戻る年にも共有する。置いた面の記録が途切れていても同じ（%i 年に途切れる）', (end) => {
    const back = touching(2).map(([v, x, y]): Pt => [v === 'p' ? 'q' : v, x, y]);
    const histories = [
      hist('A', [{ ...rec('A', 1000, touching(2)), end }, rec('A', 1500, back)]),
      hist('N', [rec('N', 1000, [['p', 12, 2], ['n1', 11, -4], ['n2', 12, -4]]), rec('N', 1500, [['p', 12, 0], ['n1', 11, -4], ['n2', 12, -4]])]),
      hist('B', [rec('B', 0, B)]),
    ];
    const after = finishProcessSteps(shareOnBorders(histories, new Map([[asVertexId('p'), new Set([F('A')])]]), Y(1000), calendar, () => asVertexId('x')));
    expect(ringsOf(after, 2).map((ring) => ring.filter((id) => 'pq'.includes(id)))).toEqual([[], ['p'], ['q']]);
  });

  it('元の番号へ戻った角も、置いた面が途切れている間の隣には残さない', () => {
    const back = touching(2).map(([v, x, y]): Pt => [v === 'p' ? 'q' : v, x, y]);
    const histories = [
      hist('A', [rec('A', 1000, touching(2)), { ...rec('A', 1500, back), end: 1560 }, rec('A', 1600, back)]),
      hist('N', [rec('N', 1000, [['p', 12, 2], ['n1', 11, -4], ['n2', 12, -4]]), rec('N', 1500, [['p', 12, 0], ['n1', 11, -4], ['n2', 12, -4]])]),
      hist('B', [rec('B', 0, B)]),
    ];
    const after = finishProcessSteps(shareOnBorders(histories, new Map([[asVertexId('p'), new Set([F('A')])]]), Y(1000), calendar, () => asVertexId('x')));
    expect(after[2]!.series.entries.map((e) => e.start.year)).toEqual([0, 1000, 1500, 1560, 1600]);
    expect(ringsOf(after, 2).map((ring) => ring.filter((id) => 'pq'.includes(id)))).toEqual([[], ['p'], ['q'], [], ['q']]);
  });

  it('置いた角そのものが動いた年に、元の位置へ来た別の角は配らない', () => {
    const moved: readonly Pt[] = [['a1', 0, 0], ['p', 6, 1], ['z', 12, 2], ['a4', 0, 10]];
    const b = hist('B', [rec('B', 0, B)]);
    const after = share([hist('A', [rec('A', 1000, touching(2)), rec('A', 1500, moved)]), b]);
    expect(ringsOf(after, 1)[1]).toContain('p');
    expect(after[1]!.series.entries[2]!.anchor.snapshot).toEqual(b.series.entries[0]!.anchor.snapshot);
  });

  describe('1〜2 点で世界を一周する輪', () => {
    const cap = (year: number): EntrySpec => {
      const { feature, vertices } = face('B', { at: [[0, 40], [-150, 40]], side: 'north' });
      return { year, features: [feature], vertices };
    };
    const lines = (histories: readonly FeatureHistory[], i: number) =>
      histories[i]!.series.entries.map(({ start, anchor: { snapshot: { features, vertices } } }) =>
        [start.year, features[0]!.kind === 'leaf' ? features[0]!.shape.rings[0]!.vertexIds.map((id) => [String(id), vertices.byId.get(id)!.coordinate.lon] as const) : []] as const);
    const shareMinting = (histories: readonly FeatureHistory[], placed: readonly string[]) => {
      let n = 0;
      return finishProcessSteps(shareOnBorders(histories, new Map(placed.map((id) => [asVertexId(id), new Set([F('A')])])), Y(1000), calendar,
        () => asVertexId(`x${String((n += 1))}`)));
    };
    const west = (y: number, m: number, right: string): readonly Pt[] => [['w', -30, 20], ['e', 68, 20], [right, 19, y], ['m', 1, m], ['l', -23, 40]];

    it('長い辺を割る点は、同じ場所なら歴史の錨ごとに番号を替えない', () => {
      const after = shareMinting([
        hist('A', [rec('A', 1000, west(40, 40, 'r')), rec('A', 1600, west(30, 40, 'r'))]), hist('B', [cap(1000), cap(1350)]),
      ], ['r', 'm', 'l']);
      const [first, second] = lines(after, 1);
      expect([first![0], second![0]]).toEqual([1000, 1350]);
      const divider = first![1].find(([id]) => id.startsWith('x'))!;
      expect(second![1]).toContainEqual(divider);
    });

    it('一周する輪に、同じ期間の角しか乗らないなら、ほかの角が動く年では分けない', () => {
      const c = hist('C', [rec('C', 100, [['c0', 100, 20], ['c1', 120, 20], ['c2', 120, 40], ['c3', 100, 40]])]);
      const renamed = (y: number): readonly Pt[] => west(28, y, 'z').map(([id, lon, lat]) => id === 'l' ? ['k', lon, 28] : [id, lon, lat]);
      const after = shareMinting([
        hist('A', [rec('A', 1000, west(40, 34, 'r')), rec('A', 1100, renamed(26))]), hist('B', [cap(100), cap(1350)]), c,
      ], ['r', 'm', 'l']);
      expect(lines(after, 1).map(([year]) => year)).toEqual([100, 1000, 1350]);
      expect(lines(after, 2).map(([year]) => year)).toEqual([100, 1000]);
    });
  });

  it('極の線の途中には入れない', () => {
    const cap: readonly Pt[] = [['c1', 0, 60], ['c2', 20, 60], ['c3', 20, 90], ['c4', 0, 90]];
    const pole = [hist('A', [rec('A', 1000, [['a1', 5, 70], ['p', 10, 90], ['a2', 4, 72]])]), hist('B', [rec('B', 1000, cap)])];
    expect(share(pole)).toBe(pole);
  });
});
