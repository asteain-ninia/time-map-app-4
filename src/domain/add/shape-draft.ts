// U23 — shape-draft validation & construction (FR-76, 教訓 5.18 / 5.19 / 5.25).
//
// Pure domain logic that turns the placed vertices of an {@link AddSession} into
// a validated, immutable {@link ShapeDraft} — or a structured rejection. This is
// the SINGLE place the "line ≥2 / face ≥3 / no self-intersection" rule is
// applied (spec §実装方針「層分離」: 形状の妥当性検証を domain 純粋関数に置く),
// so the UI, the property-form gate and the proposal assembly all agree.
//
// A `ShapeDraft` is constructed ONLY by passing validation (it cannot represent
// an under-vertex or self-intersecting shape), so downstream code that holds a
// `ShapeDraft` need not re-check the minimums (不正状態を表現不能, 技術方針 2.1).

import type { WorldCoordinate } from '../coordinate';
import { longEdgeStartIndexes, MAX_EDGE_LON_SPAN_DEG } from '../geo/long-edge';
import { samePointAcrossSeam } from '../geo/seam';
import { ringHasNoArea, ringSelfIntersects } from '../geometry/predicates';
import { ringOverlapsOwnWorldTurn } from '../geometry/ring-flaws';
import { POLE_SIDE, type PoleSide } from '../ring';
import { CIRCLING_PROBLEM, circlingProblem } from '../world-ring/circling-draft';
import { joinedOutline, type JoinedOutline } from '../world-ring/joined-ends';
import { continuousCorners, POLE_CORNER_PROBLEM, POLE_LAT, poleCornerProblem } from '../world-ring/pole-corner';
import { SAME_WIDTH } from '../world-ring/pole-span';

import { drawnVertices, readCircling, readPoleSpan } from './circling-draft';
import {
  ADD_TOOL_KIND,
  minVerticesFor,
  placedVertex,
  type AddSession,
  type AddToolKind,
  type PlacedVertex,
} from './session';

// --- The validated draft (型経由; 教訓 5.19) --------------------------------

/**
 * A validated shape draft (spec §ShapeDraft 相当). The discriminant is the
 * add-tool `kind`; each variant carries exactly the coordinates its shape needs:
 *   - point: a single coordinate,
 *   - line: an ordered path of ≥2 coordinates,
 *   - face: a ring of ≥3 coordinates (the closing edge back to index 0 is
 *     implicit — the ring is NOT stored with a duplicate closing point).
 *     世界を一周する輪郭なら `circlingSide`（土地の側）を持ち、点は 1 個でもよい。
 *
 * Shared-candidate ids (from snapping onto existing vertices) ride alongside per
 * coordinate so confirmation can build shared-vertex links (FR-30〜33).
 */
export type ShapeDraft =
  | {
      readonly kind: typeof ADD_TOOL_KIND.Point;
      readonly vertices: readonly PlacedVertex[]; // length 1
    }
  | {
      readonly kind: typeof ADD_TOOL_KIND.Line;
      readonly vertices: readonly PlacedVertex[]; // length ≥2
    }
  | {
      readonly kind: typeof ADD_TOOL_KIND.Face;
      readonly vertices: readonly PlacedVertex[]; // length ≥3（一周の輪郭は ≥1）
      readonly circlingSide?: PoleSide;
      /**
       * 左右の端がつながる面を、一周の輪郭に書き直したときの、外周の中の穴（B665）。`vertices` は、外周の点の後ろに、
       * 穴の点を順に並べたもの。書き直していない場合は設定しない（書き直して穴が無い場合は空配列）。
       */
      readonly joinedHoles?: readonly DraftHole[];
    };

/** 描いた面の穴 1 つ。`vertexCount` は点の数。 */
export interface DraftHole {
  readonly vertexCount: number;
  readonly circlingSide?: PoleSide;
}

/** The plain coordinate path of a draft (no closing duplicate for faces). */
export function draftCoordinates(draft: ShapeDraft): readonly WorldCoordinate[] {
  return draft.vertices.map((v) => v.coordinate);
}

/**
 * 下書きの各点が **どの面の内側か・線の上か** を引くときに渡す座標。吸着した点は吸着先の
 * **保存されている座標**（`sharedVertexCoordinate`）、それ以外は置いた座標。
 *
 * 下書きの座標（{@link draftCoordinates}）は押した位置と同じ周回へ寄せてあるので、地図を 1 周
 * 送って描くと、吸着した点は「保存された経度 + 360」になる。面の判定はそれを正準の周回へ
 * 畳み戻して（- 360）から厳密な `pointInPolygon` に掛けるので、足して引いた値が保存された経度と
 * 末尾の桁で食い違い、頂点が自分の面の線の上に載らなくなる（教訓 5.45）。形を作る・保存する
 * 用途には使わない（そちらは周回を合わせた {@link draftCoordinates}）。
 */
export function draftLookupCoordinates(draft: ShapeDraft): readonly WorldCoordinate[] {
  const points = draft.vertices.map((v) => v.sharedVertexCoordinate ?? v.coordinate);
  // 極まで描いて一周の輪郭に書き直した面は、置いた極の点が輪郭に無い。ここでは足す（B665）。
  return draft.kind === ADD_TOOL_KIND.Face && draft.circlingSide !== undefined &&
    draft.joinedHoles?.every((hole) => hole.circlingSide === undefined) === true
    ? [...points, { lon: 0, lat: draft.circlingSide === POLE_SIDE.North ? POLE_LAT : -POLE_LAT }]
    : points;
}

// --- Rejection (machine code + Japanese message handled at UI; 教訓 5.26) ----

/**
 * Why a confirm was rejected (spec §エラー処理 FR-115 / FR-117). A machine code
 * the UI maps to a Japanese message; never a raw thrown error for an expected
 * user mistake (under-vertex / self-intersection).
 */
export const SHAPE_REJECT = {
  /** 一周の輪郭を断る理由。自己交差は普通の輪郭と同じ理由で言う（FR-25）。 */
  ...CIRCLING_PROBLEM,
  /** 極に触れる輪郭を読めない理由。 */
  ...POLE_CORNER_PROBLEM,
  /** Fewer vertices than the tool's minimum (line <2 / face <3). */
  TooFewVertices: 'too-few-vertices',
  /**
   * 面積が無い（増分 3 の手直し D7。バグ狩り #11）。3 点が一直線に並んだ形は
   * **自己交差ではない**。取り違えると「交差しない形にしてください」と案内されて、
   * 何を直せばよいのか分からない。
   */
  NoArea: 'no-area',
  /**
   * 1 辺で経度 180 度以上を渡っている（N-51 / 技術方針 §6.8）。
   *
   * 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
   * **1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる**。これは不具合では
   * なく保存形式の恒久的な表現限界なので、**書く側で止める以外に手が無い**。途中に点を
   * 打てば（1 辺あたり 180 度未満になれば）同じ形が表現できる。
   */
  LongEdge: 'long-edge',
  RepeatedSharedLineVertex: 'repeated-shared-line-vertex',
} as const;

export type ShapeRejectKind = (typeof SHAPE_REJECT)[keyof typeof SHAPE_REJECT];

export interface ShapeRejection {
  readonly kind: ShapeRejectKind;
  /** The minimum the tool needed (for TooFewVertices) — for the message. */
  readonly required?: number;
  /** The actual count placed (for TooFewVertices). */
  readonly actual?: number;
  /** 長すぎる辺の本数（LongEdge のときだけ。文言に出す）。 */
  readonly longEdgeCount?: number;
}

export const CONFIRM_STATUS = {
  Ok: 'ok',
  Rejected: 'rejected',
} as const;

export type ConfirmResult =
  | { readonly status: typeof CONFIRM_STATUS.Ok; readonly draft: ShapeDraft }
  | { readonly status: typeof CONFIRM_STATUS.Rejected; readonly rejection: ShapeRejection };

// --- 1 辺で経度 180 度以上を渡る辺（N-51 / 技術方針 §6.8）--------------------

// 述語そのものは `domain/geo/long-edge.ts` へ移した（増分 3 の手直し A5）。追加だけでなく
// **編集・ナイフ・結合・穴あけ・リング編集の確定**も同じ 1 本を呼ぶ必要が出たためである
// （反証 #4 / GPT #7: 追加では断られる形が、編集では作れてしまっていた）。ここからの
// 再輸出は、既にこの名前で読んでいる呼び出し側（`render/add-batch` ほか）を折らないためで、
// **定義は 1 か所しか無い**（教訓 5.29）。
export { longEdgeStartIndexes, MAX_EDGE_LON_SPAN_DEG };

/** その道具の形が閉じるか（面だけが閉じる）。 */
export function isClosedTool(kind: AddToolKind): boolean {
  return kind === ADD_TOOL_KIND.Face;
}

// --- Validation -------------------------------------------------------------

/**
 * Validate & construct a {@link ShapeDraft} from a session's placed vertices
 * (spec §形状確定). Rules (FR-76 / FR-25):
 *   - point: exactly the (single) placed vertex; a point can never be "too few"
 *     once a vertex exists (a 0-vertex point confirm is rejected as too few),
 *   - line: ≥2 vertices,
 *   - face: ≥3 vertices AND the ring must not self-intersect (delegated to U06's
 *     `ringSelfIntersects`, 教訓 5.30 — the algorithm is not re-implemented here).
 *     世界を一周する輪郭は、平らな輪として測ると面積が無い・自己交差と読まれるので、`circling-draft.ts` の
 *     決まりで先に確かめる（FR-07。B660）。
 *
 * Returns a discriminated {@link ConfirmResult}; never throws for an expected
 * user mistake. The minimum is read from {@link minVerticesFor} so the gate and
 * the message share one source (単一の真実源).
 */
export function confirmShape(session: AddSession): ConfirmResult {
  const circling = readCircling(session);
  if (circling !== null) {
    const kind = circlingProblem(circling.ring);
    return kind === null
      ? {
          status: CONFIRM_STATUS.Ok,
          draft: { kind: ADD_TOOL_KIND.Face, vertices: circling.vertices, circlingSide: circling.ring.poleSide },
        }
      : { status: CONFIRM_STATUS.Rejected, rejection: { kind } };
  }
  const required = minVerticesFor(session.tool);
  const placed = drawnVertices(session);
  const actual = placed.length;
  if (actual < required) {
    return {
      status: CONFIRM_STATUS.Rejected,
      rejection: { kind: SHAPE_REJECT.TooFewVertices, required, actual },
    };
  }

  // 線の隣り合う点が同じ点なら長さ 0 の辺になる（FR-32。B420）。同じ共有頂点へ吸着した場合だけでなく、
  // 吸着せずに直前の点と同じ点へもう一度置いた場合・別の頂点へ吸着して同じ点になった場合も拒否する。
  // 比較する座標は保存される座標（吸着した点は吸着先の座標）で、経度の継ぎ目と目盛りは関門と同じ基準を
  // 使う。始点へ戻って閉じる線は隣り合わないため許可する。
  if (session.tool === ADD_TOOL_KIND.Line && session.vertices.some((vertex, i) => {
    if (i === 0) return false;
    const previous = session.vertices[i - 1]!;
    return (
      (vertex.sharedVertexId != null && previous.sharedVertexId === vertex.sharedVertexId) ||
      samePointAcrossSeam(
        previous.sharedVertexCoordinate ?? previous.coordinate,
        vertex.sharedVertexCoordinate ?? vertex.coordinate,
      )
    );
  })) {
    return { status: CONFIRM_STATUS.Rejected, rejection: { kind: SHAPE_REJECT.RepeatedSharedLineVertex } };
  }

  // 両方の極に触れる面は、土地の側を選んだ並びで確かめて記録する。
  const span = readPoleSpan(session);
  if (span === SAME_WIDTH) return { status: CONFIRM_STATUS.Rejected, rejection: { kind: SHAPE_REJECT.Unclosed } };
  const vertices = span?.vertices ?? placed;
  const drawn = vertices.map((v) => v.coordinate);
  // 極に触れる角は、確定した形と同じにそろえてから確かめる。
  const ring = isClosedTool(session.tool) ? continuousCorners(drawn) : drawn;
  if (session.tool === ADD_TOOL_KIND.Face) {
    const problem = poleCornerProblem(drawn);
    if (problem !== null) {
      return {
        status: CONFIRM_STATUS.Rejected,
        rejection: problem === POLE_CORNER_PROBLEM.LongEdge ? { kind: problem, longEdgeCount: 1 } : { kind: problem },
      };
    }
    // **一直線を先に見分ける**（D7）。一直線に並んだ点は自己交差ではないので、
    // 順番を逆にすると「交差しない形にしてください」という的外れな案内になる
    // （自己交差の判定は一直線も「交差」と答えるため）。
    // 吸着した点は吸着先の保存座標で格子上かを決める。測る輪は連続経度のまま。
    const saved = vertices.map((v) => v.sharedVertexCoordinate ?? v.coordinate);
    if (ringHasNoArea(saved, ring)) {
      return {
        status: CONFIRM_STATUS.Rejected,
        rejection: { kind: SHAPE_REJECT.NoArea },
      };
    }
    // 幅が 360 度を超えて、世界を 1 周ずらした自分と土地が重なる形も、自分と交わる形である（B664）。
    if (ringSelfIntersects(ring, saved) || ringOverlapsOwnWorldTurn(ring)) {
      return {
        status: CONFIRM_STATUS.Rejected,
        rejection: { kind: SHAPE_REJECT.SelfIntersecting },
      };
    }
  }

  // N-51: 1 辺で経度 180 度以上を渡る形は保存形式が表現できない（技術方針 §6.8）ため、ここで
  // 止める。面は閉じる辺も数える。点は辺を持たないためそのまま通す。
  const longEdges = longEdgeStartIndexes(
    ring,
    isClosedTool(session.tool),
  );
  if (longEdges.length > 0) {
    return {
      status: CONFIRM_STATUS.Rejected,
      rejection: { kind: SHAPE_REJECT.LongEdge, longEdgeCount: longEdges.length },
    };
  }

  const joined = session.tool === ADD_TOOL_KIND.Face && span === null
    ? joinedOutline(ring, vertices, (v) => v.sharedVertexId != null, (p) => placedVertex(p))
    : null;
  return {
    status: CONFIRM_STATUS.Ok,
    draft: joined === null ? buildDraft(session.tool, vertices) : draftOfJoined(joined),
  };
}

const draftOfJoined = ({ outer, holes }: JoinedOutline<PlacedVertex>): ShapeDraft => ({
  kind: ADD_TOOL_KIND.Face,
  vertices: [outer, ...holes].flatMap((ring) => ring.vertices),
  circlingSide: outer.circlingSide,
  joinedHoles: holes.map(({ vertices, circlingSide }) => ({
    vertexCount: vertices.length,
    ...(circlingSide === undefined ? {} : { circlingSide }),
  })),
});

function buildDraft(
  kind: AddToolKind,
  vertices: readonly PlacedVertex[],
): ShapeDraft {
  switch (kind) {
    case ADD_TOOL_KIND.Point:
      // Keep only the single (last) vertex; placeVertex already enforces ≤1.
      return { kind: ADD_TOOL_KIND.Point, vertices: vertices.slice(0, 1) };
    case ADD_TOOL_KIND.Line:
      return { kind: ADD_TOOL_KIND.Line, vertices };
    case ADD_TOOL_KIND.Face:
      return { kind: ADD_TOOL_KIND.Face, vertices };
  }
}
