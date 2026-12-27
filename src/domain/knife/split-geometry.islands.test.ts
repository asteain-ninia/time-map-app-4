// 飛び地のある面を開いた分断線で分けると、線を描いた所だけが切れること（B69）。線が通らない島は割れず、元の地物に残る。
import { describe, expect, it } from 'vitest';

import type { GeoMultiPolygon } from '../geometry/index';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { coord, drawn, hole, leaf, store, territory } from '../ring-edit/fixtures';
import { pointInPolygon, POINT_LOCATION } from '../geometry/index';
import { wrapLonDeg } from '../geo/longitude';
import { quantizeScalar } from '../geometry/quantize';
import type { SplitOutline } from './islands';
import { createOpenKnifeLine } from './knife-line';
import { checkSplittable, executeSplit, SPLIT_CHECK_STATUS, SPLIT_REJECT } from './split-geometry';

type Point = readonly [number, number];
type Outline = { readonly points: readonly Point[]; readonly holeOf?: number };
const box = (west: number, east: number, south: number, north: number): Outline => ({
  points: [[west, south], [east, south], [east, north], [west, north]],
});
const country = (...rings: readonly Outline[]) => ({
  vertices: store(...rings.flatMap(({ points }, i) => points.map(([lon, lat], j): [string, number, number] => [`${i}-${j}`, lon, lat]))),
  feature: leaf('F', rings.map(({ points, holeOf }, i) => {
    const ids = points.map((_, j) => `${i}-${j}`);
    return holeOf === undefined ? territory(`r${i}`, ids) : hole(`r${i}`, ids, `r${holeOf}`);
  })),
});
const split = (rings: readonly Outline[], line: readonly Point[]) => {
  const { feature, vertices } = country(...rings);
  const knife = createOpenKnifeLine(drawn(line));
  const check = checkSplittable(feature, vertices, knife);
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) return { reason: check.reason, areas: [], cuts: [], beyond: false };
  const result = executeSplit(feature, vertices, knife)!;
  return {
    reason: undefined,
    areas: result.pieces!.map((p) => p.area),
    cuts: result.edgeCuts.map(({ coordinate: { lon, lat } }) => `${lon},${lat}`).sort(),
    beyond: result.cutsBeyondLine === true,
  };
};
const at = (areas: readonly GeoMultiPolygon[], [lon, lat]: Point): number =>
  areas.findIndex((mp) => mp.some((poly) => pointInPolygon(coord(lon, lat), poly) === POINT_LOCATION.Inside));
const planar = (mp: GeoMultiPolygon): number =>
  mp.reduce((sum, [outer, ...holes]) => sum + Math.abs(planarRingSignedAreaX2(outer!)) / 2 - holes.reduce((h, r) => h + Math.abs(planarRingSignedAreaX2(r)) / 2, 0), 0);

describe('線が通らない島は割れない（B69）', () => {
  const WEST: Outline = { points: [[0, 0], [4, 0], [2, 4]] };
  const EAST: Outline = { points: [[8, 0], [12, 0], [10, 4]] };

  it('線を延ばした先にある島は割れず、切り口は線を描いた島にだけできる', () => {
    const { areas, cuts, beyond } = split([WEST, EAST], [[-1, 1], [5, 1]]);
    expect(areas).toHaveLength(2);
    expect(at(areas, [10, 0.5])).toBe(at(areas, [10, 2]));
    expect(at(areas, [2, 0.5])).not.toBe(at(areas, [2, 2]));
    expect(cuts).toEqual(['0.5,1', '3.5,1']);
    expect(beyond).toBe(false);
    expect(areas.reduce((sum, mp) => sum + planar(mp), 0)).toBeCloseTo(16, 9);
  });

  it('割れない島は、線のどちら側にあっても、切った所の大きいほうに付く', () => {
    const main = box(0, 10, 0, 10);
    const [north, south] = [box(2, 4, 20, 22), box(2, 4, -22, -20)];
    const { areas } = split([main, north, south], [[-1, 7], [11, 7]]);
    const larger = at(areas, [5, 1]);
    expect([at(areas, [3, 21]), at(areas, [3, -21])]).toEqual([larger, larger]);
    expect(at(areas, [5, 9])).toBe(1 - larger);
  });

  it('線が 2 つの島を通ると、線の同じ側どうしが同じ片になる', () => {
    for (const line of [[[-1, 1], [13, 1]], [[13, 1], [-1, 1]]] as const) {
      const { areas, cuts } = split([WEST, EAST], line);
      expect(at(areas, [2, 0.5])).toBe(at(areas, [10, 0.5]));
      expect(at(areas, [2, 2])).toBe(at(areas, [10, 2]));
      expect(at(areas, [2, 2])).not.toBe(at(areas, [2, 0.5]));
      expect(cuts).toHaveLength(4);
    }
  });

  it('折り返す線でも、島ごとに線の左と右で分かれる', () => {
    // 南の島を東へ、折り返して北の島を西へ切る。線の左は、南の島では北側、北の島では南側。
    const { areas } = split([box(0, 10, 0, 10), box(0, 10, 20, 30)], [[-1, 5], [15, 5], [15, 25], [-1, 25]]);
    expect(at(areas, [5, 8])).toBe(at(areas, [5, 22]));
    expect(at(areas, [5, 2])).toBe(at(areas, [5, 28]));
    expect(at(areas, [5, 8])).not.toBe(at(areas, [5, 2]));
  });

  it('凹んだ本土の片方の腕だけを切ると、もう一方の腕は割れない', () => {
    const u: Outline = { points: [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]] };
    const { areas, cuts, beyond } = split([u, box(40, 44, 18, 22)], [[-1, 20], [12, 20]]);
    expect(at(areas, [25, 25])).toBe(at(areas, [25, 5]));
    expect(at(areas, [42, 21])).toBe(at(areas, [42, 19]));
    expect(cuts).toEqual(['0,20', '10,20']);
    expect(beyond).toBe(false);
  });

  it('1 つの島を 3 つに切る線では、隣り合う所が必ず別の片になる', () => {
    const u: Outline = { points: [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]] };
    // 左の腕を東へ切り、上を回って戻り、右の腕も東へ切る線と、下を回る線。
    for (const line of [
      [[-1, 20], [31, 20]],
      [[-1, 20], [15, 20], [15, 40], [40, 40], [40, 20], [15.5, 20]],
    ] as const) {
      const { areas } = split([u, box(50, 54, 0, 4)], line);
      const base = at(areas, [15, 5]);
      expect([at(areas, [5, 25]), at(areas, [25, 25])]).toEqual([1 - base, 1 - base]);
    }
  });

  it('湖の中で終わる線は、その湖のある島の中だけを延ばして切る', () => {
    const lake: Outline = { ...box(3, 7, 3, 7), holeOf: 0 };
    const { areas, cuts, beyond } = split([box(0, 10, 0, 10), lake, box(20, 25, 4, 6)], [[5, 5], [-1, 5]]);
    expect(beyond).toBe(true);
    expect(at(areas, [9, 1])).not.toBe(at(areas, [9, 9]));
    expect(at(areas, [22, 4.5])).toBe(at(areas, [22, 5.5]));
    expect(cuts).toEqual(['0,5', '10,5', '3,5', '7,5']);
  });

  it('端が島の中にある線と、どの島も通らない線は断る', () => {
    expect(split([WEST, EAST], [[-1, 1], [10, 1]]).reason).toBe(SPLIT_REJECT.DoesNotPierce);
    expect(split([WEST, EAST], [[5, 1], [7, 1]]).reason).toBe(SPLIT_REJECT.DoesNotPierce);
  });

  it.each<[string, readonly Point[], string]>([
    ['同じ道を戻る', [[-1, 5], [23, 5], [18, 5]], SPLIT_REJECT.ChordEmptiesSide],
    ['土地の中で終わる', [[-1, 5], [23, 5]], SPLIT_REJECT.DoesNotPierce],
    ['土地の中で自分と交わる', [[-1, 5], [24, 5], [24, 8], [22, 8], [22, -1]], SPLIT_REJECT.SelfIntersectingCut],
  ])('1 つの土地は分けられても、別の土地で%s線は、分割の全体を断る', (_, line, reason) => {
    const lands = [box(0, 10, 0, 10), box(20, 26, 0, 10)];
    for (const rings of [lands, [...lands].reverse()]) {
      expect(split(rings, line).reason).toBe(reason);
      expect(split(rings, [...line].reverse()).reason).toBe(reason);
    }
  });

  it.each<[string, readonly Point[], string]>([
    ['同じ道を戻る', [[23, 5], [18, 5], [18, 20]], SPLIT_REJECT.ChordEmptiesSide],
    ['自分と交わる', [[24, 5], [24, 8], [22, 8], [22, -1]], SPLIT_REJECT.SelfIntersectingCut],
  ])('針のような形で計算を組み直す土地があっても、別の土地の中で%s線は、土地の並びによらず同じ理由で断る', (_, tail, reason) => {
    const main: Outline = { points: [[4.173819, 2.7530411], [-2.364722, 4.4054614], [-3.5298856, -3.5411732], [2.0186018, -4.5744122]] };
    const lake: Outline = { points: [[-0.6573065, 1.0039662], [-1.1204576, -0.4296216], [0.1288613, -1.1930611], [1.1201801, -0.4303446], [0.8008235, 0.89369]] };
    const island = box(20, 26, 0, 10);
    const through: readonly Point[] = [[3.0279026, -6.8616181], [2.0186016, -4.5744121], [-0.6573066, 1.003966], [0.0753634, 0.1219758], [15, 12], [15, 5]];
    for (const rings of [[main, { ...lake, holeOf: 0 }, island], [island, main, { ...lake, holeOf: 1 }]]) {
      expect(split(rings, [...through, [28, 5]]).reason).toBeUndefined();
      expect(split(rings, [...through, ...tail]).reason).toBe(reason);
    }
  });

  it('別の土地の同じ辺から出入りする折り返しは、その間の土地を分ける', () => {
    const { areas } = split([box(0, 10, 0, 10), box(20, 26, 0, 10)], [[-1, 5], [23, 5], [18, 7]]);
    expect(at(areas, [21, 5.3])).not.toBe(at(areas, [25, 5]));
    expect(at(areas, [21, 1])).toBe(at(areas, [21, 9]));
  });
});

describe('同じ大きさの土地では、西にあるほう、それも同じなら南にあるほうをいつも切る（B69）', () => {
  /** いつも切る土地と、行き先を変えられる島の、西の端の経度と南の端の緯度。 */
  const order = (rings: readonly Outline[], line: readonly Point[]) => {
    const { feature, vertices } = country(...rings);
    const { fixed, islands } = executeSplit(feature, vertices, createOpenKnifeLine(drawn(line)))!.outlines!;
    const corner = ({ whole }: SplitOutline): Point => {
      const points = whole.area.flat(2);
      return [quantizeScalar(wrapLonDeg(Math.min(...points.map(({ lon }) => lon)))), Math.min(...points.map(({ lat }) => lat))];
    };
    return { fixed: fixed.map(corner), islands: islands.map(corner) };
  };
  /** 並び順・頂点の始まり・向きを変えたもの。 */
  const arrangements = (rings: readonly Outline[]): readonly (readonly Outline[])[] =>
    rings.flatMap((_, i) => [rings, [...rings].reverse()].map((it) => [...it.slice(i), ...it.slice(0, i)])).flatMap((it) => [
      it,
      it.map(({ points }, i) => ({ points: [...points.slice(i + 1), ...points.slice(0, i + 1)] })),
      it.map(({ points }, i) => ({ points: i % 2 === 0 ? [...points].reverse() : points })),
    ]);

  it.each<[string, readonly Outline[], readonly Point[], readonly Point[]]>([
    ['東西に並ぶ', [box(-60, -40, -10, 10), box(20, 40, -10, 10), box(0, 5, 22, 27)], [[-70, 2], [50, 2]], [[-60, -10], [20, -10], [0, 22]]],
    ['西の端がそろう', [box(0, 10, 20, 30), box(0, 10, 0, 10), box(30, 31, 0, 1)], [[5, 40], [5, -10]], [[0, 0], [0, 20], [30, 0]]],
    ['計算の端数で東のほうが大きく出る', [
      { points: [[32.3, 0.1], [33, 0.1], [33, 0.8]] },
      { points: [[0.1, 0.1], [0.8, 0.1], [0.8, 0.8]] },
    ], [[-1, 0.3], [40, 0.3]], [[0.1, 0.1], [32.3, 0.1]]],
    ['日付変更線をまたぐ', [box(170, 174, 0, 4), box(178, 182, 0, 4), box(186, 190, 0, 4)], [[165, 1], [195, 1]], [[-174, 0], [170, 0], [178, 0]]],
  ])('%s', (_, rings, line, [first, ...rest]) => {
    for (const it of arrangements(rings)) expect(order(it, line)).toEqual({ fixed: [first], islands: rest });
  });

  it('大きさも西と南の端も同じなら、並び順によらず同じ土地を切る', () => {
    const lands: readonly Outline[] = [{ points: [[0, 0], [10, 10], [10, 6]] }, { points: [[0, 0], [10, 0], [10, 4]] }];
    const mains = arrangements(lands).map((rings) => {
      const { feature, vertices } = country(...rings);
      const { fixed } = executeSplit(feature, vertices, createOpenKnifeLine(drawn([[8, 20], [8, -10]])))!.outlines!;
      return Math.max(...fixed[0]!.whole.area.flat(2).map(({ lat }) => lat));
    });
    expect(new Set(mains).size).toBe(1);
  });
});
