import { describe, expect, it } from 'vitest';

import type { GeoRing } from '../domain/geometry/types';

import { lodToleranceForZoom, simplifyRing } from './feature-layer';

// 波幅と高さをそれぞれ独立に ±50% 変える、固定した乱数列。
function randomOf(seed: number): () => number {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

/** 東へ進む波状の海岸を作り、南側の陸の輪で閉じる。終点は始点と重ねない。 */
function waveRing(waves: number, samples: number, width: number, height: number): GeoRing {
  const random = randomOf(47291);
  const sizes = Array.from({ length: waves }, () => ({
    width: width * (0.5 + random()),
    height: height * (0.5 + random()),
  }));
  const west = -sizes.reduce((total, w) => total + w.width, 0) / 2;
  const points: GeoRing[number][] = [];
  let lon = west;
  for (const size of sizes) {
    for (let j = 0; j < samples; j += 1) {
      const t = j / samples;
      points.push({ lon: lon + size.width * t, lat: size.height * Math.sin(2 * Math.PI * t) });
    }
    lon += size.width;
  }
  points.push({ lon, lat: 0 }, { lon, lat: -5 }, { lon: west, lat: -5 });
  return points;
}

function distanceSquared(p: GeoRing[number], a: GeoRing[number], b: GeoRing[number]): number {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const norm = dx * dx + dy * dy;
  const x = p.lon - a.lon;
  const y = p.lat - a.lat;
  const t = norm === 0 ? 0 : Math.max(0, Math.min(1, (x * dx + y * dy) / norm));
  return (x - t * dx) ** 2 + (y - t * dy) ** 2;
}

describe('B1079 うねる海岸の間引き上限', () => {
  it.each([
    // 上限で未検査区間を全部残す版では 1525 / 14504 / 27059 点残る独立したテストデータ。距離による
    // 間引きも使う版は 408 / 448 / 1542 点。残る具体的な点には依存せず、余裕を持たせる。
    { waves: 100, samples: 20, width: 0.8, height: 0.3, zoom: 2, cap: 700 },
    { waves: 100, samples: 200, width: 0.8, height: 0.3, zoom: 2, cap: 1000 },
    { waves: 300, samples: 100, width: 0.4, height: 0.16, zoom: 4, cap: 3000 },
  ])('倍率$zoom、$waves 波× $samples 点では上限後も間引き、誤差を守る', ({ waves, samples, width, height, zoom, cap }) => {
    const source = waveRing(waves, samples, width, height);
    const tolerance = lodToleranceForZoom(zoom);
    const simplified = simplifyRing(source, tolerance);

    expect(simplified.length).toBeGreaterThanOrEqual(3);
    const index = new Map(source.map((p, i) => [p, i]));
    const kept = simplified.map((p) => index.get(p) ?? -1);
    expect(kept[0]).toBe(0);
    expect(kept.at(-1)).toBe(source.length - 1);
    expect(kept.every((i, j) => j === 0 || i > kept[j - 1]!)).toBe(true);

    // 対応する元の頂点から、残した両端の有限線分への距離を確かめる。元の折れ線は両端を結ぶので、
    // その線分の任意の点にも元の折れ線の同じ射影位置が存在し、逆方向の距離もこの上限以内になる。
    let max = 0;
    for (let j = 1; j < kept.length; j += 1) {
      const start = kept[j - 1]!;
      const end = kept[j]!;
      for (let i = start + 1; i < end; i += 1) {
        max = Math.max(max, distanceSquared(source[i]!, source[start]!, source[end]!));
      }
    }
    expect(Math.sqrt(max) * zoom).toBeLessThanOrEqual(0.5 + 1e-10);
    expect(simplified.length).toBeLessThanOrEqual(cap);
  });
});
