// 一周の海岸線と多くの島を持つ形の検査が、輪の組ごとに輪を読み直さないこと（B820）。時間ではなく、輪を読み込んだ
// 回数で確認する。
import { describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ courses: 0 }));
vi.mock('./geometry/ring-flaws', async (original) => {
  const real = await original<typeof import('./geometry/ring-flaws')>();
  return {
    ...real,
    ringCoordinates: (...args: Parameters<typeof real.ringCoordinates>) => {
      work.courses += 1;
      return real.ringCoordinates(...args);
    },
  };
});

import { createCoordinate } from './coordinate';
import { asRingId, asVertexId } from './ids';
import { createShape, createTerritoryRing } from './ring';
import { validateGeometry } from './ring-hierarchy';
import { createVertex, createVertexStore, type Vertex } from './vertex';

/** 南極の海岸線と、その沖の三角の島 `count` 個。最後の島だけ、`last` の緯度に置く。 */
function coastWithIslands(count: number, last = -60) {
  const vertices: Vertex[] = [];
  const ring = (id: string, at: readonly (readonly [number, number])[], side?: 'south') => {
    const own = at.map(([lon, lat], i) => createVertex(asVertexId(`${id}-${String(i)}`), createCoordinate(lon, lat)));
    vertices.push(...own);
    return createTerritoryRing(asRingId(id), own.map((v) => v.id), undefined, side);
  };
  const shape = createShape([
    ring('coast', [[-120, -70], [0, -70], [120, -70]], 'south'),
    ...Array.from({ length: count }, (_, i) => {
      const [west, south] = [-170 + (i * 340) / count, i === count - 1 ? last : -60];
      return ring(`i${String(i)}`, [[west, south], [west + 1, south], [west, south + 1]]);
    }),
  ]);
  return { shape, store: createVertexStore(vertices) };
}

const reads = (count: number): number => {
  const { shape, store } = coastWithIslands(count);
  work.courses = 0;
  expect(validateGeometry(shape, store).violations).toEqual([]);
  return work.courses;
};

describe('一周の海岸線と多くの島の検査', () => {
  it('輪を読む数は、島の数に比例する', () => {
    expect(reads(40) - reads(20)).toBe(reads(60) - reads(40));
    expect(reads(40)).toBeLessThanOrEqual(2 * 41);
  });

  it('海岸線に重なる島は見つける', () => {
    const { shape, store } = coastWithIslands(20, -70.5);
    expect(validateGeometry(shape, store).violations).toHaveLength(1);
  });
});
