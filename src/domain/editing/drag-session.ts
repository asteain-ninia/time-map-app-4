// 押してから離すまでのドラッグの状態。
//
// ツール・対象・始点・いまの位置・滑り・吸着を持つ一時的な値で、押したときに作り、
// 離す・取り消す・ツールやモードを替えると捨てる。ドラッグ中は記録を変えない。確定は
// `./edit-flow` が離したときに行う。動いていなければ（{@link isNoOp}）クリックとみなし、
// 何も確定しない。

import type { WorldCoordinate } from '../coordinate';
import { coordinatesEqual } from '../coordinate';
import { quantizeCoordinate } from '../geometry/quantize';
import type { FeatureId, RingId, VertexId } from '../ids';
import type { SlideBoundary } from './slide';
import type { SnapDecision } from './snap';

export const EDIT_TOOL = {
  /** 選択中の地物の全体を動かす。 */
  FeatureMove: 'feature-move',
  /** 頂点を 1 つ動かす。 */
  VertexMove: 'vertex-move',
  /** 辺を引いて、頂点を足す。 */
  EdgeAdd: 'edge-add',
} as const;

export type EditTool = (typeof EDIT_TOOL)[keyof typeof EDIT_TOOL];

/** 何を引いているか。 */
export type DragTarget =
  | {
      readonly tool: typeof EDIT_TOOL.FeatureMove;
      readonly featureId: FeatureId;
      /**
       * 押したときに予約した、動く頂点の新しい番号（元の番号 → 新しい番号）。外と共有して
       * 動かない頂点は含めない。確定では、実際に動いた頂点だけが新しい番号になる。予約が無ければ
       * 同じ番号のまま動く。
       */
      readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId>;
    }
  | {
      readonly tool: typeof EDIT_TOOL.VertexMove;
      readonly featureId: FeatureId;
      readonly vertexId: VertexId;
      /** 頂点が載る輪（面だけ）。 */
      readonly ringId?: RingId;
      /**
       * `vertexId` と一緒に同じ量だけ動く、ほかの選択中の頂点。`vertexId` は含めない。
       *
       * 記録にある頂点だけを入れる。{@link createNeighboursQuery} が、動く頂点の辺を障害物から
       * 外すのに使うので、まだ無い頂点（{@link DragTarget} の `newVertexId`）を混ぜると、
       * 隣の動かない辺まで外れる。
       *
       * 吸着と滑りは `vertexId` だけで決める。
       */
      readonly companionVertexIds?: ReadonlySet<VertexId>;
      /**
       * 押したときに予約した、動く頂点の新しい番号。吸着が成立した主の頂点は、
       * 吸着先の番号になるので使わない。
       */
      readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId>;
    }
  | {
      readonly tool: typeof EDIT_TOOL.EdgeAdd;
      readonly featureId: FeatureId;
      readonly startVertexId: VertexId;
      readonly endVertexId: VertexId;
      readonly ringId?: RingId;
      /**
       * 足す頂点の番号。押したときに決める。番号が無いと、ドラッグ中に吸着や共有の
       * 候補にできない。
       */
      readonly newVertexId: VertexId;
    };

/** ドラッグ中の滑りの状態。 */
export interface SlideState {
  readonly boundaries: readonly SlideBoundary[];
  readonly collided: boolean;
}

export const NO_SLIDE: SlideState = { boundaries: [], collided: false };

/** ドラッグの状態。`start` は押した位置、`preview` は制限を通した後のいまの位置。 */
export interface DragSession {
  readonly target: DragTarget;
  /** 動かしている頂点。地物の移動では undefined。 */
  readonly draggedVertexId?: VertexId;
  /** {@link draggedVertexId} と一緒に同じ量だけ動く頂点。1 つだけ動かすときは無い。 */
  readonly companionVertexIds?: ReadonlySet<VertexId>;
  readonly start: WorldCoordinate;
  readonly preview: WorldCoordinate;
  readonly slide: SlideState;
  /** いまの吸着の候補（無ければ null）。 */
  readonly snap: SnapDecision | null;
}

/** 押した位置でドラッグを始める。 */
export function beginDrag(target: DragTarget, pressAt: WorldCoordinate): DragSession {
  const start = quantizeCoordinate(pressAt);
  const base = {
    target,
    start,
    preview: start,
    slide: NO_SLIDE,
    snap: null as SnapDecision | null,
  };
  // 辺に足す頂点も、予約した番号で頂点の移動と同じように扱う。離したときに吸着していれば、
  // 共有頂点にできる。
  if (target.tool === EDIT_TOOL.VertexMove) {
    // 主の頂点を除き、空なら undefined にそろえる。後で使う側が調べ直さずに済む。
    const companions = withoutPrimary(target.companionVertexIds, target.vertexId);
    return companions === undefined
      ? { ...base, draggedVertexId: target.vertexId }
      : { ...base, draggedVertexId: target.vertexId, companionVertexIds: companions };
  }
  if (target.tool === EDIT_TOOL.EdgeAdd) {
    return { ...base, draggedVertexId: target.newVertexId };
  }
  return base;
}

/** 主の頂点を除いた写し。空なら undefined。渡された選択が後で変わっても影響しない。 */
function withoutPrimary(
  ids: ReadonlySet<VertexId> | undefined,
  primary: VertexId,
): ReadonlySet<VertexId> | undefined {
  if (ids === undefined || ids.size === 0) return undefined;
  const out = new Set<VertexId>();
  for (const id of ids) {
    if (id !== primary) out.add(id);
  }
  return out.size === 0 ? undefined : out;
}

/**
 * 一緒に動く頂点の全部（主の頂点を含む）。障害物を外す処理・仮の表示・強調が、これを使う。
 * 地物の移動では空。辺への追加では予約した番号だけ。
 */
export function movingVertexIds(session: DragSession): ReadonlySet<VertexId> {
  const primary = session.draggedVertexId;
  if (primary === undefined) return EMPTY_VERTEX_IDS;
  const companions = session.companionVertexIds;
  if (companions === undefined || companions.size === 0) return new Set<VertexId>([primary]);
  const out = new Set<VertexId>(companions);
  out.add(primary);
  return out;
}

const EMPTY_VERTEX_IDS: ReadonlySet<VertexId> = new Set<VertexId>();

export interface DragUpdate {
  readonly preview: WorldCoordinate;
  readonly slide?: SlideState;
  readonly snap?: SnapDecision | null;
}

/** 制限を通した位置・滑り・吸着で更新した、新しい状態を返す。 */
export function updateDrag(session: DragSession, update: DragUpdate): DragSession {
  const snap = update.snap === undefined ? session.snap : update.snap;
  return {
    ...session,
    // 位置を目盛りにそろえる。目盛りの外の移動量では、頂点ごとに丸めの向きが変わって形が崩れる。
    // 吸着している間はそろえない。位置は吸着先の頂点そのもので、周回をずらした連続の座標を
    // 保つため。
    preview: snap === null ? quantizeCoordinate(update.preview) : update.preview,
    slide: update.slide ?? session.slide,
    snap,
  };
}

/** 動いていないか（クリックか、始点へ戻した）。丸めた後の位置で比べる。 */
export function isNoOp(session: DragSession): boolean {
  return coordinatesEqual(quantizeCoordinate(session.preview), session.start);
}

/** 始点からいまの位置までの移動量。 */
export function dragDelta(session: DragSession): { readonly dLon: number; readonly dLat: number } {
  return {
    dLon: session.preview.lon - session.start.lon,
    dLat: session.preview.lat - session.start.lat,
  };
}

/**
 * ドラッグの状態を破棄する。確定・取り消し・ツールやモードの切り替えのどれもここを通る。確定は
 * {@link confirmRelease} が行う。
 */
export function discardDrag(): null {
  return null;
}
