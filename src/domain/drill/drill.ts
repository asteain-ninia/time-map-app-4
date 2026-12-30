// 穴あけの実行。範囲を確かめ、元の地物に穴をあけ、新しい末端地物を作り、元の地物の上位領域を
// 継がせた編集案を返す。確定と履歴は、呼び出し側が `toEditProposal` を通して行う。成功すると必ず
// 地物が 1 つ増える。

import { type WorldCoordinate } from '../coordinate';
import type { Feature, LeafFeature, NewFeatureProperties } from '../feature';
import { FEATURE_KIND } from '../feature';
import type { FeatureId, ShapeToolIdPorts, VertexId } from '../ids';
import { shapeCirclesWorld } from '../ring';
import type { TimePoint } from '../time/time-point';
import type { VertexStore } from '../vertex';
import type { VertexReuseCheck } from '../vertex-reuse';
import {
  checkDrillable,
  DRILL_CHECK_STATUS,
  DRILL_REJECT,
  outlineCrossesItself,
  type DrillRejectKind,
} from './drill-geometry';
import { drillRejectMessage } from './messages';
import {
  assembleDrillProposal,
  type DrillEditProposal,
} from './proposal';

/** 穴あけの入力。`target` には集約地物も渡せるが、断る。 */
export interface DrillInput {
  readonly target: Feature;
  readonly store: VertexStore;
  /** くり抜く範囲。閉じた輪の 3 点以上。 */
  readonly region: readonly WorldCoordinate[];
  /** 範囲の点が吸着した既存の頂点。2 つの形にその位置の頂点があれば、同じ頂点を使う。 */
  readonly snappedVertexIds?: readonly VertexId[];
  /** 編集する時点。 */
  readonly editBaseTime: TimePoint;
  readonly newProperties: NewFeatureProperties;
  readonly ids: ShapeToolIdPorts;
  /**
   * 元の頂点を新しい地物が使い回してよいかの判定（`createVertexReuseCheck`）。後の歴史の錨に
   * 出てくる頂点は使い回さない。省略すると、いつも使い回す。
   */
  readonly reusable?: VertexReuseCheck;
}

export const DRILL_STATUS = {
  Drilled: 'drilled',
  Rejected: 'rejected',
} as const;

/** 成功。編集案と、選択し直すための地物の id を持つ。 */
export interface DrillSucceeded {
  readonly status: typeof DRILL_STATUS.Drilled;
  readonly proposal: DrillEditProposal;
  /** 穴のあいた元の地物。 */
  readonly originalFeatureId: FeatureId;
  /** 新規生成された新地物 id. */
  readonly newFeatureId: FeatureId;
  /** 新しい地物が継いだ上位領域。最上位なら `undefined`。 */
  readonly inheritedParentId: FeatureId | undefined;
  readonly anchorTime: TimePoint;
}

/** 断ったとき。種類と、利用者に見せる文を持つ。 */
export interface DrillRejected {
  readonly status: typeof DRILL_STATUS.Rejected;
  readonly reason: DrillRejectKind;
  readonly message: string;
}

export type DrillResult = DrillSucceeded | DrillRejected;

function reject(reason: DrillRejectKind): DrillRejected {
  return { status: DRILL_STATUS.Rejected, reason, message: drillRejectMessage(reason) };
}

/** 細さで断るときの理由。面の輪郭がもともと交わっていれば、原因は細さでなくその交わりである。 */
function thinReason({ target, store }: DrillInput): DrillRejectKind {
  const crossed = target.kind === FEATURE_KIND.Leaf && outlineCrossesItself(target, store);
  return crossed ? DRILL_REJECT.TargetSelfIntersecting : DRILL_REJECT.TooThin;
}

/** 穴あけを実行し、編集案か断る理由を返す。入力は変更しない。 */
export function drillRegion(input: DrillInput): DrillResult {
  const check = checkDrillable(input.target, input.store, input.region);
  if (check.status === DRILL_CHECK_STATUS.NotDrillable) {
    return reject(check.reason === DRILL_REJECT.TooThin ? thinReason(input) : check.reason);
  }

  // `checkDrillable` が末端地物だけを通すので、ここには届かない。型を絞るために書く。
  if (input.target.kind !== FEATURE_KIND.Leaf) {
    return reject(DRILL_REJECT.Internal);
  }
  const target: LeafFeature = input.target;

  const proposal = assembleDrillProposal({
    target,
    store: input.store,
    geometry: check,
    newProperties: input.newProperties,
    ids: input.ids,
    ...(input.snappedVertexIds === undefined ? {} : { snappedVertexIds: input.snappedVertexIds }),
    ...(input.reusable === undefined ? {} : { reusable: input.reusable }),
  });
  if (proposal === undefined) {
    return reject(shapeCirclesWorld(target.shape) ? DRILL_REJECT.WorldCircling : thinReason(input));
  }

  return {
    status: DRILL_STATUS.Drilled,
    proposal,
    originalFeatureId: proposal.originalFeatureId,
    newFeatureId: proposal.newFeature.id,
    inheritedParentId: proposal.inheritedParentId,
    anchorTime: input.editBaseTime,
  };
}
