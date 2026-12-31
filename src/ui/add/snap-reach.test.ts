import { describe, expect, it } from 'vitest';

import { createCoordinate as C } from '../../domain/coordinate';
import { SNAP_MAX_WORLD_DEGREES, snapRadiusPx } from '../../domain/editing/snap';
import { firstPointWithin } from '../../domain/world-ring/circling-draft';
import { pressedPole } from '../../domain/world-ring/pole-press';
import { screenToWorld } from '../../render/vtransform';
import type { ScreenToWorld } from '../shell/tool-ports';

import { poleReachDeg, snapReachDeg } from './snap-reach';

const project = (zoom: number, centerLon = 0): ScreenToWorld => (x, y) =>
  screenToWorld({ x, y }, { centerLon, centerLat: 0, zoom }, { widthCss: 800, heightCss: 600, devicePixelRatio: 1 });
const click = { clientX: 300, clientY: 140 };
const snap = { enabled: true, vertex: true, tolerancePx: 50 };

describe('B1312: 地図上の吸着距離の上限', () => {
  it('全体表示で大きな許容範囲でも、離れた点を一周の閉じ点にしない', () => {
    const points = [C(-150, 40), C(-60, 40), C(30, 40), C(100, 40)];
    const reach = snapReachDeg(project(800 / 360), 50, click.clientX, click.clientY);
    expect(firstPointWithin(points, C(-162, 40), reach)).toBeNull();
    expect(firstPointWithin(points, C(-155, 40), reach)).not.toBeNull();
    expect(reach).toBeCloseTo(SNAP_MAX_WORLD_DEGREES, 10);
  });

  it.each([1, 800 / 360, 6.778, 7, 12, 128])('倍率 %s で共通の半径と一致する', (zoom) => {
    for (const px of [1, 12, 50]) {
      const expected = snapRadiusPx(px, zoom) / zoom;
      // 日付変更線の外の周でも同じ距離。
      for (const center of [0, 540, -540]) {
        const world = project(zoom, center);
        expect(snapReachDeg(world, px, click.clientX, click.clientY)).toBeCloseTo(expected, 10);
        expect(poleReachDeg(world, { ...snap, tolerancePx: px }, click)).toBeCloseTo(expected, 10);
      }
    }
  });

  it('極から離れた点は極にならず、近い点・地図の外は極のまま', () => {
    const reach = poleReachDeg(project(800 / 360), snap, click);
    for (const side of [1, -1]) {
      expect(pressedPole(C(30, side * 78), reach)).toBeUndefined();
      expect(pressedPole(C(30, side * 85), reach)).toEqual(C(30, side * 90));
      expect(pressedPole({ lon: 30, lat: side * 96 }, reach)).toEqual(C(30, side * 90));
    }
  });

  it('吸着OFF・Ctrl・倍率0では極から内側へ範囲を広げない', () => {
    expect(poleReachDeg(project(1), { ...snap, enabled: false }, click)).toBe(0);
    expect(poleReachDeg(project(1), snap, { ...click, ctrlKey: true })).toBe(0);
    expect(snapReachDeg(project(0), 50, click.clientX, click.clientY)).toBe(0);
    expect(pressedPole(C(0, 89), 0)).toBeUndefined();
    expect(pressedPole({ lon: 0, lat: 96 }, 0)).toEqual(C(0, 90));
  });
});
