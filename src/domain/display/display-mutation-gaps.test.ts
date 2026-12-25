// M23: display の比べ方・論理の変異検査で生き残った、動きが変わる境目の固定。
// - 深さの範囲は、負の最大深さ・有限でない最大深さでは 0 だけ。
// - 集約の判定では丸め先の地物の形を使い、実形の判定では自分の形を使う。
// - 形の控え（キャッシュ）に残す件数は上限を超えない。

import { describe, expect, it } from 'vitest';

import { buildForest } from '../hierarchy/forest';
import { asFeatureId } from '../ids';
import { createVertexStore } from '../vertex';

import { depthRange, DISPLAY_VERDICT } from './depth-focus';
import {
  createDisplayShapeCache,
  GEOMETRY_CACHE_CAPACITY,
  geometrySourceFor,
  resolveDisplayShapes,
} from './resolve-display-shapes';

describe('display 変異検査の穴', () => {
  it('最大深さが負・有限でないとき、深さの範囲は0だけ', () => {
    expect(depthRange(-3)).toEqual({ min: 0, max: 0 });
    expect(depthRange(Number.POSITIVE_INFINITY)).toEqual({ min: 0, max: 0 });
    expect(depthRange(Number.NaN)).toEqual({ min: 0, max: 0 });
  });

  it('形の出どころは、集約では丸め先・実形では自分', () => {
    const self = asFeatureId('self');
    const target = asFeatureId('target');
    expect(
      geometrySourceFor({
        featureId: self,
        verdict: DISPLAY_VERDICT.Aggregate,
        rollUpTargetId: target,
        emphasized: false,
      }),
    ).toBe(target);
    expect(
      geometrySourceFor({
        featureId: self,
        verdict: DISPLAY_VERDICT.Real,
        rollUpTargetId: target,
        emphasized: false,
      }),
    ).toBe(self);
  });

  it('使わなかった形の控えは上限の件数までしか残さない', () => {
    const cache = createDisplayShapeCache();
    for (let i = 0; i < GEOMETRY_CACHE_CAPACITY + 5; i += 1) {
      cache.entries.set(asFeatureId(`f${String(i)}`), {
        featureRefs: new Map(),
        vertexRefs: new Map(),
        shape: undefined,
        failure: undefined,
      } as never);
    }
    resolveDisplayShapes(buildForest([]), createVertexStore(), new Map(), cache);
    expect(cache.entries.size).toBe(GEOMETRY_CACHE_CAPACITY);
  });
});
