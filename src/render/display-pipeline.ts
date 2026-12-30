// 表示する階層の設定（全体の深さと、個別に開いた地物の深さ）から、描く面の一覧を作る。
//
// `buildDisplayDecisions`（どの地物を出すか）→ `resolveDisplayShapes`（形を作る）→
// `toEvaluatedAreas`（描画の入力にする）の順に通る。
//
// 個別に開いた地物が今の年に無ければ、全体の深さだけが効く。

import {
  buildDisplayDecisions,
  clampThreshold,
  depthRange,
  resolveDisplayShapes,
  type DisplayShapeCache,
  type FocusConfig,
  type ResolvedDisplayShapes,
} from '../domain/display';
import type { Forest } from '../domain/hierarchy/forest';
import { derivedDepths, isDepthUndefined } from '../domain/hierarchy/depth';
import type { FeatureId } from '../domain/ids';
import type { VertexStore } from '../domain/vertex';

import {
  toEvaluatedAreas,
  type PresentationFor,
} from './display-bridge';
import type { EvaluatedArea } from './feature-layer';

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
  // 深さは 1 回だけ、全部の地物の分を計算して使い回す。地物ごとに上へたどると、長いつながりで
  // O(n²) になる。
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
  return resolveDisplayShapes(forest, store, decisions, geometryCache);
}

/**
 * 描く面の一覧を作る。設定・つながり・頂点が変わるたびに呼び直す。`presentationFor` は、
 * 地物ごとの色・ラベル・選んでいるかを返す。
 */
export function buildDisplayAreas(
  forest: Forest,
  store: VertexStore,
  control: DisplayControlInput,
  presentationFor: PresentationFor,
): EvaluatedArea[] {
  const resolved = resolveDisplayControl(forest, store, control);
  return toEvaluatedAreas(resolved, presentationFor);
}
