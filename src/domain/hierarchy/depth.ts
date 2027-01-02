// 階層の深さ。最上位が 0 で、下位領域は上位領域の深さに 1 を足す。記録には持たず、そのつど求める。

import type { FeatureId } from '../ids';

import { effectiveParentId } from './effective-parent';
import { type Forest, walkToRoot } from './forest';

/** 地物の深さ。所属が輪になっていれば {@link DEPTH_UNDEFINED}。 */
export function derivedDepth(forest: Forest, id: FeatureId): number {
  const walk = walkToRoot(forest, id);
  if (walk.cyclic) return DEPTH_UNDEFINED;
  return walk.chain.length - 1;
}

/** 所属が輪になっていて、深さが決まらない。 */
export const DEPTH_UNDEFINED = -1;

export function isDepthUndefined(depth: number): boolean {
  return depth === DEPTH_UNDEFINED;
}

/** すべての地物の深さ。計算済みの上位領域の深さを使い回すので、地物の数に比例する時間で済む。 */
export function derivedDepths(forest: Forest): Map<FeatureId, number> {
  const memo = new Map<FeatureId, number>();

  function depthOf(id: FeatureId): number {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;

    const path: FeatureId[] = [];
    const onPath = new Set<FeatureId>();
    let current: FeatureId | undefined = id;
    let base = -1;
    let cyclic = false;

    for (;;) {
      if (current === undefined) {
        base = -1;
        break;
      }
      const known = memo.get(current);
      if (known !== undefined) {
        // 深さの決まらない地物の下も、深さは決まらない。
        if (known === DEPTH_UNDEFINED) {
          for (const p of path) memo.set(p, DEPTH_UNDEFINED);
          return DEPTH_UNDEFINED;
        }
        base = known;
        break;
      }
      if (onPath.has(current)) {
        cyclic = true;
        break;
      }
      onPath.add(current);
      path.push(current);
      const f = forest.byId.get(current);
      current = f === undefined ? undefined : effectiveParentId(f, forest.byId);
    }

    if (cyclic) {
      for (const p of path) memo.set(p, DEPTH_UNDEFINED);
      return DEPTH_UNDEFINED;
    }

    let d = base + path.length;
    for (const p of path) {
      memo.set(p, d);
      d -= 1;
    }
    return memo.get(id)!;
  }

  const out = new Map<FeatureId, number>();
  for (const id of forest.orderedIds) {
    out.set(id, depthOf(id));
  }
  return out;
}

/** いちばん深い地物の深さ。所属関係が循環している地物は除く。地物が無ければ 0。 */
export function maxDerivedDepth(forest: Forest): number {
  let max = 0;
  for (const d of derivedDepths(forest).values()) {
    if (!isDepthUndefined(d) && d > max) max = d;
  }
  return max;
}
