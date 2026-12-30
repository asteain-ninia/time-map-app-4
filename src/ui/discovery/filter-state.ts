// 表示の設定の状態と、その更新（FR-113）。このセッションだけのもので、地物のデータは変えない。

import type { FeatureId } from '../../domain/ids';

import {
  ALL_FEATURE_KIND_AXES,
  type FeatureKindAxis,
} from './axes';

export const OPACITY_MIN = 0;
export const OPACITY_MAX = 1;

/** 地物ごとの指定。`hidden: false` は何もしない（ほかの条件で隠れることはある）。 */
export interface IndividualOverride {
  readonly hidden: boolean;
}

/**
 * 表示の設定の全体。`depthThreshold` は、深さがこの値以下の地物を出す（`null` なら深さで絞らない）。
 * `emphasizedDepth` は強調する深さ。
 */
export interface FilterState {
  readonly kindVisible: Readonly<Record<FeatureKindAxis, boolean>>;
  readonly depthThreshold: number | null;
  readonly individual: ReadonlyMap<FeatureId, IndividualOverride>;
  readonly opacity: number;
  readonly emphasizedKinds: ReadonlySet<FeatureKindAxis>;
  readonly emphasizedDepth: number | null;
  readonly emphasizedIds: ReadonlySet<FeatureId>;
  // 種別（「島国」「州」など利用者が付けるもの）ごとの 3 つの切り替え。点・線・面とは別。
  /** その札を持つ地物を隠す。 */
  readonly hiddenKindLabels: ReadonlySet<string>;
  /** その種別の地物を薄くする。不透明度は強調のときと同じ `DIM_OPACITY_FACTOR`。 */
  readonly dimmedKindLabels: ReadonlySet<string>;
  /** その札を持つ地物を目立たせる（ほかが淡くなる）。 */
  readonly emphasizedKindLabels: ReadonlySet<string>;
}

function allKindsVisible(): Record<FeatureKindAxis, boolean> {
  const out = {} as Record<FeatureKindAxis, boolean>;
  for (const axis of ALL_FEATURE_KIND_AXES) out[axis] = true;
  return out;
}

export const DEFAULT_FILTER_STATE: FilterState = {
  kindVisible: allKindsVisible(),
  depthThreshold: null,
  individual: new Map(),
  opacity: OPACITY_MAX,
  emphasizedKinds: new Set(),
  emphasizedDepth: null,
  emphasizedIds: new Set(),
  hiddenKindLabels: new Set(),
  dimmedKindLabels: new Set(),
  emphasizedKindLabels: new Set(),
};

export const KIND_LABEL_TOGGLE = {
  /** 隠す。 */
  Hide: 'hide',
  /** 薄くする。 */
  Dim: 'dim',
  /** 目立たせる。 */
  Emphasize: 'emphasize',
} as const;

export type KindLabelToggle =
  (typeof KIND_LABEL_TOGGLE)[keyof typeof KIND_LABEL_TOGGLE];

/**
 * 種別の切り替え。変化が無ければ同じ参照を返す。
 *
 * 非表示と強調は同時に入れない（押した側を採り、反対側を外す）。両方入ると、
 * 強調が効いていないのに押された見た目になる。
 */
export function setKindLabelToggle(
  state: FilterState,
  kindLabel: string,
  toggle: KindLabelToggle,
  on: boolean,
): FilterState {
  const key =
    toggle === KIND_LABEL_TOGGLE.Hide
      ? 'hiddenKindLabels'
      : toggle === KIND_LABEL_TOGGLE.Dim
        ? 'dimmedKindLabels'
        : 'emphasizedKindLabels';
  const opposite =
    toggle === KIND_LABEL_TOGGLE.Hide
      ? 'emphasizedKindLabels'
      : toggle === KIND_LABEL_TOGGLE.Emphasize
        ? 'hiddenKindLabels'
        : null;
  const current = state[key];
  const clearOpposite =
    on && opposite !== null && state[opposite].has(kindLabel) ? opposite : null;
  if (current.has(kindLabel) === on && clearOpposite === null) return state;
  const next = new Set(current);
  if (on) next.add(kindLabel);
  else next.delete(kindLabel);
  if (clearOpposite === null) return { ...state, [key]: next };
  const cleared = new Set(state[clearOpposite]);
  cleared.delete(kindLabel);
  return { ...state, [key]: next, [clearOpposite]: cleared };
}

/** その種別（札）のトグルがいま入っているか。 */
export function kindLabelToggleOn(
  state: FilterState,
  kindLabel: string,
  toggle: KindLabelToggle,
): boolean {
  switch (toggle) {
    case KIND_LABEL_TOGGLE.Hide:
      return state.hiddenKindLabels.has(kindLabel);
    case KIND_LABEL_TOGGLE.Dim:
      return state.dimmedKindLabels.has(kindLabel);
    case KIND_LABEL_TOGGLE.Emphasize:
      return state.emphasizedKindLabels.has(kindLabel);
  }
}

export function setKindVisible(
  state: FilterState,
  axis: FeatureKindAxis,
  visible: boolean,
): FilterState {
  return { ...state, kindVisible: { ...state.kindVisible, [axis]: visible } };
}

/** `null` なら深さで絞らない。 */
export function setDepthThreshold(
  state: FilterState,
  threshold: number | null,
): FilterState {
  return { ...state, depthThreshold: threshold };
}

/** 不透明度は、呼び出し側で範囲を確かめてから渡す。 */
export function setOpacity(state: FilterState, opacity: number): FilterState {
  return { ...state, opacity };
}

export function setIndividualHidden(
  state: FilterState,
  featureId: FeatureId,
  hidden: boolean,
): FilterState {
  const next = new Map(state.individual);
  next.set(featureId, { hidden });
  return { ...state, individual: next };
}

export function setEmphasizedIds(
  state: FilterState,
  ids: Iterable<FeatureId>,
): FilterState {
  return { ...state, emphasizedIds: new Set(ids) };
}

export function setEmphasizedKinds(
  state: FilterState,
  kinds: Iterable<FeatureKindAxis>,
): FilterState {
  return { ...state, emphasizedKinds: new Set(kinds) };
}

/** 地物 1 件の強調を付け外しする。変化が無ければ同じ参照を返す。 */
export function setFeatureEmphasized(
  state: FilterState,
  featureId: FeatureId,
  emphasized: boolean,
): FilterState {
  if (state.emphasizedIds.has(featureId) === emphasized) return state;
  const next = new Set(state.emphasizedIds);
  if (emphasized) next.add(featureId);
  else next.delete(featureId);
  return { ...state, emphasizedIds: next };
}

/** 点・線・面の強調を付け外しする。変化が無ければ同じ参照を返す。 */
export function setKindEmphasized(
  state: FilterState,
  axis: FeatureKindAxis,
  emphasized: boolean,
): FilterState {
  if (state.emphasizedKinds.has(axis) === emphasized) return state;
  const next = new Set(state.emphasizedKinds);
  if (emphasized) next.add(axis);
  else next.delete(axis);
  return { ...state, emphasizedKinds: next };
}

/** `null` なら深さの強調をやめる。 */
export function setEmphasizedDepth(
  state: FilterState,
  depth: number | null,
): FilterState {
  return { ...state, emphasizedDepth: depth };
}

/**
 * 強調をすべて外す。{@link emphasisActive} が数えるものは全部ここで外すこと。残ると、
 * ほかの地物が薄いまま戻せなくなる。変化が無ければ同じ参照を返す。
 */
export function clearEmphasis(state: FilterState): FilterState {
  if (!emphasisActive(state)) return state;
  return {
    ...state,
    emphasizedKinds: new Set(),
    emphasizedKindLabels: new Set(),
    emphasizedDepth: null,
    emphasizedIds: new Set(),
  };
}

/**
 * 存在しない地物の指定を取り除く。変化が無ければ同じ参照を返す。
 *
 * 残すと、取り消し・やり直しで同じ id が戻ったときに、古い強調が付く。
 */
export function reconcileToLiveFeatures(
  state: FilterState,
  liveFeatureIds: ReadonlySet<FeatureId>,
): FilterState {
  let emphasizedChanged = false;
  const emphasizedIds = new Set<FeatureId>();
  for (const id of state.emphasizedIds) {
    if (liveFeatureIds.has(id)) emphasizedIds.add(id);
    else emphasizedChanged = true;
  }

  let individualChanged = false;
  const individual = new Map<FeatureId, IndividualOverride>();
  for (const [id, override] of state.individual) {
    if (liveFeatureIds.has(id)) individual.set(id, override);
    else individualChanged = true;
  }

  if (!emphasizedChanged && !individualChanged) return state;
  return {
    ...state,
    ...(emphasizedChanged ? { emphasizedIds } : {}),
    ...(individualChanged ? { individual } : {}),
  };
}

/** どれかの強調が効いているか。 */
export function emphasisActive(state: FilterState): boolean {
  if (state.emphasizedIds.size > 0) return true;
  if (state.emphasizedKinds.size > 0) return true;
  if (state.emphasizedKindLabels.size > 0) return true;
  return state.emphasizedDepth !== null;
}

/** 個別の非表示をすべて外す。変化が無ければ同じ参照を返す。 */
export function clearIndividualOverrides(state: FilterState): FilterState {
  if (state.individual.size === 0) return state;
  return { ...state, individual: new Map() };
}

/** 何も絞っていないか。真なら、地物ごとの判定と深さの計算を丸ごと省ける。 */
export function isFilterInert(state: FilterState): boolean {
  if (state.opacity !== OPACITY_MAX) return false;
  if (state.depthThreshold !== null) return false;
  // 種別（札）ごとの 3 トグル。どれか 1 つでも入っていれば効いている。
  if (state.hiddenKindLabels.size > 0) return false;
  if (state.dimmedKindLabels.size > 0) return false;
  for (const axis of ALL_FEATURE_KIND_AXES) {
    if (!state.kindVisible[axis]) return false;
  }
  // 強調は上で確かめたので、残りは個別の非表示だけ。
  if (emphasisActive(state)) return false;
  for (const override of state.individual.values()) {
    if (override.hidden) return false;
  }
  return true;
}
