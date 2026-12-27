// U23 — the add-session state machine (FR-76 / FR-77 / FR-78, 教訓 5.2 / 5.7 /
// 5.8 / 5.19).
//
// Pure, framework-free domain logic: the add interaction (start → click vertices
// → confirm shape → property form → save / cancel) is an EXPLICIT state machine
// so every transition AND every temporary-state discard path is testable in
// plain Node without React / Canvas / Zustand (spec §実装方針「層分離」). The
// owning UI unit (U23 ui) holds ONE instance of this state in its session store
// and routes pointer / key events through these pure transitions; the
// transitions return a NEW state (immutable, 教訓 5.17) and never mutate input.
//
// This module is the SINGLE source of truth for the in-progress add state (spec
// §一時 UI 状態の単一の真実源): the current tool kind, the placed vertices, the
// cursor-follow preview point, the grid-snap on/off draft, the (face-only)
// parent selection. Generation happens at start ONLY; discarding happens through
// the SINGLE `resetSession` helper that every exit path funnels through (開始・
// 確定・キャンセル・ツール切替・モード切替 — 教訓 5.2 全経路で破棄).
//
// 教訓 5.18 (empty is a true value): "0 placed vertices" is the empty array `[]`
// and "no parent selected" is an explicit discriminated value, never conflated
// with a falsy short-circuit. Callers test `vertices.length` / the parent kind.

import type { WorldCoordinate } from '../coordinate';
import { placedShortWay } from '../geo/long-edge';
import type { FeatureId, VertexId } from '../ids';
import type { PoleSide } from '../ring';
import type { SpanSide } from '../world-ring/pole-span';
import { cornerAtFirst, undonePlacement, type PlacementAfterFirst } from '../world-ring/circling-draft';

// --- Add-tool kind (型・定数・ファクトリ経由; 教訓 5.19) ----------------------

/**
 * The add-tool kind discriminant (FR-76). Branching on which shape is being
 * added always goes through this constant / the helpers below — never a bare
 * display string (教訓 5.19), so create / preview / confirm / save share one
 * value.
 */
export const ADD_TOOL_KIND = {
  /** Point feature: a single click confirms the shape (FR-18 / FR-76). */
  Point: 'point',
  /** Line feature: 2+ clicks then an explicit complete (FR-19 / FR-76). */
  Line: 'line',
  /** Face (leaf) feature: 3+ clicks then closing to the start (FR-20 / FR-76). */
  Face: 'face',
} as const;

export type AddToolKind = (typeof ADD_TOOL_KIND)[keyof typeof ADD_TOOL_KIND];

/** The minimum placed-vertex count each tool needs before it can confirm. */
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

// --- Parent selection (face only; FR-77 / FR-39, 教訓 5.18) ------------------

/**
 * **その道具は上位領域を選ぶのか**（2026-09-06、2 回目の手直し）。
 *
 * 上位領域を聞くのは面だけである（FR-77 / FR-39）。ところが同じ規則が画面の 2 か所に
 * 別々に書かれていて、**片方だけが落ちていた** ―― 素性欄は面のときだけ上位領域の欄を
 * 出すのに（`AddPropertyForm` の `showParent`）、**既定の上位領域を決める側は道具を
 * 見ずに全部の道具で走って**いた。その結果、点を陸地の上に 1 つ打つだけで
 * 「その点が落ちた面」が黙って親になり、保存して開き直すと親の面が
 * **「末端なのに子を持つ」（形状保持規則の違反 `leaf-with-children`）** で修復ダイアログを
 * 出した（実データで再現。増分 4 の 2 回目の手直しの調査 8）。規則は 1 か所に置く
 * （教訓 5.13）。
 */
export function parentSelectableFor(kind: AddToolKind): boolean {
  return kind === ADD_TOOL_KIND.Face;
}

/**
 * **設定の「新規面の自動配色の既定」がその道具に効くか**（B182）。自動配色の対象は
 * 面だけなので、線・点は設定を外しても「自動配色を許可」で生まれる。分割・穴あけの
 * 新しい片は面なので効く（上位領域を聞かない形でも、道具の種類で決める）。
 */
export function autoColorDefaultAppliesFor(kind: AddToolKind): boolean {
  return kind === ADD_TOOL_KIND.Face;
}

/**
 * The parent-selection draft for a face add (FR-77). Modeled as a discriminated
 * value so "no parent yet decided", "explicitly top-level (親なし)" and "a
 * chosen parent face" are three DISTINCT states (教訓 5.18): an unset selection
 * is NOT the same as the user explicitly choosing 親なし. The default before any
 * choice is `Unset`; the UI forces a choice or treats `Unset` as top-level at
 * save (documented at the proposal-assembly site).
 */
export const PARENT_SELECTION_KIND = {
  /** No choice made yet (the initial draft state). */
  Unset: 'unset',
  /** Explicit 親なし — record as top-level (最上位フラグ真, FR-39). */
  TopLevel: 'top-level',
  /** A chosen existing face as the new face's parent. */
  Parent: 'parent',
} as const;

export type ParentSelection =
  | { readonly kind: typeof PARENT_SELECTION_KIND.Unset }
  | { readonly kind: typeof PARENT_SELECTION_KIND.TopLevel }
  | { readonly kind: typeof PARENT_SELECTION_KIND.Parent; readonly parentId: FeatureId };

export const PARENT_UNSET: ParentSelection = { kind: PARENT_SELECTION_KIND.Unset };
export const PARENT_TOP_LEVEL: ParentSelection = { kind: PARENT_SELECTION_KIND.TopLevel };

/** Build a "chosen parent" selection (factory, never a bare literal — 教訓 5.19). */
export function parentSelection(parentId: FeatureId): ParentSelection {
  return { kind: PARENT_SELECTION_KIND.Parent, parentId };
}

/**
 * 選ばれている上位領域を、名前の欄の値の形で読む: 選んだ面の id、`null` は「最上位」、`undefined` は未選択。
 * {@link parentSelection} / {@link PARENT_TOP_LEVEL} / {@link PARENT_UNSET} の逆向き。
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

// --- A placed vertex (with optional shared-vertex candidate; FR-30〜33) ------

/**
 * One vertex placed during the add. `coordinate` is the (possibly snapped) world
 * point. `sharedCandidateId` records, when the placement snapped onto an existing
 * vertex, that existing vertex's id so confirmation can mark this position a
 * shared-vertex candidate (FR-30〜33). The snap distance / candidate search is
 * delegated to U10/U24 (spec §やらないこと); this module only stores the result.
 */
export interface PlacedVertex {
  readonly coordinate: WorldCoordinate;
  /** The existing vertex this placement snapped onto, if any (FR-31 → FR-30共有). */
  readonly sharedCandidateId?: FeatureId | null;
  /**
   * 吸着先の **既存の頂点そのものの id**（FR-30〜33。増分 3 で足した）。
   *
   * **なぜ持ち主（`sharedCandidateId`）だけでは足りないのか**: このリポジトリで
   * 「頂点を共有している」とは **2 つの地物が同じ `VertexId` を参照している**ことである
   * （`editing/vertex-remap-snap.ts` の `applySharePair` / `editing/apply-proposal.ts` の `applyMovedVerticesToHistories`）。
   * 持ち主の地物 id は「誰と共有することになるか」を言うだけで、**どの頂点か**を言わない
   * ので、これだけでは新しい地物に同じ id を持たせられない。
   *
   * 増分 3 の着手時、実装計画は「配線だけで直る可能性がある」と書いていたが、現物では
   * `AddSnapshot.sharedCandidateIds` を **誰も読んでいなかった**（構築するのはテストだけ）。
   * つまり配線しても新しい地物は自前の新しい頂点を持つだけで、あとで隣の角を動かしても
   * 追随しない。ここに既存の id を運び、`proposal.ts` がそれを **採番せずに使い回す**ことで
   * 初めて「同じ角を共有する」が成立する。
   */
  readonly sharedVertexId?: VertexId | null;
  /**
   * この頂点が触れている（内側か境界の上にある）末端地物の全部。どれにも触れていなければ付けない。FR-29 の判定
   * （{@link terminalAroundAll}）に使う。隣り合う国の境の上の頂点は、両方の国に触れている（B725）。1 つだけを覚えると、
   * もう片方の国の中に面を描けなくなり、国を作成した順と頂点を置く順で結果が変わる。
   */
  readonly touchingTerminalIds?: readonly FeatureId[];
  /**
   * 吸着先の頂点の **保存されている座標**（＝体）。{@link coordinate} は押した位置と同じ
   * 周回へ寄せてあるので、日付変更線をまたいで描いていると 360 度ちょうど食い違う。
   * 共有頂点は 2 つの地物が同じ id を指すことなので、**保存する体は元の値でなければ
   * ならない**（読み込みの整合チェックが「同じ id なのに座標が違う」を咎める）。
   * 読み込み側はリングごとに連続へ戻すので、形は正しく復元される。
   */
  readonly sharedVertexCoordinate?: WorldCoordinate | null;
}

/** Build a placed vertex (factory; only attaches the optional fields when present). */
export function placedVertex(
  coordinate: WorldCoordinate,
  sharedCandidateId?: FeatureId | null,
  sharedVertexId?: VertexId | null,
  touchingTerminalIds?: readonly FeatureId[] | null,
  sharedVertexCoordinate?: WorldCoordinate | null,
): PlacedVertex {
  // 任意の項は **1 つずつ独立に**付ける。まとめて分岐させると、片方だけ渡した呼び出しが
  // 来たときにもう片方が黙って落ちる（「吸着したのに共有にならない」形で現れる）。
  let out: PlacedVertex = { coordinate };
  if (sharedCandidateId != null) out = { ...out, sharedCandidateId };
  if (sharedVertexId != null) out = { ...out, sharedVertexId };
  if (touchingTerminalIds != null && touchingTerminalIds.length > 0) out = { ...out, touchingTerminalIds };
  if (sharedVertexCoordinate != null) out = { ...out, sharedVertexCoordinate };
  return out;
}

/**
 * 置いた頂点の全部と、次の点が、どれも内側か境界の上にある末端地物（FR-29 の但し書き）。`touching` は次の点が触れている
 * 末端地物で、2 つ以上が当てはまれば先頭のものを返す。頂点がまだ無ければ `touching` の先頭。無ければ undefined。
 *
 * 返る末端地物があれば、その中に入れ子の面を描いているとみなして、内側にも頂点を置ける。1 つでも外にある頂点があるのに
 * 内側へ置くのは、隣を描いていて誤って重ねる操作なので断る。
 */
export function terminalAroundAll<T extends { readonly featureId: FeatureId }>(
  session: AddSession,
  touching: readonly T[],
): T | undefined {
  return touching.find(({ featureId }) =>
    session.vertices.every((v) => v.touchingTerminalIds?.includes(featureId) === true));
}

// --- The whole add session --------------------------------------------------

/**
 * The complete in-progress add state (spec §AddSession 相当). All transient
 * fields the spec enumerates live here as ONE value:
 *   - `tool`: the current add-tool kind (FR-76),
 *   - `vertices`: the placed vertices in click order (教訓 5.18 empty=[]) — point
 *     never exceeds 1,
 *   - `preview`: the cursor-follow preview point, null until the first hover,
 *   - `gridSnap`: the grid-snap on/off draft (FR-78),
 *   - `parent`: the face-only parent selection (FR-77); always {@link PARENT_UNSET}
 *     for point/line.
 *
 * The session is created ONLY by {@link startSession} and discarded ONLY by
 * {@link resetSession} (the single reset契約 every exit path runs — 教訓 5.2).
 */
export interface AddSession {
  readonly tool: AddToolKind;
  readonly vertices: readonly PlacedVertex[];
  readonly preview: WorldCoordinate | null;
  readonly gridSnap: boolean;
  readonly parent: ParentSelection;
  /**
   * 予告（増分 3 / 設計書 §E.1 の V2）: **いまカーソルが乗っている位置で確定したら
   * どこへ置かれるか**。吸着が効いていれば吸着先の座標と、共有することになる既存頂点の
   * 持ち主が入る。`preview`（生のカーソル位置）とは別に持つ ―― 描画は「押した場所」では
   * なく「置かれる場所」に琥珀の輪を描く必要があるため。
   *
   * 決めるのは呼び出し側（U10/U24 の当たり判定 → `resolveSnap`）で、ここは結果を持つ
   * だけである（この module は距離の判定を一切しない ―― spec §やらないこと）。
   * 吸着していないカーソル移動では `sharedCandidateId` が null になる。
   */
  readonly previewSnap: PreviewSnap | null;
  /**
   * 利用者が［一周の輪郭にする］で一周と決めたか。1〜2 点の輪だけが読む（3 点以上は置いた点の並びで決まる。
   * `circling-draft.ts` の `readCircling`）。
   */
  readonly circledByUser: boolean;
  /** 利用者が［反対側にする］で選んだ土地の側。null なら近い極の側。一周の輪だけが読む。 */
  readonly circlingSide: PoleSide | null;
  /** 世界を一周した輪で、最初の点を押して閉じた直後か。続けて点を置くと、押した所が角になる（{@link placeVertex}）。 */
  readonly returnedToFirst: boolean;
  /** 最初の点を押した直後の配置（置いた順）。取り消しが、足した角も一緒に戻すために読む。 */
  readonly afterFirst: readonly PlacementAfterFirst[];
  /** `preview` に点を置くと、その前に足される角（{@link placeVertex}）。仮の線を、置いた後と同じ形に描くために持つ。 */
  readonly previewCorner: PlacedVertex | null;
  /** 利用者が［反対側にする］で選んだ土地の側。null なら狭いほう。両方の極に 1 度ずつ触れる面だけが読む。 */
  readonly spanSide: SpanSide | null;
}

/**
 * 予告 1 件。`coordinate` は確定したときに実際に置かれる座標（吸着後）、
 * `sharedCandidateId` は共有することになる既存頂点の持ち主（吸着していなければ null）。
 */
export interface PreviewSnap {
  readonly coordinate: WorldCoordinate;
  readonly sharedCandidateId: FeatureId | null;
}

/**
 * Start a fresh add session for `tool` (spec §セッション開始). Any prior session
 * is implicitly discarded because this returns a brand-new value — the caller
 * REPLACES its single session slot, which is the start-path discard (教訓 5.2 (a)).
 * `gridSnap` carries the current toggle preference (default off) into the new
 * session so a user's grid choice persists across tool starts; everything else
 * starts empty (no vertices, no preview, parent unset).
 */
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
    returnedToFirst: false,
    afterFirst: [],
    previewCorner: null,
    spanSide: null,
  };
}

/**
 * The single reset契約 (spec §一時状態の全経路破棄, 教訓 5.2). Returns `null` —
 * the absence of a session — so EVERY discard path (キャンセル・確定後・ツール
 * 切替・モード切替) funnels through this one helper and the caller's session slot
 * becomes `null`. There is no "partial reset": discarding the session drops the
 * vertices, preview, parent selection and grid draft together.
 */
export function resetSession(): null {
  return null;
}

// --- Vertex placement (click) -----------------------------------------------

/**
 * Place a vertex at `coordinate` (a confirming click; the input layer routes
 * drags to pan, 教訓 5.8). For a point tool the session holds AT MOST one vertex:
 * a second placement REPLACES the first (a point is a single position; clicking
 * again just relocates it before save). For line / face the vertex is appended in
 * click order. `sharedCandidateId` (optional) records a snap onto an existing
 * vertex (FR-30〜33). Placing also clears any stale preview at that position is
 * unnecessary — the preview is updated independently by {@link updatePreview}.
 *
 * 線・面の点は、直前の点から短いほうでつながる周へ置く（{@link placedShortWay}）。吸着先の体
 * （`sharedVertexCoordinate`）は保存されている座標のまま運ぶ。
 */
export function placeVertex(
  session: AddSession,
  coordinate: WorldCoordinate,
  sharedCandidateId?: FeatureId | null,
  sharedVertexId?: VertexId | null,
  touchingTerminalIds?: readonly FeatureId[] | null,
  sharedVertexCoordinate?: WorldCoordinate | null,
): AddSession {
  const corner = cornerBefore(session, coordinate);
  const placed = corner === null ? session.vertices : [...session.vertices, corner];
  const previous = session.tool === ADD_TOOL_KIND.Point ? undefined : placed.at(-1)?.coordinate;
  const v = placedVertex(
    placedShortWay(previous, coordinate),
    sharedCandidateId,
    sharedVertexId,
    touchingTerminalIds,
    sharedVertexCoordinate,
  );
  // 予告は「まだ置かれていない点」の話なので、置いた瞬間に捨てる（教訓 5.2: 一時状態は
  // 全経路で破棄する）。次のカーソル移動が新しい予告を入れる。
  if (session.tool === ADD_TOOL_KIND.Point) {
    // A point holds exactly one vertex; re-click relocates it.
    return { ...session, vertices: [v], previewSnap: null };
  }
  const vertices = [...placed, v];
  const afterFirst = session.returnedToFirst
    ? [...session.afterFirst, { from: session.vertices.length, to: vertices.length }]
    : session.afterFirst;
  return { ...session, vertices, previewSnap: null, returnedToFirst: false, afterFirst, previewCorner: null };
}

/** {@link cornerAtFirst} の角。1 つの輪が同じ頂点を 2 回引かないように、吸着先の頂点は持たせない。 */
function cornerBefore({ returnedToFirst, vertices }: AddSession, next: WorldCoordinate): PlacedVertex | null {
  const corner = returnedToFirst ? cornerAtFirst(vertices.map((v) => v.coordinate), next) : null;
  return corner === null ? null : placedVertex(corner, null, null, vertices[0]?.touchingTerminalIds);
}

/**
 * Update the cursor-follow preview point (spec §カーソル追従プレビュー). High-
 * frequency; the owning unit keeps this in the Zustand session store so the
 * Canvas subscribes and the React render path is NOT taken (技術方針 2.3 / 2.5).
 * A point tool with a vertex already placed still updates preview (harmless) but
 * the render layer only previews an edge for line/face.
 *
 * `besideFirst` は、最初の点の上か、そのすぐ横か。そこに置いても、右の端の角は足さない。
 */
export function updatePreview(
  session: AddSession,
  coordinate: WorldCoordinate,
  previewSnap: PreviewSnap | null = null,
  besideFirst = false,
): AddSession {
  return { ...session, preview: coordinate, previewSnap, previewCorner: besideFirst ? null : cornerBefore(session, coordinate) };
}

/**
 * カーソルを追う点と吸着の予告をまとめて捨てる。形を確定したら、もう次の頂点を置く
 * ことはないので、カーソルの位置へ伸びる辺・仮の頂点・琥珀の輪は役目を終える。
 * 置いた頂点はそのまま残す（保存するまで、確定した形として地図に見せる）。
 */
export function clearPreview(session: AddSession): AddSession {
  if (session.preview === null && session.previewSnap === null) return session;
  return { ...session, preview: null, previewSnap: null, previewCorner: null };
}

// --- Vertex undo (Ctrl+Z; FR-78, 取消が頂点 0 のときの振る舞い) --------------

/**
 * The result of an undo at zero vertices (spec §注意点 取消が頂点 0 のとき).
 * Discriminated so the caller branches on a value (教訓 5.19): when there is at
 * least one vertex, `removed` removes the last one and returns the new session;
 * when there are none, `cancelled` signals the add flow itself is cancelled (the
 * defined behavior — an undo past the first vertex backs out of the add) so the
 * caller runs the reset契約.
 */
export const UNDO_RESULT = {
  /** A vertex was removed; `session` is the updated state. */
  Removed: 'removed',
  /** No vertex remained; the add flow is cancelled (run resetSession). */
  Cancelled: 'cancelled',
} as const;

export type UndoResult =
  | { readonly kind: typeof UNDO_RESULT.Removed; readonly session: AddSession }
  | { readonly kind: typeof UNDO_RESULT.Cancelled };

/**
 * Undo the last placement (FR-78 頂点 1 つずつの取消。最初の点を押した直後の配置は、足した角も一緒に戻す). Valid only while ≥1
 * vertex is placed; removing the last vertex leaves the session at 0 vertices
 * (ready to re-place). An undo with 0 vertices does NOT silently no-op: it is the
 * defined "back out of the add" path (spec §注意点) and returns `Cancelled` so
 * the caller discards the session (教訓 5.2). Decided by length, never a falsy
 * check (教訓 5.18).
 */
export function undoVertex(session: AddSession): UndoResult {
  if (session.vertices.length === 0) {
    return { kind: UNDO_RESULT.Cancelled };
  }
  const { count, returnedToFirst, afterFirst } = undonePlacement(session.vertices.length, session.afterFirst);
  const vertices = session.vertices.slice(0, count);
  // 点を全部戻したら次に描くのは別の図形なので、一周の印と選んだ側も戻す。
  const circling = vertices.length === 0 ? { circledByUser: false, circlingSide: null, spanSide: null } : {};
  return { kind: UNDO_RESULT.Removed, session: { ...session, vertices, returnedToFirst, afterFirst, previewCorner: null, ...circling } };
}

// --- Grid-snap toggle (FR-78) -----------------------------------------------

/** Toggle the grid-snap draft on/off (FR-78). */
export function setGridSnap(session: AddSession, gridSnap: boolean): AddSession {
  return { ...session, gridSnap };
}

// --- Parent selection (face only; FR-77) ------------------------------------

/**
 * Set the parent selection draft (FR-77). For point/line this is a no-op-shaped
 * setter the UI never calls (the panel only shows for a face); it still writes
 * the value so a test can assert face-only usage. Choosing 親なし uses
 * {@link PARENT_TOP_LEVEL}; choosing a parent uses {@link parentSelection}.
 */
export function setParentSelection(
  session: AddSession,
  parent: ParentSelection,
): AddSession {
  return { ...session, parent };
}

/**
 * Re-validate the parent selection against a fresh candidate set (教訓 5.5). When
 * the timeline time changes the face's covering candidates change, so a
 * previously-chosen parent may no longer be eligible. If the chosen parent's id
 * is not in `eligibleParentIds`, the selection is cleared back to
 * {@link PARENT_UNSET} so the UI re-prompts (it never silently keeps an
 * ineligible parent). 親なし / unset are unaffected. Membership is decided by the
 * set, never a falsy short-circuit (教訓 5.18).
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

// --- Closing readiness (face; FR-76) ----------------------------------------

/**
 * Whether the current session has enough vertices to confirm its shape (FR-76):
 * point ≥1, line ≥2, face ≥3 (一周と決めた面は ≥1). Used to gate the complete / close trigger AND to
 * decide whether the render layer should draw the face closing line (which only
 * makes sense once a ring is closable). Decided by length (教訓 5.18).
 */
export function canConfirm(session: AddSession): boolean {
  return session.vertices.length >= (session.circledByUser ? 1 : minVerticesFor(session.tool));
}
