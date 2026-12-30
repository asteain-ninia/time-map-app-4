// 旧土台（10b657e2）から増えた split-geometry の行への変異検査で生き残った所を固定する。
import { describe, expect, it } from 'vitest';

import { coord, drawn, leaf, store, territory } from '../ring-edit/fixtures';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import {
  checkSplittable,
  computeCirclingEdgeCuts,
  confirmedArea,
  divideOnOneTurn,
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

describe('頂点のすぐ横を通る線（throughCorners）', () => {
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

  it('置いた点が頂点のそばにあるときは寄せない', () => {
    const result = checkSplittable(
      feature,
      vertices,
      createOpenKnifeLine(drawn([[-1, 5.0000001], [4.9999997, 5.0000001], [11, 5.0000001]])),
    );
    expect(result.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (result.status !== SPLIT_CHECK_STATUS.Splittable) return;
    const points = result.pieces.flatMap(({ area }) =>
      area.flat(2).map(({ lon, lat }) => `${lon},${lat}`),
    );
    // 置いた点がそのまま残り、頂点へ寄せた形（5,5 だけが切り口）にはならない。
    expect(points).toContain('4.9999997,5.0000001');
    expect(points).toContain('5.0000001,5.0000001');
  });
});

describe('divideOnOneTurn', () => {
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
});

describe('piecesKeepOutline / computeCirclingEdgeCuts', () => {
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
});

describe('prepareSplit の島の行き先', () => {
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
});

describe('confirmedArea', () => {
  it('world の無い片は角を連続の経度にそろえ、world のある片はそのまま返す', () => {
    const area = [[[coord(0, 80), coord(10, 80), coord(5, 90)]]];
    const plain = confirmedArea({ area });
    expect(plain[0]![0]!.map(({ lon, lat }) => `${lon},${lat}`)).not.toContain('5,90');
    const world = [{ outer: { kind: 'ordinary' as const, points: area[0]![0]! }, holes: [] }];
    expect(confirmedArea({ area, world })).toBe(area);
  });
});
