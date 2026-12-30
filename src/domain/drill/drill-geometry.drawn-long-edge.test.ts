// 入力した 2 点の経度の差が 180 度を超える範囲は、面の幅によらず、短いほうの経路に沿って連続して入力したときと同じ
// 穴があくこと（FR-07）。ちょうど 180 度の辺と、世界を一周する範囲は拒否する。
import { describe, expect, it } from 'vitest';

import type { LeafFeature } from '../feature';
import { RING_ADD_MODE } from '../ring-edit/auto-mode';
import { addRing, RING_COMMAND_STATUS } from '../ring-edit/commands';
import { drawn, idPorts, leaf, store, territory } from '../ring-edit/fixtures';
import type { VertexStore } from '../vertex';
import { checkDrillable, DRILL_CHECK_STATUS, DRILL_REJECT, type DrillCheckResult } from './drill-geometry';

type Point = readonly [number, number];
/** 西経側の点を地図の左端（-180〜0 度）で打った列にする。 */
const splitAtMapEdges = (points: readonly Point[]): readonly Point[] =>
  points.map(([lon, lat]) => [lon > 180 ? lon - 360 : lon, lat]);

interface Target {
  readonly feature: LeafFeature;
  readonly vertices: VertexStore;
}
const drill = (target: Target, region: readonly Point[]): DrillCheckResult =>
  checkDrillable(target.feature, target.vertices, drawn(region));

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

const LONG_EDGE = { status: DRILL_CHECK_STATUS.NotDrillable, reason: DRILL_REJECT.DrawnLongEdge };
/** 291 度と 79 度を結ぶ短いほうは 291〜439 度で、広い面の中に収まる。 */
const APART: readonly Point[] = [[291, 3], [79, 3], [79, 15], [291, 15]];
const CONTINUOUS: readonly Point[] = [[291, 3], [439, 3], [439, 15], [291, 15]];

describe('打った 2 点の経度の差が 180 度を超える穴あけ', () => {
  it.each([false, true])('広い面でも、短いほうへ続けて打ったときと同じ穴があく（輪郭の道具の穴も。狭い飛び地あり: %s）', (withIsland) => {
    const target = wideLeaf(withIsland);
    const result = drill(target, APART);
    expect(result.status).toBe(DRILL_CHECK_STATUS.Drillable);
    expect(result).toEqual(drill(target, CONTINUOUS));
    const hole = addRing(target.feature, RING_ADD_MODE.Hole, drawn(APART), target.vertices, idPorts());
    expect(hole.status).toBe(RING_COMMAND_STATUS.Ok);
    expect(hole).toEqual(addRing(target.feature, RING_ADD_MODE.Hole, drawn(CONTINUOUS), target.vertices, idPorts()));
  });

  it.each<[string, readonly Point[]]>([
    ['ちょうど 180 度の辺', [[200, 3], [380, 3], [380, 15], [200, 15]]],
    ['世界を一周する範囲の閉じる辺', [[180, 3], [300, 10], [420, 3]]],
  ])('短いほうが決まらない辺があれば、途中に点を打つよう断る: %s', (_name, region) => {
    expect(drill(wideLeaf(), region)).toEqual(LONG_EDGE);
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

  it('狭い面からはみ出す範囲も、分けて打っても続けて打ったときと同じ土地をくり抜く', () => {
    const region: readonly Point[] = [[176, -5], [200, -5], [200, 5], [176, 5]];
    const split = drill(seamLeaf(), splitAtMapEdges(region));
    expect(split.status).toBe(DRILL_CHECK_STATUS.Drillable);
    expect(split).toEqual(drill(seamLeaf(), region));
  });
});
