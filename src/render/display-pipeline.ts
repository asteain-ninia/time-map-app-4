// 表示する階層の設定（全体の深さと、個別に開いた地物の深さ）から、描く地物とその形を求める。
//
// `buildDisplayDecisions`（どの地物を出すか）→ `resolveDisplayShapes`（形を作る）の順に通る。
// 描画の入力には、`toEvaluatedAreas` が直す。
//
// 個別に開いた地物が今の年に無ければ、全体の深さだけが効く。

import {
  buildDisplayDecisions,
  clampThreshold,
  depthRange,
  resolveDisplayShapes,
  type DisplayShapeCache,
  type FocusConfig,
  type ResolvedDisplayShape,
  type ResolvedDisplayShapes,
} from '../domain/display';
import type { Forest } from '../domain/hierarchy/forest';
import { derivedDepths, isDepthUndefined } from '../domain/hierarchy/depth';
import type { FeatureId } from '../domain/ids';
import type { VertexStore } from '../domain/vertex';

/**
 * 表示する階層の設定。`render` は `ui` を読み込めないので、ストアの `displayControl` の中身を
 * 型にしておく。
 */
export interface DisplayControlInput {
  /** 全体の階層深度のしきい値 N。ここでツリーの範囲に収める。 */
  readonly globalDepth: number;
  /** 個別フォーカスの設定。起点、個別の階層深度 M、強調の有無を持つ。 */
  readonly focus: {
    readonly originId: FeatureId | null;
    readonly depth: number;
    readonly emphasize: boolean;
  };
}

/**
 * 出す地物と、その形を求める。深さは、上位・下位のつながりで実際にある範囲に収める。
 *
 * `cache` を渡すと、つながりと頂点が同じ間は、形を作り直さない。結果は、渡さないときと同じ。
 */
export function resolveDisplayControl(
  forest: Forest,
  store: VertexStore,
  control: DisplayControlInput,
  geometryCache?: DisplayShapeCache,
): ResolvedDisplayShapes {
  // 全地物の深さは 1 回だけ計算して再利用する。地物ごとに上へたどると、つながりが長い場合に O(n²)
  // になる。
  const depths = derivedDepths(forest);
  let maxDepth = 0;
  for (const d of depths.values()) {
    if (!isDepthUndefined(d) && d > maxDepth) maxDepth = d;
  }
  const range = depthRange(maxDepth);
  const globalThreshold = clampThreshold(control.globalDepth, range);
  const focus: FocusConfig = {
    originId: control.focus.originId,
    depth: clampThreshold(control.focus.depth, range),
    emphasize: control.focus.emphasize,
  };

  const decisions = buildDisplayDecisions({ forest, depths, globalThreshold, focus });
  const resolved = resolveDisplayShapes(forest, store, decisions, geometryCache);
  // 個別の深さと全体の深さが異なると、集約した上位領域と別の下位領域を同時に描くことがある。記録の
  // 並びではなく、深さの浅い面を下に置く（FR-113）。この順序は描画と当たり判定で共通の配列に対して
  // 決める。深さは上で一度だけ求めた対応表から参照し、同じ深さの並びと、既に並んでいる順序は
  // 変えない。
  const shapes = resolved.shapes;
  const depthOf = (shape: ResolvedDisplayShape): number => depths.get(shape.featureId)!;
  let previousDepth = -1;
  let ordered = true;
  for (const shape of shapes) {
    const depth = depthOf(shape);
    if (depth < previousDepth) { ordered = false; break; }
    previousDepth = depth;
  }
  if (ordered) return resolved;
  // 同じ深さの面は元の順のまままとめ、深さの数だけを並べ替える。
  const byDepth = new Map<number, ResolvedDisplayShape[]>();
  for (const shape of shapes) {
    const depth = depthOf(shape);
    const level = byDepth.get(depth);
    if (level === undefined) byDepth.set(depth, [shape]);
    else level.push(shape);
  }
  return { ...resolved, shapes: [...byDepth.keys()].sort((a, b) => a - b).flatMap((d) => byDepth.get(d)!) };
}
