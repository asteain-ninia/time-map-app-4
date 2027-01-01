// split-geometry の境界の振る舞いを固定する検査。
import { describe, expect, it } from 'vitest';

import { createGeoParams } from '../geo/geo-params';
import { coord, drawn, hole, leaf, store, territory } from '../ring-edit/fixtures';
import { arrangeIslands, ISLAND_PLACE } from './islands';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import {
  checkSplittable,
  computeCirclingEdgeCuts,
  confirmedArea,
  divideOnOneTurn,
  largestPieceIndex,
  piecesKeepOutline,
  prepareSplit,
  SPLIT_CHECK_STATUS,
} from './split-geometry';

type Point = readonly [number, number];
const box = (west: number, east: number, south: number, north: number): readonly Point[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];

function face(rings: readonly (readonly Point[])[]) {
  const ids = (i: number, points: readonly Point[]) => points.map((_, j) => `${i}-${j}`);
  return {
    feature: leaf('F', rings.map((points, i) => territory(`r${i}`, ids(i, points)))),
    vertices: store(
      ...rings.flatMap((points, i) =>
        points.map(([lon, lat], j): [string, number, number] => [`${i}-${j}`, lon, lat]),
      ),
    ),
  };
}

/** 開いた線で切った片ごとの点（"経度,緯度"）を返す。 */
function piecesOf(ring: readonly Point[], line: readonly Point[]): string[][] {
  const { feature, vertices } = face([ring]);
  const result = checkSplittable(feature, vertices, createOpenKnifeLine(drawn(line)));
  expect(result.status).toBe(SPLIT_CHECK_STATUS.Splittable);
  if (result.status !== SPLIT_CHECK_STATUS.Splittable) return [];
  return result.pieces.map(({ area }) => area.flat(2).map(({ lon, lat }) => `${lon},${lat}`));
}

/** 片の形（外周だけ）を組み立てる。 */
const world = (rings: readonly (readonly Point[])[]) =>
  rings.map((points) => ({
    outer: { kind: 'ordinary' as const, points: points.map(([lon, lat]) => coord(lon, lat)) },
    holes: [],
  }));

/** 外周の面に穴を1つ持つ面を組み立てる。穴は先頭の外周に付く。 */
function faceWithHole(outers: readonly (readonly Point[])[], holePoints: readonly Point[]) {
  const all = [...outers, holePoints];
  const ids = (i: number, points: readonly Point[]) => points.map((_, j) => `${i}-${j}`);
  return {
    feature: leaf('F', all.map((points, i) =>
      i < outers.length ? territory(`r${i}`, ids(i, points)) : hole(`r${i}`, ids(i, points), 'r0'))),
    vertices: store(...all.flatMap((points, i) =>
      points.map(([lon, lat], j): [string, number, number] => [`${i}-${j}`, lon, lat]))),
  };
}

describe('頂点を通す線', () => {
  // へこんだ頂点 (5,5) を持つ面。線がその 2 目盛り（2e-7 度）以内を通ると頂点を通す。
  const ring: readonly Point[] = [[0, 0], [10, 0], [10, 10], [5, 5], [0, 10]];
  const { feature, vertices } = face([ring]);
  const pointsOf = (offset: number): string[] => {
    const result = checkSplittable(
      feature,
      vertices,
      createOpenKnifeLine(drawn([[-1, 5 + offset], [11, 5 + offset]])),
    );
    expect(result.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (result.status !== SPLIT_CHECK_STATUS.Splittable) return [];
    return result.pieces.flatMap(({ area }) =>
      area.flat(2).map(({ lon, lat }) => `${lon},${lat}`),
    );
  };

  it('許容幅ちょうど（2目盛り）では頂点そのものを通り、ずれた点を作らない', () => {
    const points = pointsOf(2e-7);
    expect(points).toContain('5,5');
    expect(points).not.toContain('5,5.0000002');
    expect(points).not.toContain('5.0000002,5.0000002');
    expect(points).not.toContain('4.9999998,5.0000002');
  });

  it('許容幅の外（3目盛り）では頂点を通さず、線の両側に点ができる', () => {
    const points = pointsOf(3e-7);
    expect(points).toContain('5.0000003,5.0000003');
    expect(points).toContain('4.9999997,5.0000003');
  });

  /** 置いた点を 1 つ挟んだ横の線で分けた片ごとの、頂点の一覧。 */
  const piecesThrough = (placed: Point): string[][] => {
    const result = checkSplittable(feature, vertices, createOpenKnifeLine(drawn([[-1, placed[1]], placed, [11, placed[1]]])));
    expect(result.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (result.status !== SPLIT_CHECK_STATUS.Splittable) return [];
    return result.pieces.map(({ area }) => area.flat(2).map(({ lon, lat }) => `${lon},${lat}`));
  };

  it('置いた点が頂点のそばにあっても、その先で頂点のすぐ横を横切る線は頂点を通し、置いた点は残す', () => {
    const points = piecesThrough([4.9999997, 5.0000001]).flat();
    expect(points).toContain('4.9999997,5.0000001');
    expect(points).not.toContain('4.9999999,5.0000001');
    expect(points).not.toContain('5.0000001,5.0000001');
  });

  it('置いた点のそばの頂点は、線がそばを通るだけで辺を横切らなければ通さない', () => {
    const below = piecesThrough([4.9999997, 4.9999999]).find((piece) => piece.includes('0,0'))!;
    expect(below).toContain('4.9999997,4.9999999');
    expect(below).not.toContain('5,5');
  });

  it('丸めた切り口が置いた点そのものになる線は、頂点を通さず、置いた点で切る', () => {
    // 置いた点は、角 (10,0) から 1 目盛りずつ入った面の中にある。そこから東へ出る線は、斜めの辺を置いた点の
    // 0.3 目盛り隣で横切る。
    const slanted: readonly Point[] = [[0, 0], [10, 0], [3, 10], [0, 10]];
    const pieces = piecesOf(slanted, [[-1, 5], [9.9999999, 0.0000001], [11, 0.0000001]]);
    const upper = pieces.find((piece) => piece.includes('0,10'))!;
    expect(upper).toContain('9.9999999,1e-7');
    expect(upper).not.toContain('10,0');
  });

  it('置いた点の両側で同じ頂点のすぐ横を横切る線は、頂点を通さない', () => {
    // 置いた点は、へこみの中（面の外）にある。両側で寄せると、線が頂点と置いた点の間を往復する。
    const points = piecesThrough([5, 5.0000001]).flat();
    expect(points).toContain('4.9999999,5.0000001');
    expect(points).toContain('5.0000001,5.0000001');
  });

  it('頂点が線から許容幅ちょうど離れているときも、その頂点を通す', () => {
    const above: readonly Point[] = [[0, -10], [10, -10], [10, 10], [6, 10], [5, 0.0000002], [4, 10], [0, 10]];
    expect(piecesOf(above, [[-1, 0], [11, 0]]).flat()).toContain('5,2e-7');
    expect(piecesOf(above, [[-1, 0], [11, 0]]).flat()).not.toContain('5,0');
    const below: readonly Point[] = [[0, -10], [10, -10], [10, 10], [6, 10], [5, -0.0000002], [4, 10], [0, 10]];
    expect(piecesOf(below, [[-1, 0], [11, 0]]).flat()).toContain('5,-2e-7');
    expect(piecesOf(below, [[-1, 0], [11, 0]]).flat()).not.toContain('5,0');
  });

  it('へこんだ頂点が2つあるときは、線の進む順に通す', () => {
    const ring: readonly Point[] = [[0, 0], [10, 0], [10, 10], [8, 10], [7, 5], [6, 10], [4, 10], [3, 5], [2, 10], [0, 10]];
    const pieces = piecesOf(ring, [[-1, 5.0000001], [11, 5.0000001]]);
    // 南の片の境は、東の切り口から西へ戻る順に頂点を通る。
    expect(pieces[0]).toEqual(['0,0', '10,0', '10,5.0000001', '7,5', '3,5', '0,5.0000001']);
  });

  it('線の端が極の点のときは、そばの頂点へ寄せない', () => {
    const ring: readonly Point[] = [[0, 80], [10, 80], [10, 89], [6, 89], [5.0000001, 85], [4, 89], [0, 89]];
    const pieces = piecesOf(ring, [[5, 90], [5, 79]]);
    expect(pieces.flat()).toContain('5.0000001,85');
    expect(pieces.flat()).not.toContain('5,85');
  });

  it('日付変更線をまたぐ線でも、頂点を同じ周の経度で通す', () => {
    const ring: readonly Point[] = [[170, -10], [-170, -10], [-170, 10], [-175, 10], [180, 0.0000001], [175, 10], [170, 10]];
    expect(piecesOf(ring, [[165, 0], [-165, 0]])[0]).toEqual(['170,-10', '190,-10', '190,0', '180,1e-7', '170,0']);
  });

  it('頂点の記録が欠けていても落ちず、形状が取れないと断る', () => {
    const { feature } = face([[[0, 0], [10, 0], [10, 10], [5, 5], [0, 10]]]);
    const vertices = store(['0-0', 0, 0], ['0-1', 10, 0], ['0-2', 10, 10], ['0-4', 0, 10]);
    const result = checkSplittable(feature, vertices, createOpenKnifeLine(drawn([[-1, 5], [11, 5]])));
    expect(result.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
  });

  it('極の頂点には寄せない', () => {
    const ring: readonly Point[] = [[0, 80], [10, 80], [10, 89], [6, 89], [5, 90], [4, 89], [0, 89]];
    const pieces = piecesOf(ring, [[-1, 89.9999999], [11, 89.9999999]]);
    expect(pieces[1]).toEqual(['4.9999999,89.9999999', '5.0000001,89.9999999', '5,90']);
  });

  it('置いた点から斜めに離れた頂点は、寄せる対象から外れない', () => {
    const ring: readonly Point[] = [[-10, -10], [10, -10], [10, 10], [6, 10], [0.0000004, 0.0000001], [-4, 10], [-10, 10]];
    const pieces = piecesOf(ring, [[-11, 0], [0, 0], [11, 0]]);
    expect(pieces.flat()).toContain('4e-7,1e-7');
    expect(pieces[0]).toEqual(['-10,-10', '10,-10', '10,0', '4e-7,1e-7', '0,0', '-10,0']);
  });

  it('頂点が許容幅の上端ちょうどにあるときの片の形', () => {
    const ring: readonly Point[] = [[0, -10], [10, -10], [10, 10], [6, 10], [5, 0.0000002], [4, 10], [0, 10]];
    expect(piecesOf(ring, [[-1, 0], [11, 0]])).toEqual([
      ['0,-10', '10,-10', '10,0', '5,2e-7', '0,0'],
      ['5,2e-7', '10,0', '10,10', '6,10'],
      ['0,0', '5,2e-7', '4,10', '0,10'],
    ]);
  });
});

describe('閉じた線で分ける', () => {
  it('閉じた線の内側と外側をこの順に返す', () => {
    const { feature, vertices } = face([box(0, 10, 0, 10)]);
    const divided = divideOnOneTurn(feature, vertices, drawn([[2, 2], [8, 2], [8, 8], [2, 8]]));
    expect(divided).toBeDefined();
    const [inside, outside] = divided!;
    expect(inside).toHaveLength(1);
    expect(inside[0]!.outer.points).toEqual([coord(2, 2), coord(8, 2), coord(8, 8), coord(2, 8)]);
    expect(outside).toHaveLength(1);
    expect(outside[0]!.holes).toHaveLength(1);
  });

  it('線が面の外だけにあるときは内側が空で外側が面そのもの', () => {
    const { feature, vertices } = face([box(0, 10, 0, 10)]);
    const divided = divideOnOneTurn(feature, vertices, drawn([[20, 2], [28, 2], [28, 8], [20, 8]]));
    expect(divided).toBeDefined();
    expect(divided![0]).toEqual([]);
    expect(divided![1]).toHaveLength(1);
    expect(divided![1][0]!.holes).toEqual([]);
  });

  it('面と線を合わせて経度360度ちょうどに広がると undefined', () => {
    const wide = face([box(-180, 180, 0, 10)]);
    expect(
      divideOnOneTurn(wide.feature, wide.vertices, drawn([[0, 2], [5, 2], [5, 8], [0, 8]])),
    ).toBeUndefined();
    const narrower = face([box(-179, 179, 0, 10)]);
    expect(
      divideOnOneTurn(narrower.feature, narrower.vertices, drawn([[0, 2], [5, 2], [5, 8], [0, 8]])),
    ).toBeDefined();
  });
  it('面が経度の東寄りにあっても、幅が360度未満なら分ける', () => {
    const { feature, vertices } = face([box(170, 190, 0, 10)]);
    const divided = divideOnOneTurn(feature, vertices, drawn([[175, 2], [185, 2], [185, 8], [175, 8]]));
    expect(divided?.map((side) => side.length)).toEqual([1, 1]);
  });

  it('面も線も空なら undefined', () => {
    const { feature, vertices } = face([]);
    expect(divideOnOneTurn(feature, vertices, drawn([]))).toBeUndefined();
  });

  it('線の辺が面の斜めの辺にほぼ重なっても、内側と外側が同じ切り口を同じ座標で持つ', () => {
    // 交点は、度のままの計算と格子の整数の計算とで 2 目盛り食い違う。
    const ring: readonly Point[] = [[86.008113, -61.358471], [86, -80], [155, -80], [155.108467, -69.236538]];
    const { feature, vertices } = face([ring]);
    const loop: readonly Point[] = [[110.8521726, -64.1909191], [125.4160525, -65.8513336], [139.9799324, -67.5117476], [125.4161, -66.9782764]];
    const divided = divideOnOneTurn(feature, vertices, drawn(loop));
    expect(divided).toBeDefined();
    const original = new Set([...ring, ...loop].map(([lon, lat]) => `${lon},${lat}`));
    const cuts = divided!.map((side) =>
      side.flatMap(({ outer, holes }) => [outer, ...holes].flatMap((r) => r.points))
        .map(({ lon, lat }) => `${lon},${lat}`).filter((key) => !original.has(key)).sort());
    expect(cuts[0]).toHaveLength(2);
    expect(cuts[1]).toEqual(cuts[0]);
  });
});

describe('切り口と輪郭の一致', () => {
  const { feature, vertices } = face([box(0, 10, 0, 10)]);
  const divided = divideOnOneTurn(feature, vertices, drawn([[2, -1], [8, -1], [8, 11], [2, 11]]))!;

  it('元の輪郭に切り口を入れた形と辺ごとに合う片は true', () => {
    expect(piecesKeepOutline(feature, vertices, divided)).toBe(true);
  });

  it('片側だけ・空では false', () => {
    expect(piecesKeepOutline(feature, vertices, [divided[0]])).toBe(false);
    expect(piecesKeepOutline(feature, vertices, [])).toBe(false);
  });

  it('切り口は元の辺の上の新しい点だけを、辺の番号付きで返す', () => {
    const cuts = computeCirclingEdgeCuts(feature, vertices, divided);
    expect(
      cuts.map(({ edgeStartIndex, coordinate }) => `${edgeStartIndex}:${coordinate.lon},${coordinate.lat}`).sort(),
    ).toEqual(['0:2,0', '0:8,0', '2:2,10', '2:8,10']);
    expect(cuts.every(({ ringId }) => ringId === 'r0')).toBe(true);
  });
  it('元の辺から許容幅ちょうど離れた点も切り口として拾い、それより遠い点は拾わない', () => {
    const { feature, vertices } = face([box(0, 10, 0, 10)]);
    const atTolerance = [
      world([[[0, 0], [5, 0.0000002], [5, 10], [0, 10]]]),
      world([[[5, 0.0000002], [10, 0], [10, 10], [5, 10]]]),
    ];
    expect(
      computeCirclingEdgeCuts(feature, vertices, atTolerance).map(
        ({ edgeStartIndex, coordinate }) => `${edgeStartIndex}:${coordinate.lon},${coordinate.lat}`,
      ).sort(),
    ).toEqual(['0:5,2e-7', '2:5,10']);
    const beyond = [
      world([[[0, 0], [5, 0.0000003], [5, 10], [0, 10]]]),
      world([[[5, 0.0000003], [10, 0], [10, 10], [5, 10]]]),
    ];
    expect(
      computeCirclingEdgeCuts(feature, vertices, beyond).map(({ edgeStartIndex }) => edgeStartIndex),
    ).toEqual([2]);
  });

  it('切り口で分けた片は元の輪郭を保ち、辺を共有する片どうしで数え違えない', () => {
    const { feature, vertices } = face([box(0, 10, 0, 10)]);
    const pieces = [world([box(0, 5, 0, 10)]), world([box(5, 10, 0, 10)])];
    expect(piecesKeepOutline(feature, vertices, pieces)).toBe(true);
  });
  it('斜めの辺上の点を丸めた位置ちょうどでは輪郭を保ち、1目盛り外では保たない', () => {
    const { feature, vertices } = face([[[0, 0], [10, 0], [0, 10]]]);
    const atBoundary: Point = [5.0000001, 5];
    expect(piecesKeepOutline(feature, vertices, [
      world([[[0, 0], [10, 0], atBoundary]]),
      world([[[0, 0], atBoundary, [0, 10]]]),
    ])).toBe(true);
    const outside: Point = [5.0000002, 5];
    expect(piecesKeepOutline(feature, vertices, [
      world([[[0, 0], [10, 0], outside]]),
      world([[[0, 0], outside, [0, 10]]]),
    ])).toBe(false);
  });

  it('同じ辺に切り口が2つある3片でも輪郭を保つ', () => {
    const { feature, vertices } = face([box(0, 10, 0, 10)]);
    const pieces = [world([box(0, 3, 0, 10)]), world([box(3, 7, 0, 10)]), world([box(7, 10, 0, 10)])];
    expect(piecesKeepOutline(feature, vertices, pieces)).toBe(true);
    expect(
      computeCirclingEdgeCuts(feature, vertices, pieces).map(
        ({ edgeStartIndex, coordinate }) => `${edgeStartIndex}:${coordinate.lon},${coordinate.lat}`,
      ).sort(),
    ).toEqual(['0:3,0', '0:7,0', '2:3,10', '2:7,10']);
  });

  it('日付変更線をまたぐ面を180度で分けると、切り口はその辺に付く', () => {
    const { feature, vertices } = face([box(170, -170, 0, 10)]);
    const pieces = [world([box(170, 180, 0, 10)]), world([box(-180, -170, 0, 10)])];
    expect(piecesKeepOutline(feature, vertices, pieces)).toBe(true);
    expect(
      computeCirclingEdgeCuts(feature, vertices, pieces).map(
        ({ edgeStartIndex, coordinate }) => `${edgeStartIndex}:${coordinate.lon},${coordinate.lat}`,
      ).sort(),
    ).toEqual(['0:-180,0', '2:-180,10']);
  });
  it('日付変更線をまたぐ面の切り口は、180度の点として返る', () => {
    const { feature, vertices } = face([box(170, -170, 0, 10)]);
    const result = prepareSplit(feature, vertices, createOpenKnifeLine(drawn([[180, -1], [180, 11]]))).result!;
    expect(
      result.edgeCuts.map(({ edgeStartIndex, coordinate }) => `${edgeStartIndex}:${coordinate.lon},${coordinate.lat}`).sort(),
    ).toEqual(['0:180,0', '2:180,10']);
  });
});

describe('島と引き継ぎ先', () => {
  it('閉じた線で切ると、触れていない島の行き先を選べる形で返す', () => {
    const { feature, vertices } = face([box(0, 10, 0, 10), box(20, 24, 2, 6)]);
    const { check, result } = prepareSplit(
      feature,
      vertices,
      createClosedKnifeLine(drawn([[2, 2], [8, 2], [8, 8], [2, 8]])),
    );
    expect(check.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    expect(result?.outlines?.islands).toHaveLength(1);
    expect(result?.islandPlaces).toEqual(new Map());
  });

  it('閉じた線が極の点を含むときは島の行き先を付けない', () => {
    const { feature, vertices } = face([box(0, 10, 80, 89), box(20, 24, 82, 86)]);
    const { check, result } = prepareSplit(
      feature,
      vertices,
      createClosedKnifeLine(drawn([[2, 82], [8, 82], [5, 90]])),
    );
    expect(check.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    expect(result?.outlines).toBeUndefined();
  });
  it('延ばした先で切れたときは、その印が付く', () => {
    const { feature, vertices } = faceWithHole([box(20, 26, 0, 6), box(0, 12, -4, 10)], box(22, 24, 2, 4));
    const result = prepareSplit(feature, vertices, createOpenKnifeLine(drawn([[23, 3], [-1, 3]]))).result!;
    expect(result.cutsBeyondLine).toBe(true);
  });

  it('閉じた線が極の点を含むときは、触れていない島の行き先を付けない', () => {
    const { feature, vertices } = face([box(0, 10, 0, 10), box(20, 24, 2, 6)]);
    const { result } = prepareSplit(feature, vertices, createClosedKnifeLine(drawn([[2, 2], [8, 2], [5, 90]])));
    expect(result).toBeDefined();
    expect(result?.outlines).toBeUndefined();
  });

  it('島の行き先を変えても、既定の引き継ぎ先は切った土地の大きさで決まる', () => {
    const { feature, vertices } = face([box(0, 10, 0, 10), box(20, 50, 0, 30)]);
    const result = prepareSplit(feature, vertices, createOpenKnifeLine(drawn([[3, -1], [3, 11]]))).result!;
    const inherit = largestPieceIndex(result, createGeoParams(40075, 0));
    expect(inherit).toBe(1);
    const moved = arrangeIslands(result, inherit, new Map([[0, ISLAND_PLACE.New]]));
    expect(largestPieceIndex(moved, createGeoParams(40075, 0))).toBe(inherit);
  });
  it('外周が1つの面でも、延ばした先で切れた印が付く', () => {
    const { feature, vertices } = faceWithHole([box(0, 12, -4, 10)], box(4, 6, 2, 4));
    const result = prepareSplit(feature, vertices, createOpenKnifeLine(drawn([[5, 3], [-1, 3]]))).result!;
    expect(result.cutsBeyondLine).toBe(true);
    expect(result.outlines).toBeUndefined();
  });

});

describe('確定した片の形', () => {
  it('world の無い片は角を連続の経度にそろえ、world のある片はそのまま返す', () => {
    const area = [[[coord(0, 80), coord(10, 80), coord(5, 90)]]];
    const plain = confirmedArea({ area });
    expect(plain[0]![0]!.map(({ lon, lat }) => `${lon},${lat}`)).not.toContain('5,90');
    const world = [{ outer: { kind: 'ordinary' as const, points: area[0]![0]! }, holes: [] }];
    expect(confirmedArea({ area, world })).toBe(area);
  });
});
