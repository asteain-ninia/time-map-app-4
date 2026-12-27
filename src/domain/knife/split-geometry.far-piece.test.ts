// 形の先頭の片から経度で 180 度前後離れた片も、分割・穴あけができること（B551）。線や範囲と 1 周ずれた位置に片が
// 置かれて「貫通していません」「内部に収まっていません」と拒否され、隣の面情報の辺へ渡す切り口も欠落していた。
import { describe, expect, it } from 'vitest';

import { checkDrillable, DRILL_CHECK_STATUS } from '../drill/drill-geometry';
import { storedCoordinate } from '../geo/seam';
import type { GeoMultiPolygon } from '../geometry/index';
import { coord, drawn, leaf, store, territory } from '../ring-edit/fixtures';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import { checkSplittable, executeSplit, SPLIT_REJECT, type EdgeCutPoint } from './split-geometry';

type Point = readonly [number, number];
const box = (west: number, east: number, south: number, north: number): readonly Point[] =>
  [[west, south], [east, south], [east, north], [west, north]];
/** 日付変更線をまたぐ本土。頂点は保存の形（-180〜180 度）で持つ。 */
const MAINLAND: readonly Point[] = [[170, -20], [-170, -20], [-170, 20], [170, 20]];
const ISLAND = box(-10, -2, 40, 50);

type Piece = readonly [name: string, points: readonly Point[]];
const country = (...pieces: readonly Piece[]) => ({
  vertices: store(...pieces.flatMap(([name, p]) => p.map(([lon, lat], j): [string, number, number] => [`${name}${j}`, lon, lat]))),
  feature: leaf('F', pieces.map(([name, p]) => territory(name, p.map((_, j) => `${name}${j}`)))),
});
type Country = ReturnType<typeof country>;
const MAINLAND_FIRST = country(['本土', MAINLAND], ['島', ISLAND]);
const ISLAND_FIRST = country(['島', ISLAND], ['本土', MAINLAND]);

const stored = (c: { readonly lon: number; readonly lat: number }): string => {
  const { lon, lat } = storedCoordinate(coord(c.lon, c.lat));
  return `${lon},${lat}`;
};
/** 周と、片・輪・頂点の並びによらない形。 */
const areaOf = (area: GeoMultiPolygon): readonly string[] =>
  area.map((piece) => piece.map((ring) => ring.map(stored).sort().join(' ')).join(' / ')).sort();
const cutsOf = (cuts: readonly EdgeCutPoint[]): readonly string[] =>
  cuts.map((cut) => `${cut.edgeStartVertexId}-${cut.edgeEndVertexId} ${stored(cut.coordinate)}`).sort();

const split = (c: Country, kind: 'open' | 'closed', line: readonly Point[]) => {
  const knife = kind === 'open' ? createOpenKnifeLine(drawn(line)) : createClosedKnifeLine(drawn(line));
  const result = executeSplit(c.feature, c.vertices, knife);
  return result && { pieces: (result.pieces ?? []).map((p) => areaOf(p.area)).sort(), cuts: cutsOf(result.edgeCuts) };
};
const drill = (c: Country, region: readonly Point[]) => {
  const check = checkDrillable(c.feature, c.vertices, drawn(region));
  if (check.status !== DRILL_CHECK_STATUS.Drillable) return check;
  return { holed: areaOf(check.holedOriginal), region: areaOf(check.newRegion), cuts: cutsOf(check.edgeCuts) };
};

describe('先頭の片から半周離れた片の分割と穴あけ', () => {
  it('続けて打った分断線で本土が切れ、両方の縁の切り口を隣へ渡す', () => {
    const result = split(ISLAND_FIRST, 'open', [[165, 0], [195, 0]]);
    expect(result?.cuts).toEqual(['本土1-本土2 -170,0', '本土3-本土0 170,0']);
    expect(result).toEqual(split(MAINLAND_FIRST, 'open', [[165, 0], [195, 0]]));
  });

  it.each<[string, 'open' | 'closed', readonly Point[]]>([
    ['左右の端に分けて打った線', 'open', [[165, 0], [175, 3], [-175, 3], [-165, 0]]],
    ['本土の外どうしを 2 点で結ぶ線', 'open', [[165, 0], [-165, 0]]],
    ['片方の端だけが本土の中にある長い辺', 'open', [[165, 0], [175, 3], [-165, 0]]],
    ['西側の画面で打った線', 'open', [[-195, 0], [-165, 0]]],
    ['縁をまたぐ閉じた線', 'closed', [[165, -5], [175, -5], [175, 5], [165, 5]]],
  ])('本土が先でも島が先でも同じに切れる: %s', (_name, kind, line) => {
    const expected = split(MAINLAND_FIRST, kind, line);
    expect(expected?.cuts).toHaveLength(2);
    expect(split(ISLAND_FIRST, kind, line)).toEqual(expected);
  });

  it('日付変更線から離れた国でも同じに切れる', () => {
    const near: Piece = ['本土', box(20, 40, -20, 20)];
    const far: Piece = ['島', box(-170, -160, 40, 50)];
    const line: readonly Point[] = [[10, 0], [45, 0]];
    const expected = split(country(near, far), 'open', line);
    expect(expected?.cuts).toHaveLength(2);
    expect(split(country(far, near), 'open', line)).toEqual(expected);
  });

  it('島と本土を続けて横切る線は、両方を切る', () => {
    const line: readonly Point[] = [[-20, 45], [0, 45], [90, 20], [165, 0], [195, 0]];
    const expected = ['島1-島2 -2,45', '島3-島0 -10,45', '本土1-本土2 -170,0', '本土3-本土0 170,0'].sort();
    expect(split(ISLAND_FIRST, 'open', line)?.cuts).toEqual(expected);
  });

  it.each<[string, readonly Point[], number]>([
    ['中に収まる範囲', box(171, 175, -5, 5), 0],
    ['縁に接する範囲', [[170, -5], [175, -5], [175, 5], [170, 5]], 2],
    ['日付変更線をまたぐ範囲', box(172, 184, -5, 5), 0],
  ])('本土が先でも島が先でも同じに穴があく: %s', (_name, region, cuts) => {
    const expected = drill(MAINLAND_FIRST, region);
    expect(expected).toMatchObject({ region: areaOf([[drawn(region)]]) });
    expect(expected).toHaveProperty('cuts.length', cuts);
    expect(drill(ISLAND_FIRST, region)).toEqual(expected);
  });

  it('片の外の 180 度を超えて離れた 2 点は、短いほうへ続けて打ったときと同じに切れる', () => {
    // -165 度から 150 度へは、西へ 45 度が短い。同じ高さにある手前の片も、線の両端の延長が切る。
    const target = country(['手前', box(0, 10, -20, 20)], ['奥', box(160, 170, -20, 20)]);
    const result = split(target, 'open', [[-165, 0], [150, 0]]);
    expect(result?.cuts).toEqual(expect.arrayContaining(['奥1-奥2 170,0', '奥3-奥0 160,0']));
    expect(result).toEqual(split(target, 'open', [[-165, 0], [-210, 0]]));
  });

  it('同じ国の片どうしが接する所の元の頂点を、切り口に数えない', () => {
    const far: Piece = ['遠', box(-148, -141, 20, 62)];
    const upper: Piece = ['上', box(30, 50, 10, 28)];
    const lower: Piece = ['下', box(38, 60, 0, 10)];
    const line: readonly Point[] = [[25, 5], [70, 5]];
    const expected = ['下1-下2 60,5', '下3-下0 38,5'];
    expect(split(country(upper, lower, far), 'open', line)?.cuts).toEqual(expected);
    expect(split(country(far, upper, lower), 'open', line)?.cuts).toEqual(expected);
  });

  it('外周に頂点の無い壊れた片が混じっていても、分割と穴あけの判定が例外で止まらない', () => {
    const broken = country(['島', ISLAND], ['空', []], ['本土', MAINLAND]);
    expect(() => split(broken, 'open', [[165, 0], [195, 0]])).not.toThrow();
    expect(() => drill(broken, [[172, -5], [178, -5], [178, 5], [172, 5]])).not.toThrow();
  });

  it('いま線が触れている広い片から離れる向きには、面を揃え直さない', () => {
    // 線の始点（-104 度）は広い断片（70〜270 度）の内側にあるため、分割できない線（FR-90）。線の側の周回へ
    // 揃えると、広い断片の端が線から外れ、始点が外にあるように見えて島だけが分割される。
    const wide: readonly Point[] = [[70, -10], [130, -10], [-160, -10], [-90, -10], [-90, 28], [-160, 28], [130, 28], [70, 28]];
    const target = country(['島', box(-64, -55, 10, 40)], ['広', wide]);
    const line = createOpenKnifeLine(drawn([[-104, 25], [-77, 25], [-50, 32], [-22, 26], [143, -45]]));
    expect(checkSplittable(target.feature, target.vertices, line)).toMatchObject({
      reason: SPLIT_REJECT.DoesNotPierce,
    });
  });

  it('西の片を切ってから 200 度東の点を打った線は、短いほう（西回り）で続く', () => {
    const target = country(['中', box(-78, -74, 0, 6)], ['東', box(74, 84, -20, 20)], ['西', box(-139, -135, 0, 6)]);
    const result = split(target, 'open', [[-141, 4], [-133, 2], [67, -17]]);
    expect(result).toEqual(split(target, 'open', [[-141, 4], [-133, 2], [-293, -17]]));
  });
});
