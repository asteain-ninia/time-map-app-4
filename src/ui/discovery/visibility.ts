// 地物を描くか、どう見せるかの判定（FR-113）。描画・当たり判定・検索が同じ判定を使う。

import type { FeatureKind } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';

import { kindAxisOf } from './axes';
import {
  emphasisActive,
  type FilterState,
  OPACITY_MIN,
} from './filter-state';

/** 判定に使う、地物ごとの属性。 */
export interface FeatureDisplayMeta {
  readonly id: FeatureId;
  readonly kind: FeatureKind;
  /** 階層の深さ（最上位は 0）。面でなければ `null`。 */
  readonly depth: number | null;
  /** 種別（「島国」「州」など利用者が付けるもの）。点・線・面の `kind` とは別。無ければ空文字。 */
  readonly kindLabel?: string;
}

/** 強調中に、強調していない地物へ掛ける係数。 */
export const DIM_OPACITY_FACTOR = 0.25;

/** 判定の結果。`opacity` は隠れているとき 0。 */
export interface ResolvedFeatureDisplay {
  readonly featureId: FeatureId;
  readonly visible: boolean;
  readonly opacity: number;
  readonly emphasized: boolean;
}

function passesKind(state: FilterState, meta: FeatureDisplayMeta): boolean {
  return state.kindVisible[kindAxisOf(meta.kind)];
}

/** 種別の非表示に当たらないか。種別が空の地物は対象にならない。 */
function passesKindLabel(state: FilterState, meta: FeatureDisplayMeta): boolean {
  const label = meta.kindLabel ?? '';
  if (label.length === 0) return true;
  return !state.hiddenKindLabels.has(label);
}

/** 種別（札）の「薄くする」トグルが入っているか（不透明度 0.25 固定）。 */
function dimmedByKindLabel(state: FilterState, meta: FeatureDisplayMeta): boolean {
  const label = meta.kindLabel ?? '';
  if (label.length === 0) return false;
  return state.dimmedKindLabels.has(label);
}

function passesDepth(state: FilterState, meta: FeatureDisplayMeta): boolean {
  if (state.depthThreshold === null) return true;
  if (meta.depth === null) return true;
  return meta.depth <= state.depthThreshold;
}

/**
 * 地物 1 件の指定（`emphasizedIds`）以外で強調されているか。真なら、右クリックの強調を押しても見た
 * 目が変わらないので、メニューを押せなくする。
 */
export function isEmphasizedByOtherAxis(
  state: FilterState,
  meta: FeatureDisplayMeta,
): boolean {
  if (state.emphasizedKinds.has(kindAxisOf(meta.kind))) return true;
  const label = meta.kindLabel ?? '';
  if (label.length > 0 && state.emphasizedKindLabels.has(label)) return true;
  return (
    state.emphasizedDepth !== null &&
    meta.depth !== null &&
    meta.depth >= state.emphasizedDepth
  );
}

function isEmphasized(state: FilterState, meta: FeatureDisplayMeta): boolean {
  return state.emphasizedIds.has(meta.id) || isEmphasizedByOtherAxis(state, meta);
}

/** 判定の本体。`presentAtTime` は、現在時刻に存在するか。 */
export function resolveFeatureDisplay(
  state: FilterState,
  meta: FeatureDisplayMeta,
  presentAtTime: boolean,
): ResolvedFeatureDisplay {
  const override = state.individual.get(meta.id);
  const forcedHidden = override?.hidden === true;

  const visible =
    presentAtTime &&
    !forcedHidden &&
    passesKind(state, meta) &&
    passesKindLabel(state, meta) &&
    passesDepth(state, meta);

  if (!visible) {
    return {
      featureId: meta.id,
      visible: false,
      opacity: OPACITY_MIN,
      emphasized: false,
    };
  }

  const emphasized = isEmphasized(state, meta);
  const anyEmphasis = emphasisActive(state);

  // 種別の「薄くする」は強調とは別で、強調が無くても効く。両方に当たっても二重には掛けない。
  const emphasisDim = anyEmphasis && !emphasized ? state.opacity * DIM_OPACITY_FACTOR : null;
  const labelDim = dimmedByKindLabel(state, meta)
    ? state.opacity * DIM_OPACITY_FACTOR
    : null;
  const opacity =
    emphasisDim === null && labelDim === null
      ? state.opacity
      : Math.min(emphasisDim ?? state.opacity, labelDim ?? state.opacity);

  return { featureId: meta.id, visible: true, opacity, emphasized };
}

/** 隠れている理由。 */
export const HIDDEN_REASON = {
  /** 👁 で個別に隠した。 */
  Individual: 'individual',
  /** 種別（FR-40 の札）の［非表示］。 */
  KindLabel: 'kindLabel',
  /** 点 / 線 / 面 の軸。 */
  Kind: 'kind',
  /** 階層の深さ。 */
  Depth: 'depth',
} as const;

export type HiddenReason = (typeof HIDDEN_REASON)[keyof typeof HIDDEN_REASON];

/**
 * 隠れている理由（見えているなら null）。複数あるときは解除しやすい順に、個別 → 種別 → 点・線・面
 * → 深さ。
 */
export function hiddenReasonOf(
  state: FilterState,
  meta: FeatureDisplayMeta,
): HiddenReason | null {
  if (state.individual.get(meta.id)?.hidden === true) return HIDDEN_REASON.Individual;
  if (!passesKindLabel(state, meta)) return HIDDEN_REASON.KindLabel;
  if (!passesKind(state, meta)) return HIDDEN_REASON.Kind;
  if (!passesDepth(state, meta)) return HIDDEN_REASON.Depth;
  return null;
}
