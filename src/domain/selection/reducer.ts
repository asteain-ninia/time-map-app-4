// 選択の状態を変える純粋関数。押したときの位置と対象を覚え、離したときに、動いたかどうかで
// クリックか矩形選択かを決める。
//
// 選択中の頂点を動かす処理はここに無い（`edit-session-adapter` が `domain/editing/move.ts` の
// `moveDraggedVertexSet` を呼ぶ）。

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

export const SELECTION_EVENT = {
  /** 世界座標でポインターを押下したイベントである。当たり判定の結果を保持する。 */
  PointerDown: 'pointerDown',
  /** ポインターを解放したイベントである。クリック、矩形選択、移動の操作を確定する。 */
  PointerUp: 'pointerUp',
} as const;

export type SelectionEvent =
  | {
      readonly kind: typeof SELECTION_EVENT.PointerDown;
      readonly at: WorldCoordinate;
      readonly hit: HitResult;
      readonly shiftHeld: boolean;
    }
  | { readonly kind: typeof SELECTION_EVENT.PointerUp; readonly at: WorldCoordinate };

// 矩形の中の頂点を引く口。

export interface RectangleHit {
  readonly ownerFeatureId: FeatureId;
  readonly vertexIds: ReadonlySet<VertexId>;
}

export interface RectangleResolver {
  /** `a` と `b` を対角とする矩形の中の頂点と、その持ち主を返す。1 つも無ければ `null`。 */
  verticesInRectangle(a: WorldCoordinate, b: WorldCoordinate): RectangleHit | null;
}

/** 常に該当なしを返すリゾルバーである。クリックのみを扱う処理の既定値として使う。 */
export const EMPTY_RECTANGLE_RESOLVER: RectangleResolver = {
  verticesInRectangle: () => null,
};

export interface ReduceOptions {
  readonly rectangle?: RectangleResolver;
}

/** 選択の状態に出来事を 1 つ反映する。`state` は変更しない。 */
export function reduceSelection(
  state: SelectionState,
  event: SelectionEvent,
  options: ReduceOptions = {},
): SelectionState {
  switch (event.kind) {
    case SELECTION_EVENT.PointerDown:
      return onPointerDown(state, event.at, event.hit, event.shiftHeld);
    case SELECTION_EVENT.PointerUp:
      return onPointerUp(state, event.at, options);
    default:
      return assertNever(event);
  }
}

function onPointerDown(
  state: SelectionState,
  at: WorldCoordinate,
  hit: HitResult,
  shiftHeld: boolean,
): SelectionState {
  const base = discardTransient(state);

  switch (hit.kind) {
    case HIT_KIND.FeatureBody:
      // 地物の本体は、押したときに選択を確定する。
      return withoutVertexSet(withActiveFeature(base, hit.featureId));

    case HIT_KIND.Vertex: {
      // Shift を押しながらのクリックは、選択への追加と解除の切り替えなので、ドラッグにはせずに、
      // 押したときに確定する。
      if (shiftHeld) {
        return applyVertexClick(base, hit.featureId, hit.vertexId, true);
      }
      // 選択済みの頂点を押したときは、まだ選択を変えない。動かせば全部をまとめて移動し、
      // 動かさずに離せば、この頂点だけの選択にする。
      const pressedSelected =
        state.vertexOwner === hit.featureId && state.vertexIds.has(hit.vertexId);
      if (pressedSelected) {
        return withTransient(base, {
          phase: POINTER_PHASE.VertexDrag,
          ownerFeatureId: hit.featureId,
          pressedVertexId: hit.vertexId,
          origin: at,
        });
      }
      // 選択していない頂点なら、すぐにこの頂点だけの選択にする。押したまま動かしても、
      // この頂点が動く。
      const afterClick = applyVertexClick(base, hit.featureId, hit.vertexId, false);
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
      });
    }

    case HIT_KIND.Edge:
      // 辺の中点ハンドルは、頂点の追加を始めるだけで、選択は変えない。
      return base;

    case HIT_KIND.Empty:
      // 空いた所を押したら、矩形選択を始める。動かさずに離せば、選択を解除する。
      return withTransient(base, {
        phase: POINTER_PHASE.RectangleDraft,
        origin: at,
        shiftHeld,
      });

    default:
      return assertNever(hit);
  }
}

/** 頂点のクリックを反映する。Shift を押していれば切り替え、押していなければ置き換える。 */
function applyVertexClick(
  state: SelectionState,
  ownerFeatureId: FeatureId,
  vertexId: VertexId,
  shiftHeld: boolean,
): SelectionState {
  return shiftHeld
    ? toggleVertex(state, ownerFeatureId, vertexId)
    : replaceVertices(state, ownerFeatureId, new Set([vertexId]));
}

function onPointerUp(
  state: SelectionState,
  at: WorldCoordinate,
  options: ReduceOptions,
): SelectionState {
  const t = state.transient;
  switch (t.phase) {
    case POINTER_PHASE.Idle:
      return state;

    case POINTER_PHASE.RectangleDraft: {
      // 結果の判定前に、すべての解放経路で作成中の形を消去する。
      const cleared = withTransient(state, IDLE_TRANSIENT);
      if (coordsEqual(t.origin, at)) {
        // 移動がなければ空白へのクリックであるため、選択状態を消去する。
        return EMPTY_SELECTION;
      }
      const resolver = options.rectangle ?? EMPTY_RECTANGLE_RESOLVER;
      const inside = resolver.verticesInRectangle(t.origin, at);
      if (inside === null) {
        // 矩形の中に頂点が無いとき、Shift を押していれば選択を保ち、押していなければ空にする。
        return t.shiftHeld ? cleared : EMPTY_SELECTION;
      }
      if (t.shiftHeld && cleared.vertexOwner === inside.ownerFeatureId) {
        // 同じ所有者に対する Shift+矩形選択では、既存の選択集合に追加する。
        return addVertices(cleared, inside.ownerFeatureId, inside.vertexIds);
      }
      return replaceVertices(cleared, inside.ownerFeatureId, inside.vertexIds);
    }

    case POINTER_PHASE.VertexDrag: {
      // 結果にかかわらず、解放時はドラッグの一時状態を初期化する。
      const cleared = withTransient(state, IDLE_TRANSIENT);
      const delta = deltaBetween(t.origin, at);
      // 動かさずに離したらクリックとみなし、押した頂点だけの選択にする。
      if (isZeroDelta(delta)) {
        return applyVertexClick(cleared, t.ownerFeatureId, t.pressedVertexId, false);
      }
      // 頂点は編集の側がもう動かしているので、選択は変えない。
      return cleared;
    }

    default:
      return assertNever(t);
  }
}

function coordsEqual(a: WorldCoordinate, b: WorldCoordinate): boolean {
  return a.lon === b.lon && a.lat === b.lat;
}
