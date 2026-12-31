// 置いた頂点から、確定できる形を作る。点の数・自己交差・面積・辺の長さは、ここだけで確かめる。
// {@link ShapeDraft} は、確かめた後でなければ作れない。

import type { WorldCoordinate } from '../coordinate';
import { longEdgeStartIndexes } from '../geo/long-edge';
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

/**
 * 確かめた後の形。面の輪は、閉じる辺を含まない（最初の点を最後に繰り返さない）。世界を一周する
 * 輪郭は `circlingSide`（土地の側）を持ち、点は 1 つでもよい。
 */
export type ShapeDraft =
  | {
      readonly kind: typeof ADD_TOOL_KIND.Point;
      readonly vertices: readonly PlacedVertex[];
    }
  | {
      readonly kind: typeof ADD_TOOL_KIND.Line;
      readonly vertices: readonly PlacedVertex[];
    }
  | {
      readonly kind: typeof ADD_TOOL_KIND.Face;
      readonly vertices: readonly PlacedVertex[]; // length ≥3（一周の輪郭は ≥1）
      readonly circlingSide?: PoleSide;
      /**
       * 面を一周の輪郭に書き直したときの、外周の中の穴。`vertices` は、
       * 外周の点の後ろに穴の点を並べたもの。書き直していなければ設定しない。書き直して穴が
       * 無ければ空の配列。
       */
      readonly joinedHoles?: readonly DraftHole[];
      /** 両極を結ぶ広い側の輪をつないだ。確定後の知らせで区別する。 */
      readonly poleSpanJoined?: true;
      /**
       * 外周の点が 0 個になる面の、置いた点。外周に点が残らないので、描いた所の上位領域を探すために持つ。
       * ほかの面では設定しない。
       */
      readonly emptyOuterFrom?: readonly PlacedVertex[];
    };

/** 描いた面の穴 1 つ。`vertexCount` は点の数。 */
export interface DraftHole {
  readonly vertexCount: number;
  readonly circlingSide?: PoleSide;
}

/** 形の座標の並び。 */
export function draftCoordinates(draft: ShapeDraft): readonly WorldCoordinate[] {
  return draft.vertices.map((v) => v.coordinate);
}

/**
 * 各点がどの面の内側か、線の上かを調べるための座標。吸着した点は、吸着先に保存されている座標を
 * 使う。
 *
 * 描いている座標は、クリックした位置と同じ周の経度に直してあり、地図を 1 周送って描くと
 * 「保存された経度 + 360」になる。足して引いた値は末尾の桁が元と違うことがあり、頂点が自分の面の
 * 線の上に載らなくなる。形を作るのと保存には、{@link draftCoordinates} を使う。
 */
export function draftLookupCoordinates(draft: ShapeDraft): readonly WorldCoordinate[] {
  const lookup = (vertices: readonly PlacedVertex[]) => vertices.map((v) => v.sharedVertexCoordinate ?? v.coordinate);
  if (draft.kind === ADD_TOOL_KIND.Face && draft.emptyOuterFrom !== undefined) return lookup(draft.emptyOuterFrom);
  const points = lookup(draft.vertices);
  // 極まで描いて一周の輪郭に書き直した面は、置いた極の点が輪郭に無い。ここでは足す。
  return draft.kind === ADD_TOOL_KIND.Face && draft.circlingSide !== undefined &&
    draft.joinedHoles?.every((hole) => hole.circlingSide === undefined) === true
    ? [...points, { lon: 0, lat: draft.circlingSide === POLE_SIDE.North ? POLE_LAT : -POLE_LAT }]
    : points;
}

/** 形を確定できない理由。文は画面側で決める。 */
export const SHAPE_REJECT = {
  /** 一周の輪郭を断る理由。自己交差は普通の輪郭と同じ理由で言う。 */
  ...CIRCLING_PROBLEM,
  /** 極に触れる輪郭を読めない理由。 */
  ...POLE_CORNER_PROBLEM,
  /** 点が足りない。 */
  TooFewVertices: 'too-few-vertices',
  /**
   * 面積が無い。一直線に並んだ点は、自己交差と区別する。混ぜると、「交差しない
   * 形にしてください」という的外れな案内になる。
   */
  NoArea: 'no-area',
  /**
   * 1 本の辺で、経度 180 度以上をまたいでいる。保存形式では隣り合う頂点を短いほうでつなぐため、
   * このまま保存すると開いたときに別の形になる。途中に点を足せば保存できる。
   */
  LongEdge: 'long-edge',
  RepeatedSharedLineVertex: 'repeated-shared-line-vertex',
} as const;

export type ShapeRejectKind = (typeof SHAPE_REJECT)[keyof typeof SHAPE_REJECT];

export interface ShapeRejection {
  readonly kind: ShapeRejectKind;
  /** 要る点の数。 */
  readonly required?: number;
  /** 置いた点の数。 */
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

/** そのツールで描く形が閉じるか。閉じるのは面だけ。 */
export function isClosedTool(kind: AddToolKind): boolean {
  return kind === ADD_TOOL_KIND.Face;
}

/**
 * 置いた頂点から、確定できる形を作る。世界を一周する輪郭は、平面上の輪として測ると自己交差や
 * 面積なしと判定されるため、先に `circling-draft.ts` で確かめる。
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

  // 隣り合う点が同じ位置なら、長さ 0 の辺になる。保存される座標で比べる。始点へ戻って閉じる線は、
  // 隣り合わないので許す。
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
    // 自己交差の判定は一直線の並びも「交差」と判定するので、先に面積が無いかを見る。格子の
    // 上にあるかの判定では吸着した点に保存されている座標を使い、輪の計測は連続した経度で行う。
    const saved = vertices.map((v) => v.sharedVertexCoordinate ?? v.coordinate);
    if (ringHasNoArea(saved, ring)) {
      return {
        status: CONFIRM_STATUS.Rejected,
        rejection: { kind: SHAPE_REJECT.NoArea },
      };
    }
    // 幅が 360 度を超えて、1 周ずらした自分と重なる形も、自分と交わるとみなす。
    if (ringSelfIntersects(ring, saved) || ringOverlapsOwnWorldTurn(ring)) {
      return {
        status: CONFIRM_STATUS.Rejected,
        rejection: { kind: SHAPE_REJECT.SelfIntersecting },
      };
    }
  }

  // 面では、閉じる辺も調べる。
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

  // 両極まで届く面でも、広い側が一周分の幅を使うと、描き始めた経線の両側が土地になる。
  // その場合だけ、狭い側を選んだ形と混ぜずに、いま確かめた形をつなぎ直す。
  const joined = session.tool === ADD_TOOL_KIND.Face && (span === null || !span.narrow)
    ? joinedOutline(ring, vertices, (v) => v.sharedVertexId != null, (p) => placedVertex(p), span !== null)
    : null;
  return {
    status: CONFIRM_STATUS.Ok,
    draft: joined === null ? buildDraft(session.tool, vertices) : draftOfJoined(joined, vertices, span !== null),
  };
}

const draftOfJoined = ({ outer, holes }: JoinedOutline<PlacedVertex>, placed: readonly PlacedVertex[], poleSpanJoined: boolean): ShapeDraft => ({
  kind: ADD_TOOL_KIND.Face,
  vertices: [outer, ...holes].flatMap((ring) => ring.vertices),
  circlingSide: outer.circlingSide,
  joinedHoles: holes.map(({ vertices, circlingSide }) => ({
    vertexCount: vertices.length,
    ...(circlingSide === undefined ? {} : { circlingSide }),
  })),
  ...(outer.vertices.length === 0 ? { emptyOuterFrom: placed } : {}),
  ...(poleSpanJoined ? { poleSpanJoined: true } : {}),
});

function buildDraft(
  kind: AddToolKind,
  vertices: readonly PlacedVertex[],
): ShapeDraft {
  switch (kind) {
    case ADD_TOOL_KIND.Point:
      // 点は 1 つだけにする。
      return { kind: ADD_TOOL_KIND.Point, vertices: vertices.slice(0, 1) };
    case ADD_TOOL_KIND.Line:
      return { kind: ADD_TOOL_KIND.Line, vertices };
    case ADD_TOOL_KIND.Face:
      return { kind: ADD_TOOL_KIND.Face, vertices };
  }
}
