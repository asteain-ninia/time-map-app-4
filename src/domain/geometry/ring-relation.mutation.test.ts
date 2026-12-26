// ring-relation.ts の変異検査で、既存の検査では落ちなかった判定を固定する。
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { rect } from './arbitraries';
import {
  cellBoxesTouch,
  landsOverlap,
  RING_CONTAINMENT,
  ringContainment,
  ringLiesWithinRing,
  ringStrictlyContains,
  sharesEdgeOnSameSide,
  shiftCellBox,
  shiftCellRing,
  toCellRing,
  type CellRing,
} from './ring-relation';
import type { GeoRing } from './types';

const c = createCoordinate;

describe('格子の輪と範囲のずらし・外接矩形（変異検査）', () => {
  it('0 セルずらすと輪そのものを返し、1 セルずらすと経度が 1 セル動く', () => {
    const ring = toCellRing(rect(0, 0, 10, 10));
    expect(shiftCellRing(ring, 0)).toBe(ring);
    const moved = shiftCellRing(ring, 1);
    expect(moved.cells[0]!.lon).toBe(ring.cells[0]!.lon + 1);
    expect(moved.cells[0]!.lat).toBe(ring.cells[0]!.lat);
    expect(moved.box!.west).toBe(ring.box!.west + 1);
    expect(moved.box!.east).toBe(ring.box!.east + 1);
  });

  it('範囲をずらすと西と東だけが動き、南と北は変わらない', () => {
    expect(shiftCellBox({ west: 1, east: 5, south: 2, north: 6 }, 10)).toEqual({
      west: 11,
      east: 15,
      south: 2,
      north: 6,
    });
    expect(shiftCellBox({ west: 1, east: 5, south: 2, north: 6 }, -3)).toEqual({
      west: -2,
      east: 2,
      south: 2,
      north: 6,
    });
  });

  it('外接矩形は、辺で接すれば触れ、どちらかの軸で離れれば触れない', () => {
    const a = { west: 0, east: 10, south: 0, north: 10 };
    expect(cellBoxesTouch(a, { west: 10, east: 20, south: 0, north: 10 })).toBe(true);
    expect(cellBoxesTouch(a, { west: 20, east: 30, south: 0, north: 10 })).toBe(false);
    expect(cellBoxesTouch(a, { west: 0, east: 10, south: 20, north: 30 })).toBe(false);
    expect(cellBoxesTouch(a, { west: -30, east: -20, south: -30, north: -20 })).toBe(false);
  });

  it('空の輪の外接矩形は無く、頂点 1 つの輪の外接矩形はその点になる', () => {
    expect(toCellRing([]).box).toBeUndefined();
    const single = toCellRing([c(3, 4)]);
    expect(single.box).toEqual({
      west: single.cells[0]!.lon,
      east: single.cells[0]!.lon,
      south: single.cells[0]!.lat,
      north: single.cells[0]!.lat,
    });
  });
});

describe('頂点の少ない外周（変異検査）', () => {
  it('外周の頂点が 3 つ未満なら、線分の上に乗る輪でも中には居ないと読む', () => {
    expect(ringLiesWithinRing([c(0, 0), c(10, 0)], [c(2, 0), c(8, 0)])).toBe(false);
    expect(ringLiesWithinRing([c(5, 5)], rect(0, 0, 10, 10))).toBe(false);
    expect(ringLiesWithinRing([], rect(0, 0, 10, 10))).toBe(false);
  });
});

describe('接点より手前の区間と最後の区間（変異検査）', () => {
  it('外側から始まって境界に沿って入る輪は、交差ではなく外側を通ると読む', () => {
    // 最初の辺は外周の左辺の延長上を南から進み、左辺に沿って入る。
    // 交差はしておらず、外側を通る区間があるだけである。
    const inner: GeoRing = [c(0, -6), c(0, 4), c(-6, 4)];
    expect(ringContainment(toCellRing(rect(0, 0, 10, 10)), toCellRing(inner))).toBe(
      RING_CONTAINMENT.Outside,
    );
  });

  it('凹んだ外周で、最後の接点から先の区間が外を通れば収まっていない', () => {
    // U 字の外周。内側の三角形の辺は切り欠きの角に触れてから外を通り、
    // その区間が最後の接点より先にある。
    const outer: GeoRing = [
      c(0, 0), c(12, 0), c(12, 12), c(8, 12), c(8, 4), c(4, 4), c(4, 12), c(0, 12),
    ];
    const inner: GeoRing = [c(4, 1), c(-4, -1), c(12, 3)];
    expect(ringContainment(toCellRing(outer), toCellRing(inner))).toBe(RING_CONTAINMENT.Outside);
    expect(ringStrictlyContains(outer, inner)).toBe(false);
  });
});

describe('1 セルの辺を共有する輪（変異検査）', () => {
  const cellRing = (pts: [number, number][]): CellRing => {
    const cells = pts.map(([lon, lat]) => ({ lon, lat }));
    return {
      cells,
      box: {
        west: Math.min(...cells.map((p) => p.lon)),
        east: Math.max(...cells.map((p) => p.lon)),
        south: Math.min(...cells.map((p) => p.lat)),
        north: Math.max(...cells.map((p) => p.lat)),
      },
    };
  };

  it('1 セル四方の同じ形は、頂点の回る向きが逆でも重なる', () => {
    // 共有する辺は長さ 1 セルで、逆向き同士の内積はちょうど -1 になる。
    const a = cellRing([[0, 0], [1, 0], [1, 1], [0, 1]]);
    const b = cellRing([[0, 0], [0, 1], [1, 1], [1, 0]]);
    expect(sharesEdgeOnSameSide(a, b)).toBe(true);
    expect(landsOverlap([a], [b])).toBe(true);
  });
});
