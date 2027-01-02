// B69: 閉じた分断線に触れていない島でも、出力のどの片か決まらなければ移さない。
import { expect, it } from 'vitest';
import type { GeoPolygon } from '../geometry/types';
import { QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { coord, leaf, store, territory } from '../ring-edit/fixtures';
import { createClosedKnifeLine } from './knife-line';
import { prepareSplit } from './split-geometry';

// 経度 0 度・緯度 1 度を原点とする目盛りの整数。島は半目盛り²の正の面積を持つ。
// x−110y は島で 0〜1、隣の帯で 21〜22。刃の全頂点では 2 以上なので島には触れない。
type Cell = readonly [number, number];
const ISLAND: readonly Cell[] = [[0, 0], [110, 1], [111, 1]];
const STRIP: readonly Cell[] = [[-89, -1], [-88, -1], [132, 1], [131, 1]];
const CUT: readonly Cell[] = [[2, 0], [121, 1], [66, 0], [57, -14], [-9, -1]];
// 両側に幅のある土地を残す。これらは、飛び地の選択肢そのものが消えていないことの対照でもある。
const INSIDE: readonly Cell[] = [[25, -4], [34, -4], [34, -2], [25, -2]];
const OUTSIDE: readonly Cell[] = [[330, 10], [340, 10], [340, 20], [330, 20]];
const at = ([x, y]: Cell) => coord(x / QUANTIZE_SCALE, (QUANTIZE_SCALE + y) / QUANTIZE_SCALE);

function split(stripShift: number) {
  const rings = [INSIDE, ISLAND, STRIP.map(([x, y]): Cell => [x + stripShift, y]), OUTSIDE];
  const id = (i: number, j: number): string => `r${i}-${j}`;
  const target = leaf('F', rings.map((ring, i) => territory(`r${i}`, ring.map((_, j) => id(i, j)))));
  const vertices = store(...rings.flatMap((ring, i) => ring.map((cell, j): [string, number, number] => {
    const { lon, lat } = at(cell);
    return [id(i, j), lon, lat];
  })));
  return prepareSplit(target, vertices, createClosedKnifeLine(CUT.map(at))).result;
}

/** このテストデータの穴のない凸多角形を、頂点列の始点・向きによらず判定する。 */
function sameCorners(poly: GeoPolygon, cells: readonly Cell[]): boolean {
  const outer = poly[0];
  return poly.length === 1 && outer?.length === cells.length && cells.every(([x, y]) =>
    outer.some(({ lon, lat }) => toCell(lon) === x && toCell(lat) === QUANTIZE_SCALE + y));
}

it.each([0, -1, 1])('島の行き先を変えられるのは、その島に対応する片が一つのときだけ（斜めの帯を東へ %i 目盛り）', (shift) => {
  const result = split(shift);
  expect(result).toBeDefined();
  const options = result!.outlines?.islands ?? [];
  const selectedSides = (cells: readonly Cell[]) => options
    .filter(({ whole }) => whole.area.length === 1 && sameCorners(whole.area[0]!, cells))
    .map(({ defaultSide }) => defaultSide);
  expect(selectedSides(INSIDE)).toEqual([0]);
  expect(selectedSides(OUTSIDE)).toEqual([1]);

  const candidates = result!.pieces.flatMap(({ area }, side) =>
    area.filter((poly) => sameCorners(poly, ISLAND)).map(() => side));
  // いまは帯との交点が丸まり、ずらさないときだけ内外に同じ三角形ができる。
  // 二重にできること自体は仕様にしない。計算が改善して外側に一つだけ残れば、それを選んでよい。
  expect(candidates).toContain(1);
  if (shift !== 0) expect(candidates).toEqual([1]);
  expect(selectedSides(ISLAND)).toEqual(candidates.length === 1 ? candidates : []);
});
