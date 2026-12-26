// B226: 集約地物の形の検査で、ある年から次の年へ変わらなかった和の組を持ち越す。
// 和を通す順序・成功/拒否の扱いは変えない。描画のための和とは違い、枠に載せた入力をそのまま
// R2 の和に通した結果だけを覚える（空の面を除いたり、長い辺を刻んだりしない）。

import type { GeoMultiPolygon } from '../geometry/types';
import type { FeatureId } from '../ids';
import { mergePairwise, sameArea } from './resolve-shape';

type Merge = (a: GeoMultiPolygon, b: GeoMultiPolygon) => GeoMultiPolygon | undefined;

interface Step {
  readonly a: GeoMultiPolygon;
  readonly b: GeoMultiPolygon;
  readonly result: GeoMultiPolygon;
}
interface Tree {
  readonly merge: Merge;
  readonly steps: readonly (readonly Step[])[];
  readonly size: number;
}

const MAX_VALUES = 400_000;
const MAX_TREES = 4_096;

/** 1回の削除判定などに属する控え。別の根・別の判定には持ち越さない。 */
export interface ValidationUnionMemo {
  readonly trees: Map<FeatureId, Tree>;
  readonly maxValues: number;
  readonly maxTrees: number;
  values: number;
  /** 実際の和の代わりに、同じ入力の以前の成功を使った回数。 */
  hits: number;
}

export function createValidationUnionMemo(
  maxValues = MAX_VALUES,
  maxTrees = MAX_TREES,
): ValidationUnionMemo {
  return { trees: new Map(), maxValues, maxTrees, values: 0, hits: 0 };
}

/** 各片・輪の境目（空も含める）と座標の数。共有している配列も保守的に重複して数える。 */
function areaSize(area: GeoMultiPolygon): number {
  let n = 1;
  for (const piece of area) {
    n += 1;
    for (const ring of piece) n += 1 + 2 * ring.length;
  }
  return n;
}

function forget(memo: ValidationUnionMemo, id: FeatureId): void {
  const old = memo.trees.get(id);
  if (old === undefined) return;
  memo.values -= old.size;
  memo.trees.delete(id);
}

/**
 * 呼び出す側が全ての面に対して決めた経度の枠、並び、2つずつの組をそのまま使う。
 * 同じ純粋な和の関数の、同じ段・同じ組の両方の入力の片/輪/点の数、順序、全座標が一致するときだけ成功した以前の結果を返す。
 * 不成立は覚えない。途中で拒否された和は、今までと同じく全体を拒否する。
 */
export function mergePlacedAreasWithMemo(
  areas: readonly GeoMultiPolygon[],
  id: FeatureId,
  merge: Merge,
  memo: ValidationUnionMemo,
): GeoMultiPolygon | undefined {
  const tree = memo.trees.get(id);
  const previous = tree?.merge === merge ? tree.steps : undefined;
  forget(memo, id);
  const steps: Step[][] = [];
  let size = 0;
  let remember = memo.maxTrees > 0;
  const result = mergePairwise(areas, (a, b, depth, pair) => {
    const old = previous?.[depth]?.[pair];
    const hit = old !== undefined && sameArea(old.a, a) && sameArea(old.b, b);
    const next = hit ? old.result : merge(a, b);
    if (hit) memo.hits += 1;
    if (next === undefined) return undefined;
    if (remember) {
      size += 1 + areaSize(a) + areaSize(b) + areaSize(next);
      if (size > memo.maxValues) {
        // 一つの木だけで上限を超えるときは、途中まで覚えたものも残さない。
        steps.length = 0;
        remember = false;
      } else {
        (steps[depth] ??= []).push(hit ? old : { a, b, result: next });
      }
    }
    return next;
  });
  if (result === undefined || !remember) return result;
  while (memo.values + size > memo.maxValues || memo.trees.size >= memo.maxTrees) {
    const first = memo.trees.keys().next();
    if (first.done) break;
    forget(memo, first.value);
  }
  memo.trees.set(id, { merge, steps, size });
  memo.values += size;
  return result;
}
