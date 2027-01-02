import { describe, expect, it } from 'vitest';

import { checkMultiPolygonInvariants } from '../domain/geometry/invariants';
import type { GeoRing } from '../domain/geometry/types';

import { simplifyRing } from './feature-layer';

type Point = GeoRing[number];

// 直線ではなく有限の線分への距離。端を越える場合は、その端との距離になる。
function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(p.lon - a.lon, p.lat - a.lat);
  const along = ((p.lon - a.lon) * dx + (p.lat - a.lat) * dy) / length;
  if (along <= 0) return Math.hypot(p.lon - a.lon, p.lat - a.lat);
  if (along >= length) return Math.hypot(p.lon - b.lon, p.lat - b.lat);
  return Math.abs((p.lon - a.lon) * dy - (p.lat - a.lat) * dx) / length;
}

// 残った各辺について、飛ばした元の頂点が許容距離内かを確かめる。
// 点の順序・始終点も固定する。距離の判定に実装の計算は使わない。
function maximumSkippedDistance(raw: GeoRing, kept: GeoRing): number {
  expect(kept.length).toBeGreaterThanOrEqual(3);
  expect(kept[0]).toBe(raw[0]);
  expect(kept.at(-1)).toBe(raw.at(-1));
  const indices = new Map(raw.map((point, i) => [point, i]));
  let previous = 0;
  let maximum = 0;
  for (let j = 1; j < kept.length; j += 1) {
    const next = indices.get(kept[j]!);
    if (next === undefined || next <= previous) throw new Error('元の頂点の順序ではない');
    for (let i = previous + 1; i < next; i += 1) {
      maximum = Math.max(maximum, segmentDistance(raw[i]!, kept[j - 1]!, kept[j]!));
    }
    previous = next;
  }
  return maximum;
}

function sawtoothRing(n: number, height: number): GeoRing {
  // x が単調に増える海岸線と、それより南にある長方形の 3 辺。
  // 先頭を末尾で繰り返さず、世界の 1 周よりも十分狭い正当な面を作る。
  return [
    ...Array.from({ length: n - 2 }, (_, i) => ({
      lon: -80 + 160 * i / (n - 3),
      lat: height * (i % 2),
    })),
    { lon: 80, lat: -5 }, { lon: -80, lat: -5 },
  ];
}

function simplifyWithReadLimit(raw: GeoRing, tolerance: number) {
  // 逐次の座標取得回数で処理量を確認する（実行時間・CPU 負荷には依存しない）。16×n の
  // 区間検査のほか、端点の取得・結果の抽出・代替の間引きにも余裕を持たせる。
  const limit = 32 * raw.length;
  let reads = 0;
  const counted = new Proxy(raw, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads += 1;
        // 上限を外す変異を試す際も、二次時間の処理を最後まで走らせない。
        if (reads > limit) throw new Error(`輪の取得回数が上限を超えた: ${reads} > ${limit}`);
      }
      return Reflect.get(target, key, receiver);
    },
  });
  const kept = simplifyRing(counted, tolerance);
  return { kept, reads, limit };
}


describe('B1079: 間引きの端と作り直した区間',()=>{
  it('4点目を残した後も、省いた点を新しい辺から測り直す',()=>{
    // A-E の近くにすべての点が入るが、第 3 点 B と第 4 点 C を残すと、C-E から D までは 1 度を
    // 超える。
    const [a,b,c,d,e]=[
      {lon:0,lat:0},{lon:-0.25,lat:-0.965},{lon:-0.83,lat:-0.15},
      {lon:-0.09,lat:0.99},{lon:0.14,lat:0},
    ] as const;
    const ring=[a,b,c,d,e],tolerance=1;
    expect(checkMultiPolygonInvariants([[ring]])).toEqual([]);
    expect(Math.max(...ring.slice(1,-1).map(p=>segmentDistance(p,a,e)))).toBeLessThan(tolerance);
    expect(segmentDistance(d,c,e)).toBeGreaterThan(tolerance);
    for(const direction of [ring,[...ring].reverse()]){
      const kept=simplifyRing(direction,tolerance);
      expect(maximumSkippedDistance(direction,kept)).toBeLessThanOrEqual(tolerance+1e-10);
      expect(kept).toContain(d);
    }
  });
  it('始点と同じ座標の終点を明示した輪は、面積を消さないよう元の輪をそのまま返す',()=>{
    const a={lon:0,lat:0},b={lon:0.1,lat:0},c={lon:0.1,lat:0.1},d={lon:0,lat:0.1};
    const explicit=[a,b,c,d,{...a}],sameObject=[a,b,c,d,a];
    expect(explicit.at(-1)).not.toBe(a);
    expect(simplifyRing(explicit,1)).toBe(explicit);
    expect(simplifyRing(sameObject,1)).toBe(sameObject);
    const implicit=[a,b,c,d];
    const kept=simplifyRing(implicit,1);
    expect(kept).toHaveLength(3);
    expect(maximumSkippedDistance(implicit,kept)).toBeLessThanOrEqual(1);
  });
  it('有限でも計算途中で桁があふれる、座標範囲外の輪は短くして失わない',()=>{
    // 通常の座標生成では許されない大きさの構造型入力。距離計算で Inf/Inf になって候補を選べない。
    const ring:GeoRing=[{lon:0,lat:0},{lon:1e200,lat:1},{lon:2e200,lat:2},{lon:3e200,lat:3}];
    expect(ring.every(p=>Number.isFinite(p.lon)&&Number.isFinite(p.lat))).toBe(true);
    expect(simplifyRing(ring,1)).toBe(ring);
  });
});

describe('B1079: 線分の端と間引きの仕事量を守る', () => {
  it('4 万点ののこぎり形でも頂点を読み直す回数に上限を持つ', () => {
    const ring = sawtoothRing(40_000, 0.6);
    const tolerance = 0.1;
    expect(checkMultiPolygonInvariants([[ring]])).toEqual([]);
    const { kept, reads, limit } = simplifyWithReadLimit(ring, tolerance);
    expect(reads).toBeLessThanOrEqual(limit);
    expect(maximumSkippedDistance(ring, kept)).toBeLessThanOrEqual(tolerance + 1e-10);
    // 尖った点を勝手に全部落として「速く」する変化も認めない。
    expect(kept.length).toBeGreaterThan(ring.length / 2);
  });

  it('同じ点数の直線的な輪なら少数の点で表せる', () => {
    const ring = sawtoothRing(40_000, 0);
    const { kept, reads, limit } = simplifyWithReadLimit(ring, 0.1);
    expect(reads).toBeLessThanOrEqual(limit);
    expect(kept).toHaveLength(4);
    expect(maximumSkippedDistance(ring, kept)).toBeLessThan(1e-10);
  });

  it('直線の延長上の突端は許容距離の外なら落とさない（逆向きも）', () => {
    // A→B の延長上に近い C は、無限直線からは約 0.38 度だが、有限の辺 A→B からは約 1 度。C を
    // 省くと半画素の条件を満たさなくなる。
    const a = { lon: 0, lat: 0 };
    const c = { lon: 3.99, lat: 11 };
    const b = { lon: 4, lat: 10 };
    const ring = [a, c, b, { lon: 3, lat: -3 }, { lon: 0, lat: -3 }];
    const tolerance = 0.5;
    expect(checkMultiPolygonInvariants([[ring]])).toEqual([]);
    expect(segmentDistance(c, a, b)).toBeGreaterThan(tolerance);
    expect(Math.abs(c.lon * b.lat - c.lat * b.lon) / Math.hypot(b.lon, b.lat)).toBeLessThan(tolerance);
    for (const direction of [ring, [...ring].reverse()]) {
      const kept = simplifyRing(direction, tolerance);
      expect(maximumSkippedDistance(direction, kept)).toBeLessThanOrEqual(tolerance + 1e-10);
      expect(kept).toContain(c);
    }
  });
});
