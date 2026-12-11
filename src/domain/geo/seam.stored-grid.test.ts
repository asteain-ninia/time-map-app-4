// B148: 保存する頂点の体の座標は、経度を [-180, 180) へ畳んでから量子化の目盛りに揃える。
//
// 順番は「畳んでから揃える」。揃えてから畳むと、畳む足し算と引き算が目盛りの上の値を末尾の桁だけ
// ずらす（190.1234567 は -169.87654329999998 になる）。揃えると 179.99999996 が 180 に丸まり上がる
// ので、そのときだけ -180 に置き換える（算術を通さない。`vertex-weld.ts` と同じ扱い）。
// 期待値は手で組んだ座標。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { quantizeCoordinate } from '../geometry/quantize';
import { samePointAcrossSeam, samePointKey, storedCoordinate, storedCoordinateOnBranchOf } from './seam';

function onGrid(c: { lon: number; lat: number }): boolean {
  const q = quantizeCoordinate(c);
  return q.lon === c.lon && q.lat === c.lat;
}

describe('storedCoordinate — 畳んでから目盛りに揃える（B148）', () => {
  it('範囲の中で目盛りの上にある座標は、同じ値をそのまま返す', () => {
    const c = createCoordinate(12.3456789, -45.6789012);
    expect(storedCoordinate(c)).toBe(c);
  });

  it('範囲の中で目盛りの外にある座標は、目盛りに揃える（画面→世界の換算のまま置いた角）', () => {
    expect(storedCoordinate(createCoordinate(12.491343490304693, 29.813019390581708))).toEqual(
      createCoordinate(12.4913435, 29.8130194),
    );
    expect(storedCoordinate(createCoordinate(-32.22818559556787, -14.906509695290854))).toEqual(
      createCoordinate(-32.2281856, -14.9065097),
    );
  });

  it('範囲の外の座標は、畳んでから揃える（揃えてから畳むと目盛りから外れる値）', () => {
    const stored = storedCoordinate(createCoordinate(190.1234567, 3));
    expect(stored).toEqual(createCoordinate(-169.8765433, 3));
    expect(onGrid(stored)).toBe(true);
    expect(storedCoordinate(createCoordinate(370.0000001, 0))).toEqual(createCoordinate(10.0000001, 0));
    expect(storedCoordinate(createCoordinate(-192.3456789, 0))).toEqual(createCoordinate(167.6543211, 0));
  });

  it('揃えて 180 に丸まり上がる経度は -180 にする（範囲の中でも外でも）', () => {
    expect(storedCoordinate(createCoordinate(179.99999996, 1))).toEqual(createCoordinate(-180, 1));
    expect(storedCoordinate(createCoordinate(-180.00000004, 1))).toEqual(createCoordinate(-180, 1));
    expect(storedCoordinate(createCoordinate(539.99999996, 1))).toEqual(createCoordinate(-180, 1));
  });

  it('緯度も揃える（緯度は畳まない）', () => {
    expect(storedCoordinate(createCoordinate(0, 89.99999996))).toEqual(createCoordinate(0, 90));
    expect(storedCoordinate(createCoordinate(0, 10.00000004))).toEqual(createCoordinate(0, 10));
  });

  it('目盛りのちょうど半分の点は、1 つの向きに決めて揃える（辺の中点）', () => {
    // 探索 explore-r1 の切り口の辺の中点（-99926419.5 目盛り。末尾の桁は計算のまま）。
    const mid = createCoordinate((-10.4226374 + -9.5626465) / 2, (-14.9065097 + 29.8130194) / 2);
    const stored = storedCoordinate(mid);
    expect(onGrid(stored)).toBe(true);
    expect(storedCoordinate(stored)).toBe(stored);
  });
});

describe('storedCoordinateOnBranchOf — 元の頂点と同じ点の新しい体は、元の経度の表記を保つ（B344）', () => {
  it('元の頂点が経度 180 なら、畳んだ -180 を 180 に戻す（連続の値 180・-180・540 のどれで来ても）', () => {
    const original = createCoordinate(180, 10);
    for (const lon of [180, -180, 540, 179.99999996]) {
      expect(storedCoordinateOnBranchOf(createCoordinate(lon, 10), original)).toEqual(createCoordinate(180, 10));
    }
  });

  it('元の頂点が -180 なら -180 のまま', () => {
    expect(storedCoordinateOnBranchOf(createCoordinate(180, 10), createCoordinate(-180, 10))).toEqual(
      createCoordinate(-180, 10),
    );
  });

  it('目盛りの外の元の頂点（179.99999996）には、目盛りの上の 180 を返す（目盛りには揃える）', () => {
    expect(storedCoordinateOnBranchOf(createCoordinate(-180, 1), createCoordinate(179.99999996, 1))).toEqual(
      createCoordinate(180, 1),
    );
  });

  it('範囲の外で記録された元の頂点（190・-190・540）には合わせず、畳んだ値を返す', () => {
    for (const lon of [190, -190, 540]) {
      const c = createCoordinate(lon, 4);
      expect(storedCoordinateOnBranchOf(c, c)).toEqual(storedCoordinate(c));
    }
  });

  it('継ぎ目から離れた点は storedCoordinate と同じ値', () => {
    for (const lon of [190.1234567, -170, 12.3456789, 179.5]) {
      const c = createCoordinate(lon, 3);
      expect(storedCoordinateOnBranchOf(c, storedCoordinate(c))).toEqual(storedCoordinate(c));
    }
  });
});

describe('samePointAcrossSeam — 継ぎ目をまたいで同じ点と読む（B344）', () => {
  it('経度 180 と -180、190 と -170、目盛りの外の 179.99999996 と -180 は同じ点', () => {
    expect(samePointAcrossSeam(createCoordinate(180, 10), createCoordinate(-180, 10))).toBe(true);
    expect(samePointAcrossSeam(createCoordinate(190, 10), createCoordinate(-170, 10))).toBe(true);
    expect(samePointAcrossSeam(createCoordinate(179.99999996, 10), createCoordinate(-180, 10))).toBe(true);
  });

  it('目盛り 1 つ違う点・緯度の違う点は別の点', () => {
    expect(samePointAcrossSeam(createCoordinate(180, 10), createCoordinate(179.9999999, 10))).toBe(false);
    expect(samePointAcrossSeam(createCoordinate(180, 10), createCoordinate(-180, 10.0000001))).toBe(false);
  });

  it('末尾の桁だけ違う体（目盛りの外と目盛りの上）は同じ点', () => {
    expect(10 + 1.13).not.toBe(11.13);
    expect(samePointAcrossSeam(createCoordinate(22.71, 10 + 1.13), createCoordinate(22.71, 11.13))).toBe(true);
  });
});

describe('samePointKey — 同じ点なら同じ鍵', () => {
  const points = [
    createCoordinate(180, 10),
    createCoordinate(-180, 10),
    createCoordinate(179.99999996, 10),
    createCoordinate(190, 10),
    createCoordinate(-170, 10),
    createCoordinate(179.9999999, 10),
    createCoordinate(-180, 10.0000001),
    createCoordinate(22.71, 10 + 1.13),
    createCoordinate(22.71, 11.13),
    createCoordinate(22.71, 11.1300001),
  ];

  it('鍵が同じことと samePointAcrossSeam が真を返すことは同じ', () => {
    for (const a of points) {
      for (const b of points) {
        expect(samePointKey(a) === samePointKey(b)).toBe(samePointAcrossSeam(a, b));
      }
    }
  });

  it('経度 180 と -180 は同じ鍵、目盛り 1 つ違う点は別の鍵', () => {
    expect(samePointKey(createCoordinate(180, 10))).toBe(samePointKey(createCoordinate(-180, 10)));
    expect(samePointKey(createCoordinate(180, 10))).not.toBe(samePointKey(createCoordinate(179.9999999, 10)));
  });
});
