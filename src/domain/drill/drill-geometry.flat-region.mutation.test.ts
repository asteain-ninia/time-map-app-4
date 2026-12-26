// flatRegionReject（一直線・折り返しの断り）の変異検査で残った判定を固定する。
//
//   npx vitest run src/domain/drill/drill-geometry.flat-region.mutation.test.ts

import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { timePointYear } from '../time/time-point';
import { drillRegion } from './drill';
import { DRILL_REJECT } from './drill-geometry';
import { ATTRS, COLOR, freshIdPorts, squareLeaf } from './fixtures';

type Pt = readonly [number, number];
const at = (points: readonly Pt[]): WorldCoordinate[] => points.map(([lon, lat]) => createCoordinate(lon, lat));

function outcome(face: readonly Pt[], region: readonly Pt[]): string {
  const leaf = squareLeaf('A', at(face));
  const result = drillRegion({
    target: leaf.feature,
    store: leaf.store,
    region: at(region),
    editBaseTime: timePointYear(1000),
    newProperties: { attributes: ATTRS, color: COLOR },
    ids: freshIdPorts(),
  });
  return result.status === 'rejected' ? result.reason : result.status;
}

const SQUARE: readonly Pt[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
/** 1 目盛り（1e-7 度）の何倍か。 */
const cell = (n: number): number => n * 1e-7;

describe('flatRegionReject の境界', () => {
  it('線から半目盛りちょうど離れた点だけの範囲は、面積がないと断る', () => {
    // 丸めると高さ 1 目盛りの三角形になるが、元の点は線から半目盛り以内に全部収まる。
    const face: Pt[] = [[0, -1], [10, -1], [10, 10], [0, 10]];
    const region: Pt[] = [[2, 0], [2.1, cell(0.5)], [6, 0], [4, -cell(0.5)]];
    expect(outcome(face, region)).toBe(DRILL_REJECT.NoArea);
  });

  it('線から 1 目盛りあまり離れた点がある範囲は、面積がないとは断らない', () => {
    const region: Pt[] = [[2, 2], [6, 2], [4, 2 + cell(1.2)]];
    expect(outcome(SQUARE, region)).not.toBe(DRILL_REJECT.NoArea);
  });

  it('折り返しの近い側の点が線から半目盛り以内なら、折り返していると断る（近い側が前）', () => {
    const region: Pt[] = [[2.1, 2 + cell(0.4)], [2, 2], [6, 2], [4, 6.00000005]];
    expect(outcome(SQUARE, region)).toBe(DRILL_REJECT.EdgeFoldsBack);
  });

  it('折り返しの近い側の点が線から半目盛り以内なら、折り返していると断る（近い側が後）', () => {
    const region: Pt[] = [[6, 2], [2, 2], [2.1, 2 + cell(0.4)], [4, 6.00000005]];
    expect(outcome(SQUARE, region)).toBe(DRILL_REJECT.EdgeFoldsBack);
  });

  it('西半球でも、折り返しの近い側と遠い側を取り違えない', () => {
    const face: Pt[] = [[-10, 0], [0, 0], [0, 10], [-10, 10]];
    const region: Pt[] = [[-7.9, 2 + cell(0.4)], [-8, 2], [-4, 2], [-6, 5.00000005]];
    expect(outcome(face, region)).toBe(DRILL_REJECT.EdgeFoldsBack);
  });

  it('遠い側までちょうど 1 度の折り返しも、折り返していると断る', () => {
    const region: Pt[] = [[2.9, 2], [2, 2], [3, 2], [2.5, 5.00000005]];
    expect(outcome(SQUARE, region)).toBe(DRILL_REJECT.EdgeFoldsBack);
  });

  it('斜めに折り返す範囲は、折り返していると断る', () => {
    const region: Pt[] = [[3, 3], [2, 2], [6, 6], [6.00000005, 2]];
    expect(outcome(SQUARE, region)).toBe(DRILL_REJECT.EdgeFoldsBack);
  });

  it('角の両隣がちょうど直角で、近い側が線の近くにあっても、折り返しとは断らない', () => {
    const region: Pt[] = [[2, 2 + cell(0.4)], [2, 2], [6, 2], [4, 6]];
    expect(outcome(SQUARE, region)).not.toBe(DRILL_REJECT.EdgeFoldsBack);
  });

  it('斜めの両隣で内積がちょうど0になる範囲は、折り返しとは断らない', () => {
    const region: Pt[] = [[2 + cell(0.3), 2 + cell(0.3)], [2, 2], [2.4, 1.6], [5, 6.00000005]];
    expect(outcome(SQUARE, region)).not.toBe(DRILL_REJECT.EdgeFoldsBack);
  });
});
