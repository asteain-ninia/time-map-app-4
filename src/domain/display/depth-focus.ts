// 階層の深さによる表示の決定。各地物を、自分の形で描くか、下位領域をまとめた形で描くか、
// 描かないかを決める。形の計算はしない。

import {
  descendantIds,
  hasChildren,
  walkToRoot,
  type Forest,
} from '../hierarchy/forest';
import { derivedDepth, isDepthUndefined } from '../hierarchy/depth';
import { FEATURE_KIND } from '../feature';
import type { FeatureId } from '../ids';

/**
 * 地物の描き方。
 *
 * - Real: 自分の形で描く
 * - Aggregate: 下位領域を合わせた形で描く。これより深い地物は、この形に含まれる
 * - Omitted: 描かない
 */
export const DISPLAY_VERDICT = {
  /** 地物自身の形状を描画する（末端地物の自身の形状、または展開された集約地物）。 */
  Real: 'real',
  /** 地物自身の集約形状にまとめて描画する。 */
  Aggregate: 'aggregate',
  /** 単独では描画しない。上位の集約地物に吸収される。 */
  Omitted: 'omitted',
} as const;

export type DisplayVerdict =
  (typeof DISPLAY_VERDICT)[keyof typeof DISPLAY_VERDICT];

/**
 * 1 つの地物の表示の決定。`rollUpTargetId` は、`verdict` が Aggregate のときだけ入り、
 * 形を使う地物を指す。`emphasized` は強調で、表示だけに効く。
 */
export interface DisplayDecision {
  readonly featureId: FeatureId;
  readonly verdict: DisplayVerdict;
  readonly rollUpTargetId?: FeatureId;
  readonly emphasized: boolean;
}

export type DisplayDecisionMap = ReadonlyMap<FeatureId, DisplayDecision>;

/**
 * 深さ `d` の地物を、しきい値 `T` で分類する。全体のしきい値にも、個別のしきい値にも使う。
 *
 * - `d` が無い（所属が輪になっている）か、`d > T`: 描かない
 * - `d === T`: 下位領域があれば合わせた形、無ければ自分の形
 * - `d < T`: 自分の形があれば描く
 */
export function classifyAtThreshold(
  depth: number,
  threshold: number,
  featureHasChildren: boolean,
  ownsShape = true,
): DisplayVerdict {
  if (isDepthUndefined(depth)) return DISPLAY_VERDICT.Omitted;
  if (depth > threshold) return DISPLAY_VERDICT.Omitted;
  if (depth === threshold) {
    return featureHasChildren ? DISPLAY_VERDICT.Aggregate : DISPLAY_VERDICT.Real;
  }
  // しきい値より浅い集約地物は、下位領域が代わりに描かれるので描かない。描くと、合わせた形が
  // 下位領域を覆い、クリックも妨げる。下位領域を持つ末端地物は、下位領域に無い自分の輪を持つので、
  // 描く。
  if (featureHasChildren && !ownsShape) return DISPLAY_VERDICT.Omitted;
  return DISPLAY_VERDICT.Real;
}

// --- フォレストの算出可能な深度範囲へのしきい値のクランプ -

/** しきい値の範囲。上限は、全部の地物のうちいちばん深いもの。所属が輪になった地物は除く。 */
export interface DepthRange {
  readonly min: number;
  readonly max: number;
}

/** フォレストの算出可能な最大深度から、しきい値の有効範囲を計算する。 */
export function depthRange(maxDerivableDepth: number): DepthRange {
  const max = Number.isFinite(maxDerivableDepth) && maxDerivableDepth > 0
    ? Math.floor(maxDerivableDepth)
    : 0;
  return { min: 0, max };
}

/** 範囲に収める。 */
export function clampThreshold(value: number, range: DepthRange): number {
  if (!Number.isFinite(value)) return range.min;
  const v = Math.floor(value);
  if (v < range.min) return range.min;
  if (v > range.max) return range.max;
  return v;
}

/** `originId` の、最上位までの上位領域・自分・すべての下位領域。地物が無ければ空。 */
export function verticalRegion(forest: Forest, originId: FeatureId): Set<FeatureId> {
  const region = new Set<FeatureId>();
  if (!forest.byId.has(originId)) return region;

  // 上方向: 起点と全上位領域を取得する。配列はルートまでを含む。
  const walk = walkToRoot(forest, originId);
  if (walk.cyclic) {
    for (const id of walk.cycle) region.add(id);
  } else {
    for (const id of walk.chain) region.add(id);
  }
  // 下方向: 起点の全下位領域を追加する。起点自身は追加済み。
  for (const id of descendantIds(forest, originId)) region.add(id);
  region.add(originId);
  return region;
}

/**
 * 個別の表示の設定。`originId` の上位領域・自分・下位領域に、しきい値 `depth` を使う。
 * ほかは全体のしきい値を使う。`originId` が null か、いま存在しない地物なら、全体のしきい
 * 値だけになる。
 */
export interface FocusConfig {
  /** フォーカスの起点となる選択中の地物 ID。フォーカスなしの場合は null。 */
  readonly originId: FeatureId | null;
  /** 個別フォーカス用の深度しきい値 M。縦方向領域の内側に適用する。 */
  readonly depth: number;
  /** 縦方向領域内の地物を強調するかどうか。 */
  readonly emphasize: boolean;
}

export const NO_FOCUS: FocusConfig = {
  originId: null,
  depth: 0,
  emphasize: false,
};

/** {@link buildDisplayDecisions} の入力。 */
export interface DisplayDecisionInput {
  readonly forest: Forest;
  /**
   * 地物ごとの深さ。省略すると、地物ごとに求める。何度も呼ぶなら、`derivedDepths(forest)` の
   * 結果を渡すと速い。
   */
  readonly depths?: ReadonlyMap<FeatureId, number>;
  /** 全体しきい値 N。呼び出し側または UI の境界でクランプ済みの値を受け取る。 */
  readonly globalThreshold: number;
  readonly focus?: FocusConfig;
}

/** 全部の地物の描き方を決める。`focus` の範囲の中は `focus.depth`、外は全体のしきい値で分類する。 */
export function buildDisplayDecisions(input: DisplayDecisionInput): DisplayDecisionMap {
  const { forest, globalThreshold } = input;
  const focus = input.focus ?? NO_FOCUS;

  const region =
    focus.originId !== null
      ? verticalRegion(forest, focus.originId)
      : new Set<FeatureId>();
  const focusActive = region.size > 0;

  const decisions = new Map<FeatureId, DisplayDecision>();
  for (const featureId of forest.orderedIds) {
    const depth = input.depths?.get(featureId) ?? derivedDepth(forest, featureId);
    const inRegion = focusActive && region.has(featureId);
    const threshold = inRegion ? focus.depth : globalThreshold;
    // 集約地物は自分の形を持たない。
    const ownsShape = forest.byId.get(featureId)?.kind !== FEATURE_KIND.Aggregate;
    const verdict = classifyAtThreshold(
      depth,
      threshold,
      hasChildren(forest, featureId),
      ownsShape,
    );
    const emphasized = inRegion && focus.emphasize;

    decisions.set(
      featureId,
      verdict === DISPLAY_VERDICT.Aggregate
        ? { featureId, verdict, rollUpTargetId: featureId, emphasized }
        : { featureId, verdict, emphasized },
    );
  }
  return decisions;
}
