// 形の先頭の片から経度で 180 度前後離れた片も、分割・穴あけができること（B551）。線や範囲と 1 周ずれた所に片が置かれて
// 「貫通していません」「内部に収まっていません」と断られ、隣の面情報の辺へ渡す切り口も落ちていた。経度 180 度以上を
// 渡る辺がある線は、両端が同じ狭い片の中にあるときだけ通す（描いていない所を切らないため）。
import { describe, expect, it } from 'vitest';

import { checkDrillable, DRILL_CHECK_STATUS } from '../drill/drill-geometry';
import { storedCoordinate } from '../geo/seam';
import type { GeoMultiPolygon } from '../geometry/index';
import { coord, leaf, store, territory } from '../ring-edit/fixtures';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import { checkSplittable, executeSplit, SPLIT_CHECK_STATUS, SPLIT_REJECT, type EdgeCutPoint } from './split-geometry';

type Point = readonly [number, number];
const at = (points: readonly Point[]) => points.map(([lon, lat]) => coord(lon, lat));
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
  const knife = kind === 'open' ? createOpenKnifeLine(at(line)) : createClosedKnifeLine(at(line));
  const result = executeSplit(c.feature, c.vertices, knife);
  return result && { pieces: (result.pieces ?? []).map((p) => areaOf(p.area)).sort(), cuts: cutsOf(result.edgeCuts) };
};
const drill = (c: Country, region: readonly Point[]) => {
  const check = checkDrillable(c.feature, c.vertices, at(region));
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
    expect(expected).toMatchObject({ region: areaOf([[at(region)]]) });
    expect(expected).toHaveProperty('cuts.length', cuts);
    expect(drill(ISLAND_FIRST, region)).toEqual(expected);
  });

  it('描いたとおりの長い辺が片に触れる線は、短い向きに読んで切らない', () => {
    // -165 度から東へ 315 度引いた辺は、2 つの片の両方を通る。短い向きに読むと、奥の片だけを切る。
    const target = country(['手前', box(0, 10, -20, 20)], ['奥', box(160, 170, -20, 20)]);
    const line = createOpenKnifeLine(at([[-165, 0], [150, 0]]));
    expect(checkSplittable(target.feature, target.vertices, line)).toMatchObject({
      status: SPLIT_CHECK_STATUS.NotSplittable,
      reason: SPLIT_REJECT.DoesNotPierce,
    });
  });

  it('本土の外どうしを結ぶ長い辺が 2 本ある線は、逆回りに読んで切らない', () => {
    // 2 本目は -156 度から東へ 200 度引いている。短い向きに読むと、本土を西へもう一度切る。
    const line = createOpenKnifeLine(at([[155, -10], [-156, 8], [44, 26]]));
    expect(checkSplittable(ISLAND_FIRST.feature, ISLAND_FIRST.vertices, line)).toMatchObject({
      reason: SPLIT_REJECT.DoesNotPierce,
    });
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

  it('いま線が触れている広い片から離れる向きには、面を揃え直さない', () => {
    // 線の始まり（-104 度）は広い片（70〜270 度）の中なので、切れない線（FR-90）。線の側の周へ揃えると、広い片の
    // 端が線から外れ、始まりが外に見えて島だけが切れる。
    const wide: readonly Point[] = [[70, -10], [130, -10], [-160, -10], [-90, -10], [-90, 28], [-160, 28], [130, 28], [70, 28]];
    const target = country(['島', box(-64, -55, 10, 40)], ['広', wide]);
    const line = createOpenKnifeLine(at([[-104, 25], [-77, 25], [-50, 32], [-22, 26], [143, -45]]));
    expect(checkSplittable(target.feature, target.vertices, line)).toMatchObject({
      reason: SPLIT_REJECT.DoesNotPierce,
    });
  });

  it('短い辺で西の片を切ってから東へ 200 度引いた線は、東の片を逆回りに切らない', () => {
    const target = country(['中', box(-78, -74, 0, 6)], ['東', box(74, 84, -20, 20)], ['西', box(-139, -135, 0, 6)]);
    const result = split(target, 'open', [[-141, 4], [-133, 2], [67, -17]]);
    expect(result?.cuts.filter((cut) => cut.startsWith('東'))).toEqual([]);
  });
});
