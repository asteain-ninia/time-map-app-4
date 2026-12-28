// 東の端と西の端が同じ位置で重なる面（幅がちょうど 360 度の面）の分割（B665）。断片の輪郭が同じ座標を 2 回持つと、
// 頂点を組み立てる処理が両端を同じ頂点にまとめ、1 つの輪郭が同じ頂点を 2 回参照する（FR-32 に反する）。そのような
// 断片ができる分割だけを拒否し、両端を別々の断片へ分ける分割と、関係の無い面の分割は許可する。
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore } from '../vertex';
import { ATTRS, COLOR, squareLeaf } from './fixtures';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import {
  checkSplittable,
  executeSplit,
  SPLIT_CHECK_STATUS,
  SPLIT_REJECT,
  SPLIT_REJECT_MESSAGE,
  type SplitCheckResult,
} from './split-geometry';

type Point = readonly [number, number];
const coords = (points: readonly Point[]): WorldCoordinate[] => points.map(([lon, lat]) => createCoordinate(lon, lat));

/** 追加ツールで両端を経度 -180 度と +180 度に配置した面の、保存される形（+180 度は -180 度として記録される）。 */
const SEAM_TO_SEAM: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [-180, -70],
  [-180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
];
/** 東の端を経度 179.99999 度で止めた面。 */
const SHORT_OF_SEAM: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [179.99999, -70],
  [179.99999, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
];
/** 重なっていた頂点の組を、それぞれ片方だけ動かした面（上は東の端を西へ、下は西の端を東へ）。 */
const PAIRS_SEPARATED: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [175, -70],
  [-180, -90], [90, -90], [0, -90], [-90, -90], [-175, -90],
];
/** 日付変更線をまたぐ面（経度 170〜190 度）。 */
const ACROSS_DATE_LINE: readonly Point[] = [[170, -70], [-170, -70], [-170, -80], [170, -80]];
const PLAIN: readonly Point[] = [[0, 0], [20, 0], [20, 20], [0, 20]];

const closedCut = (points: readonly Point[]) => createClosedKnifeLine(coords(points));
const openCut = (points: readonly Point[]) => createOpenKnifeLine(coords(points));
const INNER_SQUARE: readonly Point[] = [[0, -88], [1, -88], [1, -87], [0, -87]];

function split(ring: readonly Point[], line: ReturnType<typeof closedCut>): SplitCheckResult {
  const { feature, store } = squareLeaf('A', coords(ring));
  return checkSplittable(feature, store, line);
}

describe('東の端と西の端が同じ位置で重なる面の分割（B665）', () => {
  it('閉じた分断線で中をくり抜く分割は、片の外周が両端を持つので断る', () => {
    const check = split(SEAM_TO_SEAM, closedCut(INNER_SQUARE));
    expect(check.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
    if (check.status !== SPLIT_CHECK_STATUS.NotSplittable) return;
    expect(check.reason).toBe(SPLIT_REJECT.RingRevisitsCoordinate);
    expect(check.message).toBe(SPLIT_REJECT_MESSAGE[SPLIT_REJECT.RingRevisitsCoordinate]);
    expect(check.message).toContain('東の端と西の端が同じ位置で重なっている');
  });

  it('断った分割は、片を作らない', () => {
    const { feature, store } = squareLeaf('A', coords(SEAM_TO_SEAM));
    expect(executeSplit(feature, store, closedCut(INNER_SQUARE))).toBeUndefined();
  });

  it('開いた分断線で東西に分ける分割は通す（両端が別々の片に入る）', () => {
    const check = split(SEAM_TO_SEAM, openCut([[10, -50], [10, -95]]));
    expect(check.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (check.status !== SPLIT_CHECK_STATUS.Splittable) return;
    expect(check.pieces).toHaveLength(2);
  });

  it.each([
    ['東の端を経度 179.99999 度で止めた面', SHORT_OF_SEAM, INNER_SQUARE],
    ['重なっていた頂点の組をそれぞれ離した面', PAIRS_SEPARATED, INNER_SQUARE],
    ['日付変更線をまたぐ面', ACROSS_DATE_LINE, [[178, -78], [-178, -78], [-178, -75], [178, -75]]],
    ['普通の面', PLAIN, [[5, 5], [8, 5], [8, 8], [5, 8]]],
  ] as const)('%s は、閉じた分断線で分割できる', (_name, ring, cut) => {
    expect(split(ring, closedCut(cut)).status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });

  it('外周と穴が 1 点で接する面は分割できる（別々の輪が同じ座標を持つだけ）', () => {
    const outer: readonly Point[] = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 10]];
    const hole: readonly Point[] = [[0, 10], [5, 8], [5, 12]];
    const outerIds = outer.map((_, i) => asVertexId(`o${String(i)}`));
    const holeIds = hole.map((_, i) => asVertexId(`h${String(i)}`));
    const feature = createLeafFeature(
      asFeatureId('A'), ATTRS, COLOR,
      createShape([
        createTerritoryRing(asRingId('outer'), outerIds),
        createHoleRing(asRingId('hole'), holeIds, asRingId('outer')),
      ]),
    );
    const store = createVertexStore([
      ...outer.map(([lon, lat], i) => createVertex(outerIds[i]!, createCoordinate(lon, lat))),
      ...hole.map(([lon, lat], i) => createVertex(holeIds[i]!, createCoordinate(lon, lat))),
    ]);
    expect(checkSplittable(feature, store, openCut([[15, -5], [15, 25]])).status).toBe(SPLIT_CHECK_STATUS.Splittable);
    expect(checkSplittable(feature, store, openCut([[-5, 10], [25, 10]])).status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });
});
