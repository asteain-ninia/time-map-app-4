// U25 — the hole/enclave add DRAFT state machine (FR-22 / FR-78, 教訓 5.2 / 5.7 /
// 5.8 / 5.18).
//
// LAYER: pure, framework-free `domain` logic. The add interaction (start → first
// click auto-classifies hole vs enclave → place ≥3 vertices → confirm ring) is an
// EXPLICIT state machine so every transition AND every transient-discard path is
// testable in plain Node without React / Canvas / Zustand. The owning UI unit
// holds ONE instance in its session store and routes pointer / key events through
// these pure transitions; each returns a NEW value (immutable, 教訓 5.17).
//
// This is the SINGLE source of truth for the in-progress ring-add state: the
// target face id, the auto-classified {@link RingAddMode} (decided ON the first
// click, not before), the placed vertices, the cursor-follow preview point, and
// the grid-snap draft. Generation happens at start ONLY; discarding happens
// through the SINGLE {@link resetDraft} helper every exit path funnels through
// (開始・確定・キャンセル・ツール切替・モード切替・選択解除 — 教訓 5.2).
//
// 教訓 5.18: "0 placed vertices" is `[]` and "mode not yet decided" is an explicit
// `null`, never conflated with a falsy short-circuit; callers test `.length` and
// `=== null`.

import type { WorldCoordinate } from '../coordinate';
import { placedShortWay } from '../geo/long-edge';
import { samePointAcrossSeam } from '../geo/seam';
import type { FeatureId, VertexId } from '../ids';
import type { PoleSide } from '../ring';
import {
  beforeNextPoint,
  canCircleDraft,
  oppositeSide,
  placedBesideFirst,
  pressedFirst,
  pressesWithin,
  readCirclingDraft,
  withFirstCorner,
  withoutClosingPoint,
  vertexReuseOf,
  type FirstPress,
  type VertexReuse,
} from '../world-ring/circling-draft';
import type { CirclingRing } from '../world-ring/world-ring';
import { RING_ADD_MODE, type RingAddMode } from './auto-mode';

/** The minimum placed-vertex count a ring needs before it can confirm (FR-22). */
export const MIN_RING_VERTICES = 3;

/**
 * The complete in-progress ring-add draft. All transient fields live here as ONE
 * value so the single reset契約 drops them together (教訓 5.2):
 *   - `targetFeatureId`: the face whose shape is being edited (the active面情報),
 *   - `mode`: null until the first click classifies it, then Hole / Enclave (FR-22),
 *   - `vertices`: placed vertices in click order (教訓 5.18 empty = []),
 *   - `shares`: `vertices` と同じ長さ・同じ順で、その点が吸着した既存の頂点（吸着していなければ null）,
 *   - `preview`: cursor-follow preview point（吸着した後の、クリックすると点を置く位置）, null until first hover,
 *   - `previewSnap`: カーソルの位置で配置すると吸着する既存の頂点（無ければ null）,
 *   - `gridSnap`: the grid-snap on/off draft (FR-78),
 *   - `circledByUser`: 点が 1〜2 個の輪を、利用者が一周の輪郭と決めたか（FR-07）,
 *   - `circlingSide`: 一周の輪郭の内側が広がる極の側。決まっていなければ null で、近い極の側になる,
 *   - `containerSide`: 描く輪を入れる輪の {@link ContainerSide},
 *   - `firstPresses`: 世界を一周した輪で、最初の点を押したこと（押した順）。押した所が角になるかは、{@link drawnRing} が
 *     いまの `vertices` から決める（B665）。`vertices` には、置いた点だけを入れる。
 *
 * Created ONLY by {@link startDraft}; discarded ONLY by {@link resetDraft}.
 */
export interface RingAddDraft {
  readonly targetFeatureId: FeatureId;
  readonly mode: RingAddMode | null;
  readonly vertices: readonly WorldCoordinate[];
  readonly shares: readonly (RingVertexShare | null)[];
  readonly preview: WorldCoordinate | null;
  readonly previewSnap: RingPreviewSnap | null;
  readonly gridSnap: boolean;
  readonly circledByUser: boolean;
  readonly circlingSide: PoleSide | null;
  readonly containerSide: ContainerSide;
  readonly firstPresses: readonly FirstPress<DrawnPoint>[];
}

/** 描いた輪の点 1 つと、それが吸着した既存の頂点（無ければ null）。 */
export interface DrawnPoint {
  readonly coordinate: WorldCoordinate;
  readonly share: RingVertexShare | null;
}

/** 世界の全部を囲む外周の中。どちらの極の側へ広がる輪も入る。 */
export const EITHER_SIDE = 'either';

/**
 * 描く輪を入れる輪の、内側の極の側。描く輪も一周するなら、同じ側になる。{@link EITHER_SIDE} なら利用者が選ぶ。
 * 一周の輪郭の中でなければ null。
 */
export type ContainerSide = PoleSide | typeof EITHER_SIDE | null;

/** 頂点が 1 つも無いときの、一周の輪郭に関わる値。 */
const NOT_CIRCLING = { circledByUser: false, circlingSide: null, containerSide: null } as const;

/**
 * 配置した点が吸着した既存の頂点（FR-31）。確定すると、足す輪はこの頂点を採番し直さずにそのまま引く
 * （共有頂点。FR-30。地物の追加の `PlacedVertex.sharedVertexId`・`sharedVertexCoordinate` と同じ中身）。
 *
 * `bodyCoordinate` は吸着先の頂点の保存されている座標。{@link RingAddDraft.vertices} の座標はクリックした位置と
 * 同じ周へ寄せてあるので、地図を 1 周送って描くと 360 度ちょうど食い違う。確定する体にはこちらを使う
 * （同じ頂点を引く 2 つの輪の体を食い違わせない）。
 */
export interface RingVertexShare {
  readonly vertexId: VertexId;
  readonly bodyCoordinate: WorldCoordinate;
}

/**
 * 吸着の予告 1 件。`coordinate` は吸着先の頂点の位置（カーソルと同じ周）、`featureId` はその頂点の持ち主、
 * `vertexId` はその頂点。
 */
export interface RingPreviewSnap {
  readonly coordinate: WorldCoordinate;
  readonly featureId: FeatureId;
  readonly vertexId: VertexId;
}

/**
 * Start a fresh ring-add draft for `targetFeatureId` (the selected face). The
 * mode is UNDECIDED (`null`) until the first click — the auto-classification (FR-22)
 * happens at {@link placeFirstVertex}, not here. `gridSnap` carries the current
 * toggle into the new draft so a user's grid choice persists across tool starts.
 * Returning a brand-new value IS the start-path discard of any prior draft (教訓
 * 5.2 (a)): the caller replaces its single draft slot.
 */
export function startDraft(targetFeatureId: FeatureId, gridSnap = false): RingAddDraft {
  return {
    targetFeatureId,
    mode: null,
    vertices: [],
    shares: [],
    preview: null,
    previewSnap: null,
    gridSnap,
    firstPresses: [],
    ...NOT_CIRCLING,
  };
}

/**
 * The single reset契約 (spec §一時 UI 状態の全経路破棄, 教訓 5.2). Returns `null` —
 * the absence of a draft — so EVERY discard path (キャンセル・確定後・ツール切替・
 * モード切替・選択解除) funnels through this one helper and the caller's draft slot
 * becomes `null`. There is no partial reset: vertices, mode, preview and grid
 * draft are dropped together.
 */
export function resetDraft(): null {
  return null;
}

/** 1 点目で決まること: 穴か飛び地かと、描く輪を入れる輪の、一周の内側の極の側（`commands.ts` の `ringPlacementAt`）。 */
export interface RingPlacement {
  readonly mode: RingAddMode;
  readonly containerSide: ContainerSide;
}

/**
 * Place the FIRST vertex, classifying the mode from `placement` (computed by the caller
 * via `ringPlacementAt` against the target face's shape at the current
 * time). Valid only when the draft has no vertices yet; placing the first vertex
 * is the moment the hole/enclave decision is frozen (FR-22). Returns a new draft
 * carrying that mode and the single vertex. `share` は、その点が吸着した既存の頂点（無ければ null）。
 */
export function placeFirstVertex(
  draft: RingAddDraft,
  coordinate: WorldCoordinate,
  { mode, containerSide }: RingPlacement,
  share: RingVertexShare | null = null,
): RingAddDraft {
  return { ...draft, mode, containerSide, vertices: [coordinate], shares: [share] };
}

/**
 * Place a subsequent vertex (the 2nd click onward). Appends in click order, on the turn
 * that joins the previous vertex the short way ({@link placedShortWay}). The
 * mode must already be decided (the first vertex set it); if it is somehow still
 * null this is treated as the first placement defaulting to enclave so no click is
 * dropped (教訓 5.7 完了/開始トリガーを欠かさない) — but the normal path is that
 * the caller routes the very first click through {@link placeFirstVertex}.
 * `share` は、その点が吸着した既存の頂点（無ければ null）。
 */
export function placeVertex(
  draft: RingAddDraft,
  coordinate: WorldCoordinate,
  share: RingVertexShare | null = null,
): RingAddDraft {
  if (draft.vertices.length === 0) {
    return placeFirstVertex(
      draft,
      coordinate,
      { mode: draft.mode ?? RING_ADD_MODE.Enclave, containerSide: draft.containerSide },
      share,
    );
  }
  return {
    ...draft,
    vertices: [...draft.vertices, placedShortWay(draft.vertices.at(-1), coordinate)],
    shares: [...draft.shares, share],
  };
}

/** 置いた点の並び。最初の点を押した所が角になるなら、その角も入る（{@link withFirstCorner}）。 */
export const placedRing = ({ vertices, shares, firstPresses }: RingAddDraft): readonly DrawnPoint[] =>
  withFirstCorner(vertices.map((coordinate, i) => ({ coordinate, share: shares[i] ?? null })), firstPresses);

/** 描いた輪の点の並び。置いた点の並びから、輪を閉じただけの最後の点を除く（{@link withoutClosingPoint}）。 */
export const drawnRing = (draft: RingAddDraft): readonly DrawnPoint[] => withoutClosingPoint(placedRing(draft));

/**
 * `cursor` に次の点を置いた後の形から、その点を除いた下書き。角も置いた点に数える。仮の線を、置いた後と同じ形に描くために使う。
 */
export function drawnToward(draft: RingAddDraft, cursor: WorldCoordinate | null): RingAddDraft {
  const points = cursor === null ? drawnRing(draft) : beforeNextPoint(placedRing(placeVertex(draft, cursor)));
  return { ...draft, vertices: points.map((p) => p.coordinate), shares: points.map((p) => p.share), firstPresses: [] };
}

/**
 * 最初の点を押す。`near` は、最初の点の場所にある既存の頂点。最初の点がまだ共有していなければ、角がその頂点を使う
 * （1 つの輪は、同じ頂点を 2 回引かない。FR-32）。
 */
export function pressFirst(draft: RingAddDraft, near: RingVertexShare | null): RingAddDraft {
  const coordinate = draft.vertices[0]!;
  const free = near !== null && samePointAcrossSeam(near.bodyCoordinate, coordinate) &&
    draft.shares.every((s) => s?.vertexId !== near.vertexId);
  const corner = { coordinate, share: free ? { vertexId: near.vertexId, bodyCoordinate: near.bodyCoordinate } : null };
  return { ...draft, firstPresses: pressedFirst(draft.firstPresses, draft.vertices.length, corner) };
}

/** 次の点を、吸着を切って最初の点のすぐ横に置く（{@link placedBesideFirst}）。 */
export const besideFirst = (draft: RingAddDraft): RingAddDraft =>
  ({ ...draft, firstPresses: placedBesideFirst(draft.firstPresses, draft.vertices.length) });

/**
 * Update the cursor-follow preview point (the closing line is rendered from the
 * last placed vertex to this preview, and from the preview back to the first
 * vertex once ≥2 are placed). High-frequency; kept in the session store so the
 * Canvas subscribes and the React render path is not taken (技術方針 2.3 / 2.5).
 * `previewSnap` は、その位置で配置すると吸着する既存の頂点（無ければ null）。
 */
export function updatePreview(
  draft: RingAddDraft,
  coordinate: WorldCoordinate,
  previewSnap: RingPreviewSnap | null = null,
): RingAddDraft {
  return { ...draft, preview: coordinate, previewSnap };
}

/** カーソルを追う点と吸着の予告をまとめて捨てる（配置した頂点は残す）。 */
export function clearPreview(draft: RingAddDraft): RingAddDraft {
  if (draft.preview === null && draft.previewSnap === null) return draft;
  return { ...draft, preview: null, previewSnap: null };
}

/** Toggle the grid-snap draft on/off (FR-78). */
export function setGridSnap(draft: RingAddDraft, gridSnap: boolean): RingAddDraft {
  return { ...draft, gridSnap };
}

/**
 * 既存の頂点 `vertexId` に吸着する点を `coordinate` に置くとき、描いている輪がその頂点をもう使っているか（{@link vertexReuseOf}）。
 */
export function vertexReuse(draft: RingAddDraft, vertexId: VertexId, coordinate: WorldCoordinate): VertexReuse | null {
  const points = placedRing(placeVertex(draft, coordinate));
  return vertexReuseOf(points.map((p) => p.coordinate), (i) => points[i]!.share?.vertexId === vertexId);
}

// --- Vertex undo (Ctrl+Z; FR-78) --------------------------------------------

/**
 * The result of an undo. Discriminated so the caller branches on a value (教訓
 * 5.19): with ≥1 vertex, the last one is removed; removing the last vertex leaves
 * the draft at 0 vertices and resets the mode to undecided (the next first click
 * re-classifies). An undo with 0 vertices does NOT silently no-op — it backs out
 * of the add entirely (`Cancelled`), so the caller runs {@link resetDraft}.
 */
export const UNDO_RESULT = {
  Removed: 'removed',
  Cancelled: 'cancelled',
} as const;

export type UndoResult =
  | { readonly kind: typeof UNDO_RESULT.Removed; readonly draft: RingAddDraft }
  | { readonly kind: typeof UNDO_RESULT.Cancelled };

/**
 * Undo the last placement (FR-78 頂点 1 つずつの取消). Decided by length, never
 * a falsy check (教訓 5.18). When the removed vertex was the only one, the mode
 * reverts to `null` so the next first click re-classifies hole vs enclave — the
 * mode must never linger past a fully-cleared vertex list (教訓 5.2 趣旨).
 */
export function undoVertex(draft: RingAddDraft): UndoResult {
  if (draft.vertices.length === 0) {
    return { kind: UNDO_RESULT.Cancelled };
  }
  const vertices = draft.vertices.slice(0, -1);
  const shares = draft.shares.slice(0, -1);
  const kept = { ...draft, vertices, shares, firstPresses: pressesWithin(draft.firstPresses, vertices.length) };
  const next: RingAddDraft = vertices.length === 0 ? { ...kept, mode: null, ...NOT_CIRCLING } : kept;
  return { kind: UNDO_RESULT.Removed, draft: next };
}

/**
 * Whether the draft has enough vertices to confirm a ring (FR-22 最低 3 点). Also
 * gates the render layer's closing line (only meaningful once a ring is closable).
 * 利用者が一周と決めた輪は 1 点から確定できる（FR-07）。
 * Decided by length (教訓 5.18).
 */
export function canConfirm(draft: RingAddDraft): boolean {
  return draft.vertices.length >= (draft.circledByUser ? 1 : MIN_RING_VERTICES);
}

// --- 世界を一周する輪郭（FR-07） -----------------------------------------------

/** 世界を一周する穴・飛び地の輪郭。`vertices` と `shares` は同じ順で、記録する点の並び。 */
export interface RingCircling {
  readonly vertices: readonly WorldCoordinate[];
  readonly shares: readonly (RingVertexShare | null)[];
  readonly ring: CirclingRing;
}

/** 作図中の輪が世界を一周するなら、その輪郭。一周しなければ null。 */
export function readRingCircling(draft: RingAddDraft): RingCircling | null {
  const reading = readCirclingDraft(
    {
      vertices: drawnRing(draft),
      circledByUser: draft.circledByUser,
      circlingSide: draft.containerSide === EITHER_SIDE ? draft.circlingSide : (draft.containerSide ?? draft.circlingSide),
    },
    (coordinate) => ({ coordinate, share: null }),
  );
  return reading === null
    ? null
    : {
        vertices: reading.vertices.map((v) => v.coordinate),
        shares: reading.vertices.map((v) => v.share),
        ring: reading.ring,
      };
}

/** 利用者が一周と決めた輪にする。決められるのは頂点が 1〜2 個の間だけで、ほかはそのまま返す。 */
export const circleRing = (draft: RingAddDraft): RingAddDraft =>
  canCircleDraft(draft) ? { ...draft, circledByUser: true } : draft;

/**
 * 一周の輪郭の内側にする極の側を入れ替えられるか。一周の輪郭の中に描く輪は、反対の側では入れる輪の外へ広がるので、
 * 側が 1 つに決まる。入れ替えられるのは、どの一周の輪郭の中にも無い飛び地と、世界の全部の中の穴だけである。
 */
export const canFlipRingSide = (draft: RingAddDraft): boolean =>
  (draft.containerSide === EITHER_SIDE || (draft.mode === RING_ADD_MODE.Enclave && draft.containerSide === null)) &&
  readRingCircling(draft) !== null;

/** 内側を反対の極の側にする。入れ替えられない輪はそのまま返す。 */
export function flipRingSide(draft: RingAddDraft): RingAddDraft {
  const side = canFlipRingSide(draft) ? readRingCircling(draft)?.ring.poleSide : undefined;
  return side === undefined ? draft : { ...draft, circlingSide: oppositeSide(side) };
}
