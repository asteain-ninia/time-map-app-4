// 同じ座標を繰り返し読むときにも、格子・折り返し・元の値の扱いを変えない。
import { expect, it } from 'vitest';
import { samePointKey, storedCoordinate } from './seam';
import type { WorldCoordinate } from '../coordinate';

function uncached(point: WorldCoordinate): string {
  const stored = storedCoordinate(point);
  return `${String(stored.lon)},${String(stored.lat)}`;
}

it('同じ参照、別の参照、経度の別表記、格子の両側でも、計算した鍵と同じ', () => {
  let seed = 208;
  const next = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 4000; i += 1) {
    const point = { lon: next() * 1080 - 540, lat: next() * 180 - 90 };
    const expected = uncached(point);
    expect(samePointKey(point)).toBe(expected);
    expect(samePointKey(point)).toBe(expected);
    expect(samePointKey({ ...point })).toBe(expected);
    expect(samePointKey({ lon: point.lon + 360, lat: point.lat })).toBe(uncached({ lon: point.lon + 360, lat: point.lat }));
  }
  for (const lon of [-540, -180, -0, 0, 179.99999994, 179.99999996, 180, 540]) {
    for (const lat of [-90, -0, 0, 0.00000004, 0.00000006, 90]) {
      const point = { lon, lat };
      expect(samePointKey(point)).toBe(uncached(point));
      expect(samePointKey(point)).toBe(uncached(point));
    }
  }
});

it('呼び手が同じ plain object の値を替えた場合に古い鍵を返さない', () => {
  const point = { lon: 180, lat: 1 };
  expect(samePointKey(point)).toBe('-180,1');
  point.lon = 179;
  expect(samePointKey(point)).toBe('179,1');
  point.lat = 2;
  expect(samePointKey(point)).toBe('179,2');
  point.lon = -181;
  expect(samePointKey(point)).toBe('179,2');
  expect(samePointKey(point)).toBe(uncached(point));
});
