// U22 の選択処理における、純粋な選択リデューサーである（NFR 5.8、教訓 5.8、5.2、5.24）。
//
// `(state, event) → new state` の単一の純粋関数として定義する。
// 副作用やフレームワークへの依存を持たず、イベント種別を `switch` 文で網羅的に検査する
// （教訓 5.19）。薄い Zustand ストアがこの関数の出力を反映する（技術方針 2.5）。
// Canvas はリデューサーではなくストアを購読する（技術方針 2.3）。
//
// このリデューサーは、押下から移動、解放までの一連の操作を扱う（教訓 5.8）。
// - 押下: 押下した座標、対象（頂点または空白）、修飾キーを記録する。
// - 移動: 一時状態（矩形の角やドラッグ位置）を更新する。
// - 解放: 押下時に記録した同じ基準位置から移動の有無を判定し、操作を確定する（教訓 5.24）。
//   クリックは置換または切り替え、ドラッグは矩形選択として処理する。
//   一時状態は解放時に必ず初期化する（教訓 5.2）。
//
// 選択中の頂点の移動処理はここでは決定しない。実際のドラッグ処理は U24 の編集セッションが行う。
// 具体的には `edit-session-adapter` が駆動する `domain/editing/move.moveDraggedVertexSet` が担う。
// 頂点ドラッグの解放時は一時状態を消去するだけとし、移動がなかった場合はクリックとして扱い、
// 押下した頂点で選択を置き換える。

import { assertNever } from '../assert-never';
import type { WorldCoordinate } from '../coordinate';
import type { FeatureId, VertexId } from '../ids';

import { deltaBetween, isZeroDelta, type HitResult } from './contracts';
import { HIT_KIND } from './contracts';
import {
  EMPTY_SELECTION,
  IDLE_TRANSIENT,
  POINTER_PHASE,
  type SelectionState,
  addVertices,
  discardTransient,
  replaceVertices,
  toggleVertex,
  withActiveFeature,
  withTransient,
  withoutVertexSet,
} from './state';

// --- イベント ---------------------------------------------------------------

export const SELECTION_EVENT = {
  /** 世界座標でポインターを押下したイベントである。当たり判定の結果を保持する。 */
  PointerDown: 'pointerDown',
  /** ポインターを世界座標上の別位置へ移動したイベントである。進行中の一時状態を更新する。 */
  PointerMove: 'pointerMove',
  /** ポインターを解放したイベントである。クリック、矩形選択、移動の操作を確定する。 */
  PointerUp: 'pointerUp',
  /** Escape キーを押下したイベントである。選択状態を消去し、一時状態を破棄する（FR-79）。 */
  Escape: 'escape',
  /**
   * ツールまたはモードを切り替えたイベントである（U20）。一時状態と選択状態を破棄する（教訓 5.2）。
   */
  Reset: 'reset',
} as const;

export type SelectionEvent =
  | {
      readonly kind: typeof SELECTION_EVENT.PointerDown;
      readonly at: WorldCoordinate;
      readonly hit: HitResult;
      readonly shiftHeld: boolean;
    }
  | { readonly kind: typeof SELECTION_EVENT.PointerMove; readonly at: WorldCoordinate }
  | { readonly kind: typeof SELECTION_EVENT.PointerUp; readonly at: WorldCoordinate }
  | { readonly kind: typeof SELECTION_EVENT.Escape }
  | { readonly kind: typeof SELECTION_EVENT.Reset };

// --- 矩形選択の当たり判定の受け取り -----------------------------------------
//
// 矩形選択が確定したとき、矩形内の頂点の当たり判定はここでは行わず、U24 が行う（spec スコープ
// 「やらないこと」）。リデューサー自身が幾何情報に直接アクセスしないように、
// このリゾルバー経由で結果を取得する（単一の真実源）。リゾルバーは所有者地物 ID と矩形内に含まれる
// 頂点の集合を返す。

export interface RectangleHit {
  readonly ownerFeatureId: FeatureId;
  readonly vertexIds: ReadonlySet<VertexId>;
}

export interface RectangleResolver {
  /**
   * 世界座標の矩形 `[a, b]` に含まれる頂点を返す。`a` と `b` は対角をなす任意の 2 点である。
   * 矩形内に頂点が 1 つも無い場合は `null` を返す。これは単一の所有者に属する結果とは区別される、
   * 正当な「該当なし」の応答である（教訓 5.18）。
   */
  verticesInRectangle(a: WorldCoordinate, b: WorldCoordinate): RectangleHit | null;
}

/** 常に該当なしを返すリゾルバーである。クリックのみを扱う処理の既定値として使う。 */
export const EMPTY_RECTANGLE_RESOLVER: RectangleResolver = {
  verticesInRectangle: () => null,
};

// --- 設定 -------------------------------------------------------------------

export interface ReduceOptions {
  /** ドラッグによる選択矩形の内部にある頂点を解決するリゾルバーである。実装は U24 が提供する。 */
  readonly rectangle?: RectangleResolver;
}

// --- リデューサー本体 -------------------------------------------------------

/**
 * 選択状態の純粋な遷移関数である。`state` は変更しない。
 * `PointerDown`、`PointerMove`、`PointerUp` で押下から移動、解放までを処理し、
 * `Escape` と `Reset` で選択を消去する。
 */
export function reduceSelection(
  state: SelectionState,
  event: SelectionEvent,
  options: ReduceOptions = {},
): SelectionState {
  switch (event.kind) {
    case SELECTION_EVENT.PointerDown:
      return onPointerDown(state, event.at, event.hit, event.shiftHeld);
    case SELECTION_EVENT.PointerMove:
      return onPointerMove(state, event.at);
    case SELECTION_EVENT.PointerUp:
      return onPointerUp(state, event.at, options);
    case SELECTION_EVENT.Escape:
      // FR-79: Escape キーにより、アクティブ地物、頂点選択セット、一時状態をすべて消去する。
      return EMPTY_SELECTION;
    case SELECTION_EVENT.Reset:
      // 教訓 5.2: ツールやモードの切り替え時は、一時状態と選択状態の両方を破棄する。
      return EMPTY_SELECTION;
    default:
      return assertNever(event);
  }
}

// --- 押下 -------------------------------------------------------------------

function onPointerDown(
  state: SelectionState,
  at: WorldCoordinate,
  hit: HitResult,
  shiftHeld: boolean,
): SelectionState {
  // 新しい押下では常に空の一時状態から開始し、以前の一時状態を持ち越さない（教訓 5.2）。
  const base = discardTransient(state);

  switch (hit.kind) {
    case HIT_KIND.FeatureBody:
      // FR-79: 地物本体を押下したときは、その地物を唯一のアクティブ地物とし、頂点選択を消去する。
      // 地物本体の選択は頂点選択とは別の操作であり、優先順位は固定されている（教訓 5.9）。
      // 地物本体のクリックは押下時に即座に確定するため、一時状態は作らない。
      // 続く移動操作はここでは扱わず、U24 が地物の移動として処理する。
      return withoutVertexSet(withActiveFeature(base, hit.featureId));

    case HIT_KIND.Vertex: {
      // 頂点の押下を処理する。押下した頂点がすでに選択されており所有者も一致する場合は、
      // 一括移動のドラッグを開始する（教訓 5.8）。そうでない場合は、別の場所で始まったドラッグを
      // 誤って確定しないよう、クリックや Shift+クリックの確定を解放時まで遅らせる。
      // ただし、移動しなかった場合にクリックとして扱えるよう、この頂点を基準としたドラッグの一時
      // 状態は記録しておく。Shift+クリックは移動ではなく選択集合の調整であるため、
      // ドラッグにはせず即座に切り替えとして確定する。すでに選択されている頂点であっても、
      // Shift 分岐を飛ばしてはならない（FR-80、教訓 5.9）。
      if (shiftHeld) {
        return applyVertexClick(base, hit.featureId, hit.vertexId, true);
      }
      // すでに選択されている頂点への通常の押下では、ドラッグの準備だけを行い、
      // 移動かクリックかの判定は解放時まで遅らせる（所有者も一致する場合、教訓 5.8、5.24）。
      // ここでは選択集合を変更しない。解放時に移動量が 0 であればクリックとして扱い、
      // この頂点 1 つで選択集合を置き換える（受け入れ基準 2、FR-80）。
      // 移動量がある場合は選択集合全体を移動する。押下時に確定してしまうと、すでに選択された頂点を
      // 動かさずにクリックして置き換える経路が失われる。
      const pressedSelected =
        state.vertexOwner === hit.featureId && state.vertexIds.has(hit.vertexId);
      if (pressedSelected) {
        return withTransient(base, {
          phase: POINTER_PHASE.VertexDrag,
          ownerFeatureId: hit.featureId,
          pressedVertexId: hit.vertexId,
          origin: at,
          current: at,
        });
      }
      // 未選択の頂点への通常の押下では、その場で選択集合をこの頂点で置き換え、
      // この頂点を起点にドラッグを準備する。これにより、クリック直後にそのまま動かしたときも新しい
      // 選択集合を移動できる（教訓 5.8 全パス）。
      const afterClick = applyVertexClick(base, hit.featureId, hit.vertexId, false);
      // 押下した頂点が結果的に選択状態である場合のみドラッグを準備する。
      // 選択解除された頂点のドラッグを開始しないためである。
      const stillSelected =
        afterClick.vertexOwner === hit.featureId &&
        afterClick.vertexIds.has(hit.vertexId);
      if (!stillSelected) {
        return afterClick;
      }
      return withTransient(afterClick, {
        phase: POINTER_PHASE.VertexDrag,
        ownerFeatureId: hit.featureId,
        pressedVertexId: hit.vertexId,
        origin: at,
        current: at,
      });
    }

    case HIT_KIND.Edge:
      // アクティブ地物の辺の中点ハンドルを押下したときは、選択変更ではなく U24 が担う新規頂点追加
      // 操作 `EDIT_TOOL.EdgeAdd` の開始となる（FR-87）。辺のハンドルはすでにアクティブな地物にのみ
      // 表示されるため、押下時に再選択や消去は行わず、選択集合とアクティブ地物をそのまま維持する
      // （教訓 5.9）。他の押下と同様に一時状態は破棄するが、ここでは頂点ドラッグや矩形選択の作成
      // 中の形は準備しない。
      return base;

    case HIT_KIND.Empty:
      // 空白を押下したときは、矩形選択の作成中の形を開始する（教訓 5.8）。
      // そのまま移動しなければ、解放時に選択状態を消去する。
      return withTransient(base, {
        phase: POINTER_PHASE.RectangleDraft,
        origin: at,
        current: at,
        shiftHeld,
      });

    default:
      return assertNever(hit);
  }
}

/** 頂点へのクリックを適用する。Shift キー押下時は切り替え、通常クリック時は置換となる（FR-80）。 */
function applyVertexClick(
  state: SelectionState,
  ownerFeatureId: FeatureId,
  vertexId: VertexId,
  shiftHeld: boolean,
): SelectionState {
  // 通常クリックは置換、Shift+クリックは切り替えとして動作する（FR-80）。
  // どちらも `state.ts` にある単一の頂点集合実装へ委譲し、この操作経路と薄いストアで同じ意味論を
  // 共有する（教訓 5.29、単一の真実源）。
  return shiftHeld
    ? toggleVertex(state, ownerFeatureId, vertexId)
    : replaceVertices(state, ownerFeatureId, new Set([vertexId]));
}

// --- 移動 -------------------------------------------------------------------

function onPointerMove(state: SelectionState, at: WorldCoordinate): SelectionState {
  switch (state.transient.phase) {
    case POINTER_PHASE.Idle:
      // 進行中の操作がない場合、ポインター移動は選択処理に対して何もしない。
      // ホバーは選択ではないためである。処理を省略せず、明示的に状態をそのまま返す（教訓 5.9）。
      return state;
    case POINTER_PHASE.RectangleDraft:
      return withTransient(state, { ...state.transient, current: at });
    case POINTER_PHASE.VertexDrag:
      return withTransient(state, { ...state.transient, current: at });
    default:
      return assertNever(state.transient);
  }
}

// --- 解放 -------------------------------------------------------------------

function onPointerUp(
  state: SelectionState,
  at: WorldCoordinate,
  options: ReduceOptions,
): SelectionState {
  const t = state.transient;
  switch (t.phase) {
    case POINTER_PHASE.Idle:
      // 一時状態がない状態で解放された場合は、確定すべき処理がない。
      // 例えば地物本体のクリックは押下時に確定済みであるため、状態をそのまま返す。
      return state;

    case POINTER_PHASE.RectangleDraft: {
      // 教訓 5.2: 結果の判定前に、すべての解放経路で作成中の形を消去する。
      const cleared = withTransient(state, IDLE_TRANSIENT);
      if (coordsEqual(t.origin, at)) {
        // 移動がなければ空白へのクリックであるため、選択状態を消去する（FR-79）。
        return EMPTY_SELECTION;
      }
      // 移動があれば矩形選択として、矩形内にある頂点を U24 に問い合わせる。
      const resolver = options.rectangle ?? EMPTY_RECTANGLE_RESOLVER;
      const inside = resolver.verticesInRectangle(t.origin, at);
      if (inside === null) {
        // 空の矩形であった場合、通常操作では選択を空にし、Shift 押下時は既存の選択集合を維持する。
        // 該当なしは正当な結果の 1 つである（教訓 5.18）。
        return t.shiftHeld ? cleared : EMPTY_SELECTION;
      }
      if (t.shiftHeld && cleared.vertexOwner === inside.ownerFeatureId) {
        // 同じ所有者に対する Shift+矩形選択では、既存の選択集合に追加する（FR-80）。
        return addVertices(cleared, inside.ownerFeatureId, inside.vertexIds);
      }
      // 通常の矩形選択、または所有者をまたぐ Shift+矩形選択では、矩形内の頂点集合で置き換える。
      return replaceVertices(cleared, inside.ownerFeatureId, inside.vertexIds);
    }

    case POINTER_PHASE.VertexDrag: {
      // 教訓 5.2: 結果にかかわらず、解放時はドラッグの一時状態を初期化する。
      const cleared = withTransient(state, IDLE_TRANSIENT);
      const delta = deltaBetween(t.origin, at);
      // 教訓 5.8、5.24: 移動がなかったためクリックとして扱い、押下した頂点 1 つで選択集合を
      // 置き換える（受け入れ基準 2、FR-80）。これにより複数選択をクリックした 1 頂点に絞り込める。
      // 押下時点ではクリックかドラッグかを判別できないため、この解放処理で判定する必要がある。
      if (isZeroDelta(delta)) {
        return applyVertexClick(cleared, t.ownerFeatureId, t.pressedVertexId, false);
      }
      // 移動を伴うドラッグの場合、頂点は U24 の編集セッションで移動済みであるため、
      // 選択集合をそのまま維持する。
      return cleared;
    }

    default:
      return assertNever(t);
  }
}

function coordsEqual(a: WorldCoordinate, b: WorldCoordinate): boolean {
  return a.lon === b.lon && a.lat === b.lat;
}
