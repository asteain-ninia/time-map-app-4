// 選択の状態。いま何を選んでいるかと、押してから離すまでの途中の状態を持つ。

import type { WorldCoordinate } from '../coordinate';
import type { FeatureId, VertexId } from '../ids';

/** アクティブ地物。0 件か 1 件。 */
export type ActiveFeature = FeatureId | null;

export const POINTER_PHASE = {
  /** ポインタ操作は行われていない。 */
  Idle: 'idle',
  /** 空いた所を押した。動かして離せば矩形選択、動かさなければ選択の解除になる。 */
  RectangleDraft: 'rectangleDraft',
  /**
   * 選択済みの頂点を押した。動かして離せば選択はそのまま、動かさなければこの頂点だけの
   * 選択になる。
   */
  VertexDrag: 'vertexDrag',
} as const;

/** 押してから離すまでの途中の状態。動いたかどうかは、押したときの位置から測る。 */
export type Transient =
  | { readonly phase: typeof POINTER_PHASE.Idle }
  | {
      readonly phase: typeof POINTER_PHASE.RectangleDraft;
      /** ドラッグ開始位置。選択矩形の 1 つの角になる。 */
      readonly origin: WorldCoordinate;
      /** 押したときに Shift を押していたか。真なら、矩形の中の頂点を選択に足す。 */
      readonly shiftHeld: boolean;
    }
  | {
      readonly phase: typeof POINTER_PHASE.VertexDrag;
      /** ドラッグ中の頂点を所有する地物。ドラッグ中は単一の所有地物に限られる。 */
      readonly ownerFeatureId: FeatureId;
      /** 押した頂点。動かさずに離すと、この頂点だけの選択になる。 */
      readonly pressedVertexId: VertexId;
      /** ドラッグ開始位置。移動量の基準になる。 */
      readonly origin: WorldCoordinate;
    };

export const IDLE_TRANSIENT: Transient = { phase: POINTER_PHASE.Idle };

/**
 * 選択の状態の全体。`vertexOwner` は、`vertexIds` が空のときだけ null になる。下の関数がこれを
 * 保つ。
 */
export interface SelectionState {
  readonly activeFeature: ActiveFeature;
  /** 選択されている頂点 ID の集合。空集合の場合は頂点が選択されていない。 */
  readonly vertexIds: ReadonlySet<VertexId>;
  /** 選択中の頂点を持つ地物。`vertexIds` が空のときだけ `null`。 */
  readonly vertexOwner: FeatureId | null;
  readonly transient: Transient;
}

/** 空の選択状態。アクティブ地物なし、選択頂点なし、操作なしを表す。 */
export const EMPTY_SELECTION: SelectionState = {
  activeFeature: null,
  vertexIds: new Set<VertexId>(),
  vertexOwner: null,
  transient: IDLE_TRANSIENT,
};

/** 頂点集合と所有地物を置き換える。集合が空のときは所有地物を `null` にする。 */
export function withVertexSet(
  state: SelectionState,
  ownerFeatureId: FeatureId,
  vertexIds: ReadonlySet<VertexId>,
): SelectionState {
  if (vertexIds.size === 0) {
    return { ...state, vertexIds: new Set<VertexId>(), vertexOwner: null };
  }
  return { ...state, vertexIds, vertexOwner: ownerFeatureId };
}

/** 頂点選択のみを解除する。アクティブ地物と一時的なポインタ操作状態は保持する。 */
export function withoutVertexSet(state: SelectionState): SelectionState {
  return { ...state, vertexIds: new Set<VertexId>(), vertexOwner: null };
}

// 頂点の選択の更新。持ち主が違う頂点を渡されたら、混ぜずに新しい選択を始める。

/** 頂点の選択を置き換える。空の集合を渡すと、頂点の選択を解除する。 */
export function replaceVertices(
  state: SelectionState,
  ownerFeatureId: FeatureId,
  vertexIds: ReadonlySet<VertexId>,
): SelectionState {
  return withVertexSet(state, ownerFeatureId, new Set(vertexIds));
}

/** 頂点 1 つの選択を切り替える（Shift + クリック）。 */
export function toggleVertex(
  state: SelectionState,
  ownerFeatureId: FeatureId,
  vertexId: VertexId,
): SelectionState {
  const sameOwner = state.vertexOwner === ownerFeatureId;
  const next = sameOwner ? new Set(state.vertexIds) : new Set<VertexId>();
  if (next.has(vertexId)) next.delete(vertexId);
  else next.add(vertexId);
  return withVertexSet(state, ownerFeatureId, next);
}

/** 頂点を選択に足す（Shift + 矩形選択）。 */
export function addVertices(
  state: SelectionState,
  ownerFeatureId: FeatureId,
  vertexIds: Iterable<VertexId>,
): SelectionState {
  const sameOwner = state.vertexOwner === ownerFeatureId;
  const next = sameOwner ? new Set(state.vertexIds) : new Set<VertexId>();
  for (const vid of vertexIds) next.add(vid);
  return withVertexSet(state, ownerFeatureId, next);
}

/**
 * `featureId` の頂点 `vertexId` をドラッグしたときに、一緒に動く選択中の頂点。`vertexId` は
 * 含まない。無ければ `undefined`。
 *
 * 一緒に動くのは、ドラッグした頂点が選択に入っていて、選択の持ち主が
 * `featureId` のときだけである。持ち主も確かめるのは、共有頂点では隣の地物が同じ番号を使うから。
 * 確かめないと、隣の地物で選択した頂点まで動く。
 */
export function companionVertexIdsFor(
  state: SelectionState,
  featureId: FeatureId,
  vertexId: VertexId,
): ReadonlySet<VertexId> | undefined {
  if (state.vertexOwner !== featureId) return undefined;
  if (!state.vertexIds.has(vertexId)) return undefined;
  const out = new Set<VertexId>();
  for (const id of state.vertexIds) {
    if (id !== vertexId) out.add(id);
  }
  return out.size === 0 ? undefined : out;
}

/** アクティブ地物を設定する（0 件または 1 件。解除するときは `null` を渡す）。 */
export function withActiveFeature(
  state: SelectionState,
  activeFeature: ActiveFeature,
): SelectionState {
  return { ...state, activeFeature };
}

/** 操作対象の地物を選び直す。別の地物の頂点は操作対象から外し、同じ所有者の頂点は保つ。 */
export function selectActiveFeature(state: SelectionState, activeFeature: ActiveFeature): SelectionState {
  const next = withActiveFeature(state, activeFeature);
  return activeFeature === state.vertexOwner ? next : withoutVertexSet(next);
}

/** 一時的なポインタ操作状態を置き換える。 */
export function withTransient(
  state: SelectionState,
  transient: Transient,
): SelectionState {
  return { ...state, transient };
}

/** 押してから離すまでの途中の状態だけを捨てる。選択は変えない。 */
export function discardTransient(state: SelectionState): SelectionState {
  return state.transient.phase === POINTER_PHASE.Idle
    ? state
    : { ...state, transient: IDLE_TRANSIENT };
}
