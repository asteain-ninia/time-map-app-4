// 描いている途中の穴・飛び地の状態と、その移り変わり。関数はどれも新しい値を返す。始めるのは
// {@link startDraft}、捨てるのは {@link resetDraft} だけにする。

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

/** 輪を確定できる最少の点の数。 */
export const MIN_RING_VERTICES = 3;

/**
 * 描いている途中の輪。
 *
 * - `targetFeatureId`: 輪を足す面
 * - `mode`: 穴か飛び地か。1 点目を置くまで null
 * - `vertices`: 置いた点。置いた順
 * - `shares`: `vertices` と同じ順で、その点が吸着した既存の頂点（吸着していなければ null）
 * - `preview`: 押すと点が置かれる位置（吸着した後）。カーソルが載るまで null
 * - `previewSnap`: カーソルの位置で置くと吸着する既存の頂点（無ければ null）
 * - `gridSnap`: 格子への吸着
 * - `circledByUser`: 点が 1〜2 個の輪を、利用者が一周の輪郭と決めたか
 * - `circlingSide`: 一周の輪郭の内側が広がる極の側。null なら近い極の側になる
 * - `containerSide`: 描く輪を入れる輪の {@link ContainerSide}
 * - `firstPresses`: 世界を一周した輪で、最初の点を押したこと（押した順）。
 *   押した所が角になるかは、{@link drawnRing} がいまの `vertices` から決める。`vertices` には
 *   置いた点だけを入れる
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
 * 描く輪を収める輪の、内側の極の側。描く輪も一周するなら、同じ側になる。{@link EITHER_SIDE} なら
 * 利用者が選ぶ。一周の輪郭の中でなければ null。
 */
export type ContainerSide = PoleSide | typeof EITHER_SIDE | null;

/** 頂点が 1 つも無いときの、一周の輪郭に関わる値。 */
const NOT_CIRCLING = { circledByUser: false, circlingSide: null, containerSide: null } as const;

/**
 * 置いた点が吸着した既存の頂点。確定すると、足す輪はこの頂点をそのまま使う。
 *
 * `bodyCoordinate` は、吸着先の頂点の保存されている座標。{@link RingAddDraft.vertices} の座標は
 * 押した位置と同じ周へ寄せてあり、地図を 1 周送って描くと 360 度食い違うので、確定にはこちらを
 * 使う。
 */
export interface RingVertexShare {
  readonly vertexId: VertexId;
  readonly bodyCoordinate: WorldCoordinate;
}

/**
 * 吸着の予告。`coordinate` は吸着先の頂点の位置（カーソルと同じ周）、`featureId` はその頂点の
 * 持ち主。
 */
export interface RingPreviewSnap {
  readonly coordinate: WorldCoordinate;
  readonly featureId: FeatureId;
  readonly vertexId: VertexId;
}

/**
 * 輪を描き始める。穴か飛び地かは、1 点目を置いたときに決まる。`gridSnap` には、いまの格子への
 * 吸着の設定を引き継ぐ。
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
 * 描いている途中の輪を捨てる。取りやめ・確定・ツールやモードの切り替え・選択の解除は、
 * すべてここを通る。
 */
export function resetDraft(): null {
  return null;
}

/**
 * 1 点目で決まること: 穴か飛び地かと、描く輪を入れる輪の、一周の内側の極の側（`commands.ts` の
 * `ringPlacementAt`）。
 */
export interface RingPlacement {
  readonly mode: RingAddMode;
  readonly containerSide: ContainerSide;
}

/**
 * 1 点目を置き、`placement` で穴か飛び地かを決める。点がまだ無いときだけ使う。`share` は、
 * その点が吸着した既存の頂点（無ければ null）。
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
 * 2 点目からの点を、前の点と短いほうでつながる周に置く（{@link placedShortWay}）。`share` は、
 * その点が吸着した既存の頂点（無ければ null）。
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

/**
 * 描いた輪の点の並び。置いた点の並びから、輪を閉じただけの点を除く
 * （{@link withoutClosingPoint}）。
 */
export const drawnRing = (draft: RingAddDraft): readonly DrawnPoint[] => withoutClosingPoint(placedRing(draft));

/**
 * `cursor` に次の点を置いた後の形から、その点を除いた下書き。角も置いた点に数える。仮の線を、
 * 置いた後と同じ形に描くために使う。
 */
export function drawnToward(draft: RingAddDraft, cursor: WorldCoordinate | null): RingAddDraft {
  const points = cursor === null ? drawnRing(draft) : beforeNextPoint(placedRing(placeVertex(draft, cursor)));
  return { ...draft, vertices: points.map((p) => p.coordinate), shares: points.map((p) => p.share), firstPresses: [] };
}

/**
 * 最初の点を押す。`near` は、最初の点の場所にある既存の頂点。最初の点がまだ共有していなければ、
 * 角がその頂点を使う（1 つの輪は、同じ頂点を 2 回使わない。FR-32）。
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
 * カーソルの位置を更新する。`previewSnap` は、その位置で置くと吸着する既存の頂点（無ければ
 * null）。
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

export function setGridSnap(draft: RingAddDraft, gridSnap: boolean): RingAddDraft {
  return { ...draft, gridSnap };
}

/**
 * 既存の頂点 `vertexId` に吸着する点を `coordinate` に置くとき、描いている輪がその頂点をもう
 * 使っているか（{@link vertexReuseOf}）。
 */
export function vertexReuse(draft: RingAddDraft, vertexId: VertexId, coordinate: WorldCoordinate): VertexReuse | null {
  const points = placedRing(placeVertex(draft, coordinate));
  return vertexReuseOf(points.map((p) => p.coordinate), (i) => points[i]!.share?.vertexId === vertexId);
}

/**
 * 点を 1 つ戻した結果。点が 1 つも無いときに戻すと、描くこと自体をやめる（`Cancelled`）。
 * 呼び出し側は {@link resetDraft} を通す。
 */
export const UNDO_RESULT = {
  Removed: 'removed',
  Cancelled: 'cancelled',
} as const;

export type UndoResult =
  | { readonly kind: typeof UNDO_RESULT.Removed; readonly draft: RingAddDraft }
  | { readonly kind: typeof UNDO_RESULT.Cancelled };

/** 最後の点を取り消す。点が無くなれば、穴か飛び地かも決まっていない状態に戻す。 */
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
 * 輪を確定できるか。3 点以上か、利用者が一周と決めた輪なら 1 点から。閉じる線を描くかどうかにも
 * 使う。
 */
export function canConfirm(draft: RingAddDraft): boolean {
  return draft.vertices.length >= (draft.circledByUser ? 1 : MIN_RING_VERTICES);
}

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
 * 一周の輪郭の内側にする極の側を入れ替えられるか。一周の輪郭の中に描く輪は、反対の側では外側の
 * 輪の外へ広がるので、側が 1 つに決まる。入れ替えられるのは、どの一周の輪郭の中にも無い
 * 飛び地と、世界全体の中の穴だけである。
 */
export const canFlipRingSide = (draft: RingAddDraft): boolean =>
  (draft.containerSide === EITHER_SIDE || (draft.mode === RING_ADD_MODE.Enclave && draft.containerSide === null)) &&
  readRingCircling(draft) !== null;

/** 内側を反対の極の側にする。入れ替えられない輪はそのまま返す。 */
export function flipRingSide(draft: RingAddDraft): RingAddDraft {
  const side = canFlipRingSide(draft) ? readRingCircling(draft)?.ring.poleSide : undefined;
  return side === undefined ? draft : { ...draft, circlingSide: oppositeSide(side) };
}
