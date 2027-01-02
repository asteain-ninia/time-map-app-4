// 重なりの解決の後に、境の途中に乗る頂点を探す処理量（B490・B820）。時間ではなく、頂点と辺の組を調べた回数と、面の
// 頂点を数え直した回数で見る。面の頂点が全部切り口になる海岸線と、歴史の錨の多い面で、組の数だけ調べないことを
// 保証する。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ pairs: 0, lists: 0 }));
vi.mock('../geo/longitude', async (original) => {
  const real = await original<typeof import('../geo/longitude')>();
  return {
    ...real,
    wrapLonDeg: (...args: Parameters<typeof real.wrapLonDeg>) => {
      work.pairs += 1;
      return real.wrapLonDeg(...args);
    },
  };
});
vi.mock('../feature', async (original) => {
  const real = await original<typeof import('../feature')>();
  return {
    ...real,
    referencedVertexIds: (...args: Parameters<typeof real.referencedVertexIds>) => {
      work.lists += 1;
      return real.referencedVertexIds(...args);
    },
  };
});

import { createCoordinate } from '../coordinate';
import { fid, history, leafTile } from '../deletion/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { withLeafShape, type LeafFeature } from '../feature';
import { finishProcessSteps } from '../finish-steps';
import { anchorLonToRef } from '../geo/seam';
import { asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { followHoldersByYear, newlyCited, shareResolvedCorners } from './connect-new-borders';
import { edgesNearSpots, existsDuring, shareOnBorders, sortedSpots } from './share-on-borders';

const calendar = getCalendar('gregorian');
const T = timePointYear(1000);

/** 決まった種の乱数（0 以上 1 未満）。 */
function randomOf(seed: number): () => number {
  let s = seed;
  return () => (s = (Math.imul(1664525, s) + 1013904223) >>> 0) / 4294967296;
}

const vertexAt = (id: string, lon: number, lat: number): Vertex =>
  createVertex(asVertexId(id), createCoordinate(Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6));

/** 世界を一周する、頂点 `count` 個の海岸線。 */
function coastline(count: number): { readonly feature: LeafFeature; readonly vertices: readonly Vertex[] } {
  const random = randomOf(7);
  const vertices = Array.from({ length: count }, (_, i) => vertexAt(`c${String(i)}`, -180 + (360 * i) / count, -75 + 2 * random()));
  const ring = createTerritoryRing(asRingId('c'), vertices.map((v) => v.id), undefined, 'south');
  return { feature: withLeafShape(leafTile('c', 0, 0, 1, 1).feature as LeafFeature, createShape([ring])), vertices };
}

beforeEach(() => {
  work.pairs = 0;
  work.lists = 0;
});

describe('切り口を隣の境に入れる仕事の量', () => {
  it('海岸線の全部の頂点が切り口でも、離れた頂点と辺の組を見ず、頂点の一覧を頂点ごとに作り直さない', () => {
    const { feature, vertices } = coastline(4000);
    // 海岸線の引いていない切り口も 1 つ混ぜて、海岸線を調べさせる。
    const island = leafTile('i', 0, -50, 10, 10);
    const histories = [
      history('c', [{ year: 1000, features: [feature], vertices: [...vertices] }]),
      history('i', [{ year: 1000, features: [island.feature], vertices: island.vertices }]),
    ];
    const corners = newlyCited([], histories);
    expect(corners.size).toBe(4004);
    work.lists = 0;
    expect(finishProcessSteps(shareResolvedCorners(histories, corners, T, calendar, () => asVertexId('n'), existsDuring(histories, calendar)))).toBe(histories);
    expect(work.pairs).toBeGreaterThan(0);
    expect(work.pairs).toBeLessThan(4000 * 40);
    expect(work.lists).toBeLessThan(10);
  });

  it('切り口を持つ歴史の錨が 2 倍になっても、見る組は 2 倍ほどで済む', () => {
    const pairsWith = (anchors: number): number => {
      // d は b の角 1 つを内側に含み、b の角を引いていない。
      const entries = (id: string, corner: number) => {
        const tile = leafTile(id, corner, corner, 10, 10);
        return Array.from({ length: anchors }, (_, i) => ({ year: 1000 + i, features: [tile.feature], vertices: tile.vertices }));
      };
      const histories = [history('b', entries('b', 0)), history('d', entries('d', 5))];
      const corners = new Map(entries('b', 0)[0]!.vertices.map((v) => [v.id, new Set([fid('b')])]));
      work.pairs = 0;
      finishProcessSteps(shareResolvedCorners(histories, corners, T, calendar, () => asVertexId('n'), existsDuring(histories, calendar)));
      return work.pairs;
    };
    const few = pairsWith(100);
    expect(few).toBeGreaterThan(0);
    expect(pairsWith(200) / few).toBeLessThan(2.6);
  });
});

describe('角が別々の年に動く面を、隣の境に接して置く', () => {
  /** a の東の角 `count` 個は b の西の辺の途中にあり、`yearOf` の年に離れる。a の角を配るときの区切りの数。 */
  const stepsOf = (count: number, yearOf: (i: number) => number): number => {
    const face = (year: number) => {
      const east = Array.from({ length: count }, (_, i) => vertexAt(`e${String(i)}`, year >= yearOf(i) ? -2 - i / 100 : 0, i / 2));
      const vertices = [vertexAt('sw', -20, -1), ...east, vertexAt('nw', -20, count)];
      const ring = createTerritoryRing(asRingId('a'), vertices.map((v) => v.id));
      return { year, features: [withLeafShape(leafTile('a', 0, 0, 1, 1).feature as LeafFeature, createShape([ring]))], vertices };
    };
    const b = leafTile('b', 0, -10, 20, count + 20);
    const moves = [...new Set(Array.from({ length: count }, (_, i) => yearOf(i)))];
    const histories = [
      history('a', [1000, ...moves].map(face)),
      history('b', Array.from({ length: 200 }, (_, i) => ({ year: 1000 + i, features: [b.feature], vertices: b.vertices }))),
    ];
    const placed = new Map(Array.from({ length: count }, (_, i) => [asVertexId(`e${String(i)}`), new Set([fid('a')])]));
    const run = shareOnBorders(histories, placed, T, calendar, () => asVertexId('n'));
    for (let steps = 0; ; steps += 1) {
      const step = run.next();
      if (step.done !== true) continue;
      const first = step.value.find((h) => h.featureId === fid('b'))!.series.entries[0]!.anchor.snapshot;
      expect(first.features.flatMap((f) => (f as LeafFeature).shape.rings[0]!.vertexIds)).toHaveLength(4 + count);
      return steps;
    }
  };

  it('離れる年が同じ角はまとめて 1 度に配り、年が違えば年ごとに区切る', () => {
    // 境にいる間と、離れた後の 2 つの期間に分かれる。
    expect(stepsOf(12, () => 1010)).toBe(2);
    expect(stepsOf(12, (i) => 1010 + 10 * (i >> 1))).toBe(12);
    expect(stepsOf(12, (i) => 1010 + 10 * i)).toBe(24);
  });
});

describe('隣が前から持つ頂点を、歴史の錨の多い面に入れる', () => {
  it('離れた地物の歴史の錨を、面の歴史の錨ごとに全部は読み直さない', () => {
    const anchors = 200;
    const face = leafTile('a', 0, 0, 10, 10);
    const tile = (id: string, lon: number) => leafTile(id, lon, 2, 10, 4);
    const entries = (t: ReturnType<typeof leafTile>) =>
      Array.from({ length: anchors }, (_, i) => ({ year: 1000 + i, features: [t.feature], vertices: t.vertices }));
    let reads = 0;
    /** 歴史の錨の中身を読んだ回数を数える記録。 */
    const counted = (source: FeatureHistory): FeatureHistory => ({
      ...source,
      series: {
        entries: source.series.entries.map((entry) => ({
          ...entry,
          get anchor() {
            reads += 1;
            return entry.anchor;
          },
        })),
      },
    });
    const a = history('a', entries(face));
    const histories = [a, history('b', entries(tile('b', 10))), counted(history('far', entries(tile('far', 100))))];
    const after = finishProcessSteps(followHoldersByYear([], histories, fid('a'), T, calendar, existsDuring(histories, calendar)));
    expect(after[0]!.series.entries.every(({ anchor }) => (anchor.snapshot.features[0] as LeafFeature).shape.rings[0]!.vertexIds.length === 6)).toBe(true);
    // 面の歴史の錨ごとに全部を読むと、200 × 200 回を超える。
    expect(reads).toBeLessThan(anchors * 5);
  });
});

describe('輪の辺のそばにある頂点', () => {
  it('経度で分けた表を使っても、全部の組を見たときと同じ頂点と辺を、同じ順で返す', () => {
    let found = 0;
    for (let seed = 1; seed <= 150; seed += 1) {
      const random = randomOf(seed * 7919);
      const west = [-180, 170, -10, 100][seed % 4]!;
      const wide = [3, 25, 200][seed % 3]!;
      const lon = (): number => {
        const at = west + random() * wide;
        // 日付変更線の上の点は、-180 とも 180 とも書かれる。
        return random() < 0.05 ? (random() < 0.5 ? -180 : 180) : at >= 180 ? at - 360 : at;
      };
      const ring = Array.from({ length: 12 }, (_, i) => vertexAt(`r${String(i)}`, lon(), random() * 4));
      const spots = sortedSpots(Array.from({ length: 400 }, (_, i) =>
        ({ id: asVertexId(`s${String(i % 300)}`), at: vertexAt('', lon(), random() * 4).coordinate })));
      const ids = ring.map((v) => v.id);
      const actual = edgesNearSpots(createTerritoryRing(asRingId('r'), ids), createVertexStore(ring), spots);
      const expected = new Map<string, number[]>();
      ring.forEach(({ coordinate: a }, i) => {
        const b = ring[(i + 1) % ring.length]!.coordinate;
        const bLon = anchorLonToRef(b.lon, a.lon);
        for (const { id, at } of spots) {
          if (at.lat < Math.min(a.lat, b.lat) - 1e-6 || at.lat > Math.max(a.lat, b.lat) + 1e-6) continue;
          const middle = (a.lon + bLon) / 2;
          if (Math.abs(at.lon - anchorLonToRef(middle, at.lon)) > Math.abs(bLon - a.lon) / 2 + 1e-6) continue;
          const edges = expected.get(id);
          if (edges === undefined) expected.set(id, [i]);
          else if (edges.at(-1) !== i) edges.push(i);
        }
      });
      expect([...actual]).toEqual([...expected]);
      found += actual.size;
    }
    expect(found).toBeGreaterThan(10_000);
  });
});
