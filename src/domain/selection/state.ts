// U22 選択機能の選択状態（単一の真実源）。
//
// 選択リデューサーが変換する純粋で不変の値であり、「いま何が選択されているか」を表す単一の真実
// 源である（spec §目的）。U22 が扱う 3 つの選択状態と、押下→移動→解放のシーケンスをリデューサーが
// 駆動するための一時的なポインタ操作状態を保持する（教訓 5.8）。
// 一時的な状態も値に含めることで、どの経路でも初期化済みの値に置き換えるだけで破棄できる
// （教訓 5.2）。
//
// この状態はフレームワークに依存しない `domain` に置き、薄い Zustand ストアがリデューサーの
// 出力をそのまま反映する（技術方針 2.5）。すべてプレーンなデータで構成するため、
// ストアと直接相互に変換できる（教訓 5.20）。

import type { WorldCoordinate } from '../coordinate';
import type { FeatureId, VertexId } from '../ids';

// --- アクティブ地物 (FR-79: 常に 0 件または 1 件) ---------------------------

/**
 * アクティブ地物は `FeatureId | null` である。保持できるのは常に 0 件または 1 件であり、
 * 複数の地物を同時にアクティブにはできない（FR-79）。複数のアクティブ地物を持つ状態は、
 * 型構造として表現できない（受け入れ基準 1）。
 */
export type ActiveFeature = FeatureId | null;

// --- 一時的なポインタ操作 (教訓 5.8 押下 → 移動 → 解放) ---------------------

export const POINTER_PHASE = {
  /** ポインタ操作は行われていない。 */
  Idle: 'idle',
  /**
   * 空白領域で押下され、範囲選択のドラフトを保持している状態。解放時に移動していれば
   * 範囲選択になり、移動していなければ選択解除になる。
   */
  RectangleDraft: 'rectangleDraft',
  /**
   * 選択済みの頂点で押下され、同時移動のドラッグを行っている状態。
   * 解放時に移動量が 0 でなければ選択集合を保ち（頂点の移動は U24 の編集セッションが行う）、
   * 移動していなければクリックとして扱って、押下した頂点 1 つに選択集合を置き換える。
   */
  VertexDrag: 'vertexDrag',
} as const;

/**
 * 一時的なポインタ操作の状態。各バリアントは押下時の基準座標を保持し、解放時に「移動したか」を押下
 * 時と同じ値から判定できるようにする（教訓 5.24: 単一の基準）。
 * `shiftHeld` は押下時に記録し、解放時の範囲選択で追加と置き換えのどちらを行うかを保持する。
 */
export type Transient =
  | { readonly phase: typeof POINTER_PHASE.Idle }
  | {
      readonly phase: typeof POINTER_PHASE.RectangleDraft;
      /** ドラッグ開始位置。選択矩形の 1 つの角になる。 */
      readonly origin: WorldCoordinate;
      /** 現在の対角の位置。移動時に更新され、移動前は `origin` と等しい。 */
      readonly current: WorldCoordinate;
      /**
       * 押下時に Shift キーが押されていたか。真の場合、範囲選択は置き換えではなく追加になる
       * （FR-80）。
       */
      readonly shiftHeld: boolean;
    }
  | {
      readonly phase: typeof POINTER_PHASE.VertexDrag;
      /** ドラッグ中の頂点を所有する地物。ドラッグ中は単一の所有地物に限られる。 */
      readonly ownerFeatureId: FeatureId;
      /**
       * 実際に押下された頂点（教訓 5.8）。選択済みの頂点を通常押下して移動せずに解放すると、
       * 選択集合はこの頂点 1 つだけに置き換えられる（受け入れ基準 2 / FR-80）。
       * ドラッグをクリックと誤判定しないため、置き換えの判定は押下時ではなく解放時に行う。
       */
      readonly pressedVertexId: VertexId;
      /** ドラッグ開始位置。移動量の基準になる（教訓 5.24）。 */
      readonly origin: WorldCoordinate;
      /** 現在のポインタ位置。移動時に更新され、移動前は `origin` と等しい。 */
      readonly current: WorldCoordinate;
    };

export const IDLE_TRANSIENT: Transient = { phase: POINTER_PHASE.Idle };

// --- 選択状態 (全体の値) ----------------------------------------------------

/**
 * 選択状態全体を表す値。`activeFeature`（FR-79）と `vertexIds`（FR-80）は永続する選択状態、
 * `vertexOwner` は現在の頂点集合を所有する単一の地物（FR-81）、`transient` はリセット経路ごとに
 * 破棄される進行中のポインタ操作状態（教訓 5.2）である。
 *
 * 不変条件として、`vertexOwner` は `vertexIds` が空でない場合に限り非 null になる。
 * 以下の構築関数がこの条件を維持するため、生の値同士が食い違わない（教訓 5.18: 空かどうかの判定は
 * 集合で行い、所有地物はそれに連動させる）。
 */
export interface SelectionState {
  readonly activeFeature: ActiveFeature;
  /** 選択されている頂点 ID の集合（FR-80）。空集合の場合は頂点が選択されていない。 */
  readonly vertexIds: ReadonlySet<VertexId>;
  /** 頂点集合の所有地物（FR-81）。`vertexIds` が空集合の場合に限り `null` になる。 */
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

// --- 構築関数 (所有地物と空集合の不変条件を維持) ----------------------------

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

// --- 頂点集合の操作 (FR-80 / FR-81: 単一の実装) -----------------------------
//
// replace / toggle / add は FR-80 が定める 3 つの頂点集合の更新操作である。
// リデューサーとストアに二重実装せずここにまとめることで、リデューサーと薄いストアの両方が同じ
// 単一の実装を参照する（教訓 5.29、単一の真実源）。3 つとも `withVertexSet` を通じて所有地物と空
// 集合の不変条件を維持し、FR-81 の単一所有ルールを守る。
// 現在の集合とは異なる所有地物を指定された場合、所有地物を混ぜずに新しい所有集合を開始する。

/**
 * 頂点集合を `ownerFeatureId` 所有の `vertexIds` に置き換える（FR-80 の通常クリックおよび通常範囲
 * 選択）。空集合を渡すと頂点選択コンテキストも解除される。
 */
export function replaceVertices(
  state: SelectionState,
  ownerFeatureId: FeatureId,
  vertexIds: ReadonlySet<VertexId>,
): SelectionState {
  return withVertexSet(state, ownerFeatureId, new Set(vertexIds));
}

/**
 * 指定した 1 頂点の選択状態を切り替える（FR-80 の Shift+クリック）。
 * 現在の集合とは異なる所有地物が指定された場合は、新しい所有地物の集合としてやり直す（FR-81: 頂点
 * 選択の所有地物は常に 1 つ）。
 */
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

/**
 * 頂点集合に頂点を追加する（FR-80 の Shift+範囲選択および範囲追加）。
 * 現在の集合とは異なる所有地物が指定された場合は、新しい所有地物の集合として開始する（FR-81）。
 */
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
 * FR-80 複数頂点同時移動で、`featureId` の頂点 `vertexId` をドラッグした際に一緒に動く他の選択済み
 * 頂点を返す。単一頂点の移動になる場合は `undefined` を返す。
 *
 * 規則を 1 か所に集約し、実際のドラッグ処理と将来の呼び出し側で挙動が食い違わないようにする
 * （教訓 5.29）。他の選択頂点が連動するのは、ドラッグした頂点自身が現在の選択集合に含まれており、
 * かつその選択集合を `featureId` が所有している場合だけである（FR-81）。
 * 他の頂点が選択されていても、未選択の頂点をドラッグすれば単一頂点移動になる。
 * これは解放時のリデューサーと一致する。リデューサーの `VertexDrag` 分岐は、
 * 選択済み頂点を押下した場合にしか開始されないためである。
 *
 * 所有地物の検査は防御的ではなく不可欠な処理である。頂点 ID は全体の頂点ストアのキーであり、
 * FR-30 の共有頂点では隣接する地物が同じ ID を参照する。
 * この検査が無いと、地物 B の頂点を選択した状態で地物 A 側の共有頂点をドラッグした際、
 * B の選択頂点がすべて連動してしまう。`vertexOwner` は `FeatureId | null` であり、
 * 1 つの選択が 2 つの所有地物にまたがることはないため、複数地物にまたがる選択は生じ得ない。
 *
 * 主となる頂点 `vertexId` は操作側で別途指定されるため戻り値から除外する。
 * 連動する頂点が無ければ `undefined` を返し、「連動対象なし」の表現を 1 種類に統一する
 * （教訓 5.18）。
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

/**
 * 一時的なポインタ操作状態をすべて破棄する（教訓 5.2）。
 * 確定、キャンセル、ツール切り替え、モード切り替え時に呼び出される。
 * 永続する選択状態には触れず、進行中のポインタ操作だけを待機状態に戻す。
 */
export function discardTransient(state: SelectionState): SelectionState {
  return state.transient.phase === POINTER_PHASE.Idle
    ? state
    : { ...state, transient: IDLE_TRANSIENT };
}

/** 範囲選択またはドラッグのポインタ操作が進行中の場合に限り真を返す。 */
export function isInteracting(state: SelectionState): boolean {
  return state.transient.phase !== POINTER_PHASE.Idle;
}
