import { describe, expect, it, vi } from 'vitest';

import { createCoordinate as C } from '../coordinate';
import { pressedPole, readOutlinePress } from './pole-press';

describe('pressedPole', () => {
  it.each([
    [96, 0, 90], [90, 0, 90], [89.9, 0, undefined], [89.5, 1, 90], [88.9, 1, undefined],
    [-200, 0, -90], [-89.5, 1, -90], [0, 1, undefined],
    // 広い範囲を表示しているときも、頂点への吸着と同じ 7.4 度より離れた所は極として扱わない。
    [82.65, 40, 90], [82.55, 40, undefined],
  ])('緯度 %d 度、近さ %d 度なら %s', (lat, reach, pole) => {
    expect(pressedPole(C(37, lat), reach)).toEqual(pole === undefined ? undefined : C(37, pole));
  });
});

describe('readOutlinePress', () => {
  const near = (lat: number) => ({ coordinate: C(1, lat) });
  it('地図の中では、近くの頂点への吸着が極より先', () => {
    expect(readOutlinePress(C(0, 89), 2, () => near(88))).toEqual({ point: C(0, 89), near: near(88) });
    expect(readOutlinePress(C(0, 89), 2, () => null)).toEqual({ point: C(0, 90), near: null });
  });
  it('地図の外では、極の頂点にだけ吸着する', () => {
    const nearest = vi.fn(() => near(88));
    expect(readOutlinePress(C(0, 95), 2, nearest)).toEqual({ point: C(0, 90), near: null });
    expect(nearest).toHaveBeenCalledWith(C(0, 90));
    expect(readOutlinePress(C(0, 95), 2, () => near(90))).toEqual({ point: C(0, 90), near: near(90) });
  });
});
