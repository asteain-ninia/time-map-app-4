// 追加ツールで描いている途中の状態。どの関数も、渡された状態を変えずに新しい状態を返す。
//
// 始めるときは {@link startSession}、捨てるときは必ず {@link resetSession} を通す。

import type { WorldCoordinate } from '../coordinate';
import { placedShortWay } from '../geo/long-edge';
import type { FeatureId, VertexId } from '../ids';
import type { PoleSide } from '../ring';
import type { SpanSide } from '../world-ring/pole-span';
import { pressesWithin, type FirstPress } from '../world-ring/circling-draft';

/** 追加する地物の種類。 */
export const ADD_TOOL_KIND = {
  Point: 'point',
  Line: 'line',
  Face: 'face',
} as const;

export type AddToolKind = (typeof ADD_TOOL_KIND)[keyof typeof ADD_TOOL_KIND];

/** 形を確定するのに要る点の数の下限。 */
export function minVerticesFor(kind: AddToolKind): number {
  switch (kind) {
    case ADD_TOOL_KIND.Point:
      return 1;
    case ADD_TOOL_KIND.Line:
      return 2;
    case ADD_TOOL_KIND.Face:
      return 3;
  }
}

/**
 * 上位領域を選べる種類か（面だけ）。入力欄を表示するかと、既定の上位領域を決めるかの両方で使う。
 * 片方だけで種類を判定すると、点や線が面の下位領域になる。
 */
export function parentSelectableFor(kind: AddToolKind): boolean {
  return kind === ADD_TOOL_KIND.Face;
}

/**
 * 設定の「新規面の自動配色の既定」が効く種類か。自動配色の対象は面だけなので、
 * 点と線には効かない。
 */
export function autoColorDefaultAppliesFor(kind: AddToolKind): boolean {
  return kind === ADD_TOOL_KIND.Face;
}

/** 面の上位領域の選択。まだ選んでいないことと、最上位を選んだことを区別する。 */
export const PARENT_SELECTION_KIND = {
  /** まだ選んでいない。 */
  Unset: 'unset',
  /** 最上位を選んだ。 */
  TopLevel: 'top-level',
  /** 上位領域にする面を選んだ。 */
  Parent: 'parent',
} as const;

export type ParentSelection =
  | { readonly kind: typeof PARENT_SELECTION_KIND.Unset }
  | { readonly kind: typeof PARENT_SELECTION_KIND.TopLevel }
  | { readonly kind: typeof PARENT_SELECTION_KIND.Parent; readonly parentId: FeatureId };

export const PARENT_UNSET: ParentSelection = { kind: PARENT_SELECTION_KIND.Unset };
export const PARENT_TOP_LEVEL: ParentSelection = { kind: PARENT_SELECTION_KIND.TopLevel };

/** 選んだ面から、上位領域の選択を作る。 */
export function parentSelection(parentId: FeatureId): ParentSelection {
  return { kind: PARENT_SELECTION_KIND.Parent, parentId };
}

/**
 * 上位領域の選択を、入力欄の値の形に直す。選んだ面の id、最上位なら `null`、未選択なら
 * `undefined`。
 */
export function chosenParentOf(selection: ParentSelection): FeatureId | null | undefined {
  switch (selection.kind) {
    case PARENT_SELECTION_KIND.Unset:
      return undefined;
    case PARENT_SELECTION_KIND.TopLevel:
      return null;
    case PARENT_SELECTION_KIND.Parent:
      return selection.parentId;
  }
}

/** 置いた頂点 1 つ。`coordinate` は、吸着した後の座標。 */
export interface PlacedVertex {
  readonly coordinate: WorldCoordinate;
  /** 吸着した既存の頂点を持つ地物。 */
  readonly sharedCandidateId?: FeatureId | null;
  /**
   * 吸着した既存の頂点の id。新しい地物にも同じ id を使わせて、頂点を共有する。持ち主の地物の
   * id だけでは、どの頂点かが分からない。
   */
  readonly sharedVertexId?: VertexId | null;
  /**
   * この頂点が内側または境界上にある末端地物のすべて。無ければ設定しない。{@link terminalAroundAll}
   * で使う。隣り合う国の境界上の頂点は、両方に触れている。1 つだけ保持すると、もう片方の国の中に
   * 面を描けず、国を作った順や頂点を置く順で結果が変わる。
   */
  readonly touchingTerminalIds?: readonly FeatureId[];
  /**
   * 吸着した頂点の、保存されている座標。{@link coordinate} はクリックした位置と同じ周の経度に
   * 直してあるので、日付変更線をまたぐと 360 度違うことがある。記録にはこちらを使う。
   */
  readonly sharedVertexCoordinate?: WorldCoordinate | null;
}

/** 置いた頂点を作る。 */
export function placedVertex(
  coordinate: WorldCoordinate,
  sharedCandidateId?: FeatureId | null,
  sharedVertexId?: VertexId | null,
  touchingTerminalIds?: readonly FeatureId[] | null,
  sharedVertexCoordinate?: WorldCoordinate | null,
): PlacedVertex {
  // 省略できる項目は、1 つずつ別々に付ける。まとめて分岐すると、片方だけ渡されたときに、もう片方が
  // 気づかれないまま欠落する。
  let out: PlacedVertex = { coordinate };
  if (sharedCandidateId != null) out = { ...out, sharedCandidateId };
  if (sharedVertexId != null) out = { ...out, sharedVertexId };
  if (touchingTerminalIds != null && touchingTerminalIds.length > 0) out = { ...out, touchingTerminalIds };
  if (sharedVertexCoordinate != null) out = { ...out, sharedVertexCoordinate };
  return out;
}

/**
 * 置いた頂点の全部と次の点が、どれも内側か境界の上にある末端地物。`touching` は次の点が
 * 触れている末端地物で、当てはまるものが 2 つ以上あれば先頭を返す。頂点がまだ無ければ
 * `touching` の先頭。
 *
 * 返る末端地物があれば、その中に面を描いているとみなし、内側にも頂点を置ける。
 * 外にも頂点があるのに内側へ置くのは、隣の面を描いていて誤って重ねる操作なので、断る。
 */
export function terminalAroundAll<T extends { readonly featureId: FeatureId }>(
  session: AddSession,
  touching: readonly T[],
): T | undefined {
  return touching.find(({ featureId }) =>
    session.vertices.every((v) => v.touchingTerminalIds?.includes(featureId) === true));
}

/**
 * 描いている途中の状態。`vertices` は置いた順で、点なら 1 つまで。`preview` は、
 * 次にクリックすると点を置く位置で、カーソルが地図に乗るまでは null。`parent` は面のときだけ
 * 使う。
 */
export interface AddSession {
  readonly tool: AddToolKind;
  readonly vertices: readonly PlacedVertex[];
  readonly preview: WorldCoordinate | null;
  readonly gridSnap: boolean;
  readonly parent: ParentSelection;
  /**
   * いまのカーソルの位置でクリックしたときに置かれる座標と、共有する頂点の持ち主。
   * 頂点を共有することを、地図の輪と文で知らせるために使う。何に吸着するかは、呼び出し側が
   * 決める。
   */
  readonly previewSnap: PreviewSnap | null;
  /**
   * 利用者が［一周の輪郭にする］を選んだか。1〜2 点の輪だけで参照する。3 点以上は、置いた点の並びで
   * 決まる（`circling-draft.ts` の `readCircling`）。
   */
  readonly circledByUser: boolean;
  /** 利用者が［反対側にする］で選んだ土地の側。null なら近い極の側。一周の輪のときだけ参照する。 */
  readonly circlingSide: PoleSide | null;
  /**
   * 世界を一周した輪で、最初の点を押した記録（押した順）。押した位置が角になるかは、
   * `circling-draft.ts` の `drawnVertices` が現在の `vertices` から決める。`vertices` には、置いた
   * 点だけを入れる。
   */
  readonly firstPresses: readonly FirstPress<PlacedVertex>[];
  /**
   * 利用者が［反対側にする］で選んだ土地の側。null なら狭いほう。両方の極に 1 度ずつ触れる面だけで
   * 参照する。
   */
  readonly spanSide: SpanSide | null;
}

/**
 * 次に置く点。`coordinate` は吸着した後の座標、`sharedCandidateId` は吸着した頂点を持つ地物で、
 * 吸着していなければ null。
 */
export interface PreviewSnap {
  readonly coordinate: WorldCoordinate;
  readonly sharedCandidateId: FeatureId | null;
}

/** `tool` で描き始める。グリッド吸着の入り切りだけは、前の状態から引き継げる。 */
export function startSession(tool: AddToolKind, gridSnap = false): AddSession {
  return {
    tool,
    vertices: [],
    preview: null,
    gridSnap,
    parent: PARENT_UNSET,
    previewSnap: null,
    circledByUser: false,
    circlingSide: null,
    firstPresses: [],
    spanSide: null,
  };
}

/**
 * 描いている途中の状態を捨てる。取り消し・確定の後・ツールやモードの切り替えは、すべてここを
 * 通る。
 */
export function resetSession(): null {
  return null;
}

/**
 * `coordinate` に頂点を置く。点のツールでは、前の点を置き換える。線と面では後ろに足し、
 * 直前の点から短いほうでつながる周の経度に直す（{@link placedShortWay}）。
 * `sharedVertexCoordinate` は、保存されている座標のまま持つ。
 */
export function placeVertex(
  session: AddSession,
  coordinate: WorldCoordinate,
  sharedCandidateId?: FeatureId | null,
  sharedVertexId?: VertexId | null,
  touchingTerminalIds?: readonly FeatureId[] | null,
  sharedVertexCoordinate?: WorldCoordinate | null,
): AddSession {
  const previous = session.tool === ADD_TOOL_KIND.Point ? undefined : session.vertices.at(-1)?.coordinate;
  const v = placedVertex(
    placedShortWay(previous, coordinate),
    sharedCandidateId,
    sharedVertexId,
    touchingTerminalIds,
    sharedVertexCoordinate,
  );
  // 次に置く点の情報なので、置いたら捨てる。次にカーソルが動いたときに作り直す。
  if (session.tool === ADD_TOOL_KIND.Point) {
    // 点は 1 つだけ。もう一度クリックすると、位置を変える。
    return { ...session, vertices: [v], previewSnap: null };
  }
  return { ...session, vertices: [...session.vertices, v], previewSnap: null };
}

/** カーソルに付いて動く、次に置く点を更新する。カーソルが動くたびに呼ばれる。 */
export function updatePreview(
  session: AddSession,
  coordinate: WorldCoordinate,
  previewSnap: PreviewSnap | null = null,
): AddSession {
  return { ...session, preview: coordinate, previewSnap };
}

/** 次に置く点と吸着の情報を捨てる。形を確定した後は、もう点を置かないので使う。置いた頂点は残す。 */
export function clearPreview(session: AddSession): AddSession {
  if (session.preview === null && session.previewSnap === null) return session;
  return { ...session, preview: null, previewSnap: null };
}

/** 頂点を 1 つ取り消した結果。頂点が無いときに取り消すと、追加そのものをやめる。 */
export const UNDO_RESULT = {
  /** 頂点を 1 つ取り消した。 */
  Removed: 'removed',
  /** 取り消す頂点が無いので、追加をやめる。呼び出し側は {@link resetSession} を呼ぶ。 */
  Cancelled: 'cancelled',
} as const;

export type UndoResult =
  | { readonly kind: typeof UNDO_RESULT.Removed; readonly session: AddSession }
  | { readonly kind: typeof UNDO_RESULT.Cancelled };

/** 最後に置いた頂点を取り消す。頂点が無ければ `Cancelled` を返す。 */
export function undoVertex(session: AddSession): UndoResult {
  if (session.vertices.length === 0) {
    return { kind: UNDO_RESULT.Cancelled };
  }
  const vertices = session.vertices.slice(0, -1);
  const firstPresses = pressesWithin(session.firstPresses, vertices.length);
  // 点を全部戻したら次に描くのは別の図形なので、一周の印と選んだ側も戻す。
  const circling = vertices.length === 0 ? { circledByUser: false, circlingSide: null, spanSide: null } : {};
  return { kind: UNDO_RESULT.Removed, session: { ...session, vertices, firstPresses, ...circling } };
}

/** グリッド吸着を入り切りする。 */
export function setGridSnap(session: AddSession, gridSnap: boolean): AddSession {
  return { ...session, gridSnap };
}

/** 上位領域の選択を変える。面のときだけ使う。 */
export function setParentSelection(
  session: AddSession,
  parent: ParentSelection,
): AddSession {
  return { ...session, parent };
}

/**
 * 上位領域の候補が変わったときに、選んだ面がまだ候補にあるかを確かめる。無ければ未選択に戻し、
 * 画面で選び直してもらう。
 */
export function revalidateParent(
  session: AddSession,
  eligibleParentIds: ReadonlySet<FeatureId>,
): AddSession {
  if (session.parent.kind !== PARENT_SELECTION_KIND.Parent) {
    return session;
  }
  if (eligibleParentIds.has(session.parent.parentId)) {
    return session;
  }
  return { ...session, parent: PARENT_UNSET };
}

/** 形を確定できる数の頂点があるか。点は 1、線は 2、面は 3 以上（一周の輪郭は 1 以上）。 */
export function canConfirm(session: AddSession): boolean {
  return session.vertices.length >= (session.circledByUser ? 1 : minVerticesFor(session.tool));
}
