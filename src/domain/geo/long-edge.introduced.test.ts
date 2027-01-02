// 操作の前後の並びを比べて、新しく長くなった辺を探す（`introducedLongEdgeStartIndexes`。B625・B626）。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';

import { introducedLongEdgeStartIndexes, type VertexRun } from './long-edge';

/** 「番号, 経度, 緯度」の並びから、頂点の並びを作る。経度は保存形式（-180 以上 180 未満）へ収める。 */
function run(...points: ReadonlyArray<readonly [string, number, number]>): VertexRun<string> {
  const fold = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
  return { ids: points.map((p) => p[0]), coordinates: points.map((p) => createCoordinate(fold(p[1]), p[2])) };
}

describe('introducedLongEdgeStartIndexes: 頂点の削除', () => {
  const before = run(['a0', -100, 0], ['a1', 0, -20], ['a2', 110, 0], ['a3', 40, 50], ['a4', -40, 50]);

  it('削除した頂点の両隣が 210 度離れていれば、その辺を返す', () => {
    const after = run(['a0', -100, 0], ['a2', 110, 0], ['a3', 40, 50], ['a4', -40, 50]);
    expect(introducedLongEdgeStartIndexes(before, after, true)).toEqual([0]);
  });

  it('後の並びだけを短いほうで測ると 150 度に見える辺を、前の並びの枠で 210 度と測る', () => {
    const after = run(['a0', -100, 0], ['a2', 110, 0], ['a3', 40, 50], ['a4', -40, 50]);
    const lon = after.coordinates.map((c) => c.lon);
    expect(Math.abs(lon[1]! - lon[0]!)).toBe(210);
    expect(360 - Math.abs(lon[1]! - lon[0]!)).toBe(150);
    expect(introducedLongEdgeStartIndexes(before, after, true)).toHaveLength(1);
  });

  it('両隣が 180 度未満なら空', () => {
    const after = run(['a0', -100, 0], ['a1', 0, -20], ['a2', 110, 0], ['a4', -40, 50]);
    expect(introducedLongEdgeStartIndexes(before, after, true)).toEqual([]);
  });

  it('両隣がちょうど 180 度なら返す', () => {
    const b = run(['a0', -80, 0], ['a1', 0, -20], ['a2', 100, 0], ['a3', 0, 50]);
    const a = run(['a0', -80, 0], ['a2', 100, 0], ['a3', 0, 50]);
    expect(introducedLongEdgeStartIndexes(b, a, true)).toEqual([0]);
  });

  it('輪を閉じる辺（最後の頂点から先頭）になる削除も測る', () => {
    const b = run(['a0', 0, -20], ['a1', 110, 0], ['a2', 40, 50], ['a3', -100, 0]);
    const a = run(['a1', 110, 0], ['a2', 40, 50], ['a3', -100, 0]);
    expect(introducedLongEdgeStartIndexes(b, a, true)).toEqual([2]);
  });

  it('線情報: 途中の頂点の削除で 210 度の辺ができれば返す。端の頂点の削除では返さない', () => {
    const b = run(['l0', -100, 10], ['l1', 0, -20], ['l2', 110, 10]);
    expect(introducedLongEdgeStartIndexes(b, run(['l0', -100, 10], ['l2', 110, 10]), false)).toEqual([0]);
    expect(introducedLongEdgeStartIndexes(b, run(['l1', 0, -20], ['l2', 110, 10]), false)).toEqual([]);
  });

  it('日付変更線をまたぐ輪の頂点の削除は、短い辺として測る', () => {
    const b = run(['a0', 170, 0], ['a1', 185, -5], ['a2', 190, 0], ['a3', 190, 20], ['a4', 170, 20]);
    const a = run(['a0', 170, 0], ['a2', 190, 0], ['a3', 190, 20], ['a4', 170, 20]);
    expect(introducedLongEdgeStartIndexes(b, a, true)).toEqual([]);
  });
});

describe('introducedLongEdgeStartIndexes: 頂点の移動', () => {
  const before = run(['s0', 0, 0], ['b1', 170, 0], ['b2', 170, 10], ['s1', 0, 10]);

  it('動いた頂点から隣までが 185 度になれば、その辺を返す', () => {
    const after = run(['s0', -15, -12], ['b1', 170, 0], ['b2', 170, 10], ['s1', 0, 10]);
    expect(introducedLongEdgeStartIndexes(before, after, true)).toEqual([0]);
  });

  it('179 度までなら空', () => {
    const after = run(['s0', -9, -12], ['b1', 170, 0], ['b2', 170, 10], ['s1', 0, 10]);
    expect(introducedLongEdgeStartIndexes(before, after, true)).toEqual([]);
  });

  it('番号が付け替わった頂点は、前の番号の位置から動いたものとして測る', () => {
    const after = run(['n0', -15, -12], ['b1', 170, 0], ['b2', 170, 10], ['s1', 0, 10]);
    const previousIdOf = new Map([['n0', 's0']]);
    expect(introducedLongEdgeStartIndexes(before, after, true, { previousIdOf })).toEqual([0]);
  });

  it('動いた頂点の両側の辺がどちらも 180 度以上になる形も、両方返す', () => {
    // p(0)・q(10) の間の x を 30 度から 200 度へ動かす。保存の座標では x は -160 度で、どちらの辺も短く見える。
    const b = run(['p', 0, 0], ['x', 30, 20], ['q', 10, 40]);
    const a = run(['p', 0, 0], ['n', 200, 20], ['q', 10, 40]);
    expect(introducedLongEdgeStartIndexes(b, a, true, { previousIdOf: new Map([['n', 'x']]) })).toEqual([0, 1]);
  });

  it('半周以上の移動は、動かした量を渡せばその向きで測る', () => {
    // 幅 100 度の輪の西の端 m（0 度）を、東へ 200 度動かす。東の端 s（100 度）から見て 100 度で、長い辺は無い。
    const b = run(['m', 0, 0], ['s', 100, 0], ['t', 100, 20]);
    const a = run(['m', 200, 0], ['s', 100, 0], ['t', 100, 20]);
    expect(introducedLongEdgeStartIndexes(b, a, true, { movedLonDeg: 200 })).toEqual([]);
    // 渡さなければ短いほう（西へ 160 度）と読み、s まで 260 度と測る。
    expect(introducedLongEdgeStartIndexes(b, a, true)).toEqual([0, 2]);
  });

  it('全部の頂点が同じだけ動く輪は、どれだけ動いても空', () => {
    const a = run(['s0', 150, 0], ['b1', 320, 0], ['b2', 320, 10], ['s1', 150, 10]);
    expect(introducedLongEdgeStartIndexes(before, a, true)).toEqual([]);
  });

  it('日付変更線をまたぐ輪の頂点を、継ぎ目の向こうへ動かしても空', () => {
    const b = run(['s0', 175, 0], ['b1', 340, 0], ['b2', 340, 10], ['s1', 175, 10]);
    const a = run(['s0', 183, -6], ['b1', 340, 0], ['b2', 340, 10], ['s1', 175, 10]);
    expect(introducedLongEdgeStartIndexes(b, a, true)).toEqual([]);
  });

  it('番号が付け替わった頂点は、経度がちょうど 1 周動いて畳んだ経度が同じでも、動かした量の周で測る', () => {
    const b = run(['a0', 0, 0], ['a1', 20, 0], ['a2', 10, 20]);
    const a = run(['n0', 360, 2], ['a1', 20, 0], ['a2', 10, 20]);
    const previousIdOf = new Map([['n0', 'a0']]);
    expect(introducedLongEdgeStartIndexes(b, a, true, { previousIdOf, movedLonDeg: 360 })).toEqual([0, 2]);
    // 緯度だけの移動（動かした経度の量は 0）なら空。
    expect(introducedLongEdgeStartIndexes(b, a, true, { previousIdOf, movedLonDeg: 0 })).toEqual([]);
  });
});

describe('introducedLongEdgeStartIndexes: 吸着で吸着先の番号になった頂点（B650）', () => {
  // 掴んだ頂点 d（0 度）が、90 度東の吸着先 t の番号になる。両隣の x・y は西経 100 度で、どちらの辺も 190 度になる。
  const before = run(['x', -100, 0], ['d', 0, 10], ['y', -100, 20]);
  const after = run(['x', -100, 0], ['t', 90, 10], ['y', -100, 20]);
  const snapped = { id: 't', previousId: 'd', landing: createCoordinate(90, 10) };

  it('吸着先が離した座標にあれば、掴んだ頂点の前の位置から動いたものとして測り、両側の辺を返す', () => {
    expect(introducedLongEdgeStartIndexes(before, after, true, { movedLonDeg: 90, snapped })).toEqual([0, 1]);
    expect(introducedLongEdgeStartIndexes(before, after, false, { movedLonDeg: 90, snapped })).toEqual([0, 1]);
  });

  it('両隣が 175 度までなら空', () => {
    const b = run(['x', -85, 0], ['d', 0, 10], ['y', -85, 20]);
    const a = run(['x', -85, 0], ['t', 90, 10], ['y', -85, 20]);
    expect(introducedLongEdgeStartIndexes(b, a, true, { movedLonDeg: 90, snapped })).toEqual([]);
  });

  it('離した座標と保存の座標の経度の表記が 1 周ずれていても（180 度と -180 度）、同じ点と読む', () => {
    const b = run(['x', -100, 0], ['d', 80, 10], ['y', -100, 20]);
    const a = run(['x', -100, 0], ['t', 180, 10], ['y', -100, 20]);
    expect(a.coordinates[1]!.lon).toBe(-180);
    const landing = createCoordinate(180, 10);
    expect(introducedLongEdgeStartIndexes(b, a, true, { movedLonDeg: 100, snapped: { ...snapped, landing } })).toEqual([0, 1]);
  });

  it('吸着先が離した座標と違う位置にある並び（吸着先が遠くにある、より新しい年の歴史の錨）は、1 つ前の頂点から短いほうでつなぐ', () => {
    // a1（20 度）が b0 の番号になる。離した座標は 25 度だが、この並びの b0 は西経 165 度にある。辺は 165 度と 175 度。
    const b = run(['a0', 0, 0], ['a1', 20, 0], ['a2', 10, 20]);
    const a = run(['a0', 0, 0], ['b0', -165, 0], ['a2', 10, 20]);
    const far = { id: 'b0', previousId: 'a1', landing: createCoordinate(25, 0) };
    expect(introducedLongEdgeStartIndexes(b, a, true, { movedLonDeg: 5, snapped: far })).toEqual([]);
  });

  it('吸着先を前から持っている並び（吸着先の地物の輪）は、吸着先を自分の番号で対応させる', () => {
    // t は動かない。t1 だけが西へ 20 度動いた。
    const b = run(['t', 90, 10], ['t1', 85, 40], ['t2', 95, 40]);
    const a = run(['t', 90, 10], ['t1', 65, 40], ['t2', 95, 40]);
    expect(introducedLongEdgeStartIndexes(b, a, true, { movedLonDeg: 90, snapped })).toEqual([]);
  });
});

describe('introducedLongEdgeStartIndexes: もとから長い辺', () => {
  // b1-b2 がちょうど 180 度。
  const before = run(['s0', 0, 0], ['b1', -10, -30], ['b2', 170, -30], ['b3', 100, 10], ['s1', 0, 10]);

  it('その辺の両端が動かなければ、ほかの頂点を動かしても空', () => {
    const after = run(['s0', 0, 0], ['b1', -10, -30], ['b2', 170, -30], ['b3', 100, 10], ['s1', 2, 12]);
    expect(introducedLongEdgeStartIndexes(before, after, true)).toEqual([]);
  });

  it('その辺の端を動かして、まだ 180 度以上なら返す。短くすれば空', () => {
    const longer = run(['s0', 0, 0], ['b1', -12, -30], ['b2', 170, -30], ['b3', 100, 10], ['s1', 0, 10]);
    expect(introducedLongEdgeStartIndexes(before, longer, true)).toEqual([1]);
    const shorter = run(['s0', 0, 0], ['b1', -8, -30], ['b2', 170, -30], ['b3', 100, 10], ['s1', 0, 10]);
    expect(introducedLongEdgeStartIndexes(before, shorter, true)).toEqual([]);
  });

  it('その辺の両端が同じだけ動いた（輪ごと動かした・両端を一緒に動かした）なら空', () => {
    const whole = run(['s0', 3, 2], ['b1', -7, -28], ['b2', 173, -28], ['b3', 103, 12], ['s1', 3, 12]);
    expect(introducedLongEdgeStartIndexes(before, whole, true)).toEqual([]);
    const both = run(['s0', 0, 0], ['b1', -12, -33], ['b2', 168, -33], ['b3', 100, 10], ['s1', 0, 10]);
    expect(introducedLongEdgeStartIndexes(before, both, true)).toEqual([]);
  });

  it('世界を一周する輪（閉じる辺を連続の経度で測ると 360 度近くになる）でも、頂点の移動は辺ごとの短い差で測る', () => {
    const b = run(['c0', 0, -60], ['c1', 90, -60], ['c2', 180, -60], ['c3', 270, -60]);
    const a = run(['c0', 5, -62], ['c1', 90, -60], ['c2', 180, -60], ['c3', 270, -60]);
    expect(introducedLongEdgeStartIndexes(b, a, true)).toEqual([]);
  });
});

describe('introducedLongEdgeStartIndexes: 辺への頂点の追加', () => {
  const before = run(['a0', 0, 0], ['a1', 100, 0], ['a2', 100, 40], ['a3', 0, 40]);

  it('追加した頂点が辺の近くなら空', () => {
    const after = run(['a0', 0, 0], ['v', 50, -10], ['a1', 100, 0], ['a2', 100, 40], ['a3', 0, 40]);
    expect(introducedLongEdgeStartIndexes(before, after, true)).toEqual([]);
  });

  it('追加した頂点から次の頂点までが 185 度になれば、その辺を返す', () => {
    const after = run(['a0', 0, 0], ['v', -85, -10], ['a1', 100, 0], ['a2', 100, 40], ['a3', 0, 40]);
    expect(introducedLongEdgeStartIndexes(before, after, true)).toEqual([1]);
  });

  it('線情報の端より外へ追加した頂点は、隣から短いほうでつなぐ', () => {
    const b = run(['l0', 0, 0], ['l1', 10, 0]);
    const a = run(['x', -170, 0], ['l0', 0, 0], ['l1', 10, 0], ['y', 150, 5]);
    expect(introducedLongEdgeStartIndexes(b, a, false)).toEqual([]);
  });
});

describe('introducedLongEdgeStartIndexes: 比べられない並び', () => {
  it('前の並びと共通の頂点が無ければ空（描き直した輪）', () => {
    const b = run(['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10]);
    const a = run(['n0', 0, 0], ['n1', 170, 0], ['n2', 10, 10]);
    expect(introducedLongEdgeStartIndexes(b, a, true)).toEqual([]);
  });

  it('前か後の並びが空・1 点なら空', () => {
    const one = run(['a0', 0, 0]);
    expect(introducedLongEdgeStartIndexes(run(), one, true)).toEqual([]);
    expect(introducedLongEdgeStartIndexes(one, one, false)).toEqual([]);
  });
});

describe('introducedLongEdgeStartIndexes: 世界を一周する輪の、並びの向き', () => {
  const circling = { circling: true };
  const west = [['a0', 0, 60], ['a1', -120, 60], ['a2', 120, 60]] as const;
  const trimmed = [['a0', 0, 60], ['c0', 10, 60], ['b0', 10, 85], ['b1', 20, 85], ['c1', 20, 60], ['a2', 120, 60], ['a1', -120, 60]] as const;

  it('前と後で並びの向きが逆でも、角が増えただけの輪に長い辺を見つけない', () => {
    for (const before of [west, [...west].reverse()]) {
      for (const after of [trimmed, [...trimmed].reverse()]) {
        expect(introducedLongEdgeStartIndexes(run(...before), run(...after), true, circling)).toEqual([]);
      }
    }
  });

  it('頂点を動かして 200 度になった辺は、どちら回りの輪でも返す', () => {
    const moved = [['a0', 0, 60], ['a1', -40, 60], ['a2', 120, 60]] as const;
    expect(introducedLongEdgeStartIndexes(run(...west), run(...moved), true, circling)).toEqual([1]);
    const back = (points: typeof west | typeof moved) => run(...[...points].reverse());
    expect(introducedLongEdgeStartIndexes(back(west), back(moved), true, circling)).toEqual([0]);
  });

  describe('動かしてから削った輪（B1078）', () => {
    // 0 度・-120 度・120 度の角を東へ 40 度動かして番号が変わり、切り口の角が入った形。
    const previousIdOf = new Map([['m0', 'a0'], ['m1', 'a1'], ['m2', 'a2']]);
    const hints = { ...circling, previousIdOf, movedLonDeg: 40 };
    const cut = (span: number) => [
      ['m0', 40, 60], ['c0', 90, 60], ['c1', 160 - span, 60], ['m2', 160, 60], ['c2', -140, 60], ['m1', -80, 60], ['c3', -20, 60],
    ] as const;

    it.each([[1, ['m0', 'm1', 'm2']], [1, ['m0', 'm2']], [1, ['m0']], [-1, ['m0', 'm1', 'm2']], [-1, ['m0', 'm2']], [-1, ['m0']]] as const)(
      '描いた向きの符号が %i で、元の角が %j だけ残る輪に、長い辺を見つけない',
      (direction, kept) => {
        const before = direction > 0 ? west : [...west].reverse();
        // 残らない角は、同じ位置の切り口の角に替わる。
        const after = cut(60).map(([id, lon, lat]) => [(kept as readonly string[]).includes(id) || id.startsWith('c') ? id : `n${id}`, lon, lat] as const);
        for (const points of [after, [...after].reverse()]) {
          expect(introducedLongEdgeStartIndexes(run(...before), run(...points), true, hints)).toEqual([]);
        }
      },
    );

    it.each([[179, 0], [180, 1], [185, 1]])('並びが逆になった後に、追従で %i 度になった辺を数える（%i 本）', (span, count) => {
      // 切り口の角が無く、動かした角だけが離れる形。160 度の角から西の角までを測る。
      const after = [['m0', 160 - span, 60], ['m2', 160, 60], ['c2', -140, 60], ['m1', -80, 60]] as const;
      for (const before of [west, [...west].reverse()]) {
        for (const points of [after, [...after].reverse()]) {
          expect(introducedLongEdgeStartIndexes(run(...before), run(...points), true, hints)).toHaveLength(count);
        }
      }
    });
  });

  it('向かい合う 2 点を動かして一周の向きが逆に読める輪も、並びが同じなら長い辺を返す', () => {
    // 90 度の辺が 190 度と -10 度になる。短いほうでつなぐと、反対回りの輪に見える。
    const before = run(['a', 0, 60], ['b', 90, 60], ['c', 180, 60], ['d', 270, 60]);
    const after = run(['a', 0, 60], ['m-b', 190, 60], ['c', 180, 60], ['m-d', 370, 60]);
    const previousIdOf = new Map([['m-b', 'b'], ['m-d', 'd']]);
    expect(introducedLongEdgeStartIndexes(before, after, true, { ...circling, previousIdOf, movedLonDeg: 100 })).toEqual([0, 2]);
  });
});
