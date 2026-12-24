// 打った範囲の辺が経度 180 度以上を渡るとき、短い向きへつなぎ直して反対側の土地に穴をあけないこと（B542）。
// 断る決まりは輪郭の道具の穴と同じ（`ring-edit/commands.ts` の `hasUnsavableLongEdge`）。日付変更線をまたぐ狭い面を
// ［0度中心］の地図の左右の端に分けて打った範囲は、今までどおり穴があく。
import { describe, expect, it } from 'vitest';

import type { LeafFeature } from '../feature';
import { addHole, RING_COMMAND_STATUS, RING_REJECT } from '../ring-edit/commands';
import { coord, idPorts, leaf, store, territory } from '../ring-edit/fixtures';
import type { VertexStore } from '../vertex';
import { checkDrillable, DRILL_CHECK_STATUS, DRILL_REJECT, type DrillCheckResult } from './drill-geometry';

type Point = readonly [number, number];
const at = (points: readonly Point[]) => points.map(([lon, lat]) => coord(lon, lat));
/** 西経側の点を地図の左端（-180〜0 度）で打った列にする。 */
const splitAtMapEdges = (points: readonly Point[]): readonly Point[] =>
  points.map(([lon, lat]) => [lon > 180 ? lon - 360 : lon, lat]);

interface Target {
  readonly feature: LeafFeature;
  readonly vertices: VertexStore;
}
const drill = (target: Target, region: readonly Point[]): DrillCheckResult =>
  checkDrillable(target.feature, target.vertices, at(region));

/** 経度 162〜466 度に広がる面。`withIsland` なら北に 170〜190 度の飛び地も持つ。 */
function wideLeaf(withIsland = false): Target {
  return {
    vertices: store(
      ['a', 162, -20], ['b', -98, -20], ['c', 2, -20], ['d', 106, -20],
      ['e', 106, 20], ['f', 2, 20], ['g', -98, 20], ['h', 162, 20],
      ['i0', 170, 40], ['i1', -170, 40], ['i2', -170, 60], ['i3', 170, 60],
    ),
    feature: leaf('F', [
      territory('T', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']),
      ...(withIsland ? [territory('I', ['i0', 'i1', 'i2', 'i3'])] : []),
    ]),
  };
}

/** 日付変更線をまたぐ面（170〜190 度）。 */
function seamLeaf(): Target {
  return {
    vertices: store(['a', 170, -10], ['b', -170, -10], ['c', -170, 10], ['d', 170, 10]),
    feature: leaf('F', [territory('T', ['a', 'b', 'c', 'd'])]),
  };
}

const LONG_EDGE = { status: DRILL_CHECK_STATUS.NotDrillable, reason: DRILL_REJECT.LongEdge };
/** 79〜291 度を描いた列。短い向きに読むと、面の中に収まる 291〜439 度の範囲になる。 */
const OPPOSITE: readonly Point[] = [[291, 3], [79, 3], [79, 15], [291, 15]];

describe('打った範囲の辺が世界を半周以上する穴あけ', () => {
  it.each([false, true])('広い面では、反対側の土地に穴をあけずに断る（輪郭の道具と同じ。狭い飛び地あり: %s）', (withIsland) => {
    const target = wideLeaf(withIsland);
    expect(drill(target, OPPOSITE)).toEqual(LONG_EDGE);
    expect(addHole(target.feature, at(OPPOSITE), target.vertices, idPorts())).toEqual({
      status: RING_COMMAND_STATUS.Rejected,
      reason: RING_REJECT.LongEdge,
    });
  });

  it('広い面でも、途中に点を打って面の中に収めれば穴があく', () => {
    const result = drill(wideLeaf(), [[180, 3], [300, 3], [420, 3], [420, 15], [300, 15], [180, 15]]);
    expect(result.status).toBe(DRILL_CHECK_STATUS.Drillable);
  });

  it.each<[string, readonly Point[]]>([
    ['どの点も面の内側', [[174, -7], [186, -7], [186, 7], [174, 7]]],
    ['最初の点が辺の上', [[170, 0], [186, -7], [186, 7]]],
    ['最初の点が角の上', [[170, -10], [186, -7], [186, 7]]],
    ['どの点も辺の上', [[170, -5], [190, -5], [190, 5], [170, 5]]],
  ])('日付変更線をまたぐ狭い面は、左右の端に分けて打っても続けて打ったときと同じ穴があく（%s）', (_name, region) => {
    const split = drill(seamLeaf(), splitAtMapEdges(region));
    expect(split.status).toBe(DRILL_CHECK_STATUS.Drillable);
    expect(split).toEqual(drill(seamLeaf(), region));
  });

  it('広い面の狭い飛び地の中へ、左右の端に分けて打った穴もあく', () => {
    const region: readonly Point[] = [[176, 45], [184, 45], [184, 55], [176, 55]];
    const split = drill(wideLeaf(true), splitAtMapEdges(region));
    expect(split.status).toBe(DRILL_CHECK_STATUS.Drillable);
    expect(split).toEqual(drill(wideLeaf(true), region));
  });

  it('狭い面からはみ出す範囲は、分けて打っても「収まっていない」と断る', () => {
    expect(drill(seamLeaf(), splitAtMapEdges([[176, -5], [200, -5], [200, 5], [176, 5]]))).toEqual({
      status: DRILL_CHECK_STATUS.NotDrillable,
      reason: DRILL_REJECT.NotContained,
    });
  });
});
