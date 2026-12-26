// U08 derived-shape resolution (FR-35, domain layer, pure).
//
// The SINGLE resolution function that turns a feature into the GeoMultiPolygon a
// downstream consumer (render / hit-test / selection / label / this unit's
// 形状=和 check) should treat as its area (教訓5.29: 派生形状は単一の解決判定で
// 全経路を動かす). Two kinds of area:
//   - a LEAF owns an explicit `shape` (rings of vertex ids); we resolve those
//     ids through the vertex store into coordinate rings, grouping each top-level
//     territory ring with its hole rings into one GeoPolygon piece.
//   - an AGGREGATE has NO stored shape (FR-35); its area is the boolean UNION of
//     its direct sub-regions' resolved areas, computed via U06 (we never
//     re-implement boolean ops here — spec §依存 U06).
//
// All recursion goes through the cycle-safe forest helpers (教訓5.28). Union is
// delegated to U06's wrapper, which runs the R2 defense pipeline; a rejection is
// surfaced as a typed failure rather than a thrown exception (教訓5.26).

import type { Feature, LeafFeature } from '../feature';
import { FEATURE_KIND } from '../feature';
import {
  alignMultiPolygon,
  commonLonFrame,
  placeInLonFrame,
  referenceLonForPair,
} from '../geo/index';
import { subdivideLongEdges } from '../geo/long-edge';
import { settledUnion, BOOLEAN_OP_STATUS, type BooleanOpResult } from '../geometry/boolean-ops';
import type { InvariantViolation as GeoInvariantViolation } from '../geometry/invariants';
import { EMPTY_MULTI_POLYGON, type GeoMultiPolygon, type GeoRing } from '../geometry/types';
import type { FeatureId } from '../ids';
import { RING_KIND, shapeCirclesWorld, type Ring, type Shape } from '../ring';
import { getVertex, type VertexStore } from '../vertex';
import { directChildIds, type Forest } from './forest';

/**
 * Outcome of resolving a feature's derived shape. `ok` carries the multi-polygon
 * (possibly empty). `failed` carries a reason so callers can react by type
 * (教訓5.26) instead of catching an exception. Failures are the union defense
 * layer rejecting a degenerate intermediate, or an unresolvable vertex id.
 */
export type ShapeResolution =
  | { readonly status: 'ok'; readonly area: GeoMultiPolygon }
  | { readonly status: 'failed'; readonly reason: ShapeResolutionFailure };

export const SHAPE_RESOLUTION_FAILURE = {
  /** A ring referenced a vertex id absent from the store. */
  MissingVertex: 'missing-vertex',
  /** A child's sub-region referenced a feature id absent from the forest. */
  MissingChild: 'missing-child',
  /** U06's union rejected an intermediate result (R2 defense). */
  UnionRejected: 'union-rejected',
  /** 世界を一周する輪を持つ。平らな多角形では書けない（技術方針 §6.27）。 */
  WorldCircling: 'world-circling',
} as const;

export type ShapeResolutionFailureKind =
  (typeof SHAPE_RESOLUTION_FAILURE)[keyof typeof SHAPE_RESOLUTION_FAILURE];

export interface ShapeResolutionFailure {
  readonly kind: ShapeResolutionFailureKind;
  /** The feature whose resolution failed. */
  readonly featureId: FeatureId;
  /** Boolean-op invariant violations, when kind === UnionRejected. */
  readonly violations?: readonly GeoInvariantViolation[];
}

function ok(area: GeoMultiPolygon): ShapeResolution {
  return { status: 'ok', area };
}

function failed(reason: ShapeResolutionFailure): ShapeResolution {
  return { status: 'failed', reason };
}

// --- leaf shape (rings of vertex ids) -> GeoMultiPolygon --------------------

/**
 * Resolve one ring's vertex ids into a coordinate ring. 世界を一周する輪は、点の並びだけにすると別の形になるので
 * undefined を返す（種類ごと読むのは `world-ring/recorded-shape.ts` の `resolveWorldArea`）。 Returns undefined if any
 * referenced vertex is missing from the store (the caller turns this into a
 * MissingVertex failure rather than silently dropping vertices).
 */
function resolveRingCoords(ring: Ring, store: VertexStore): GeoRing | undefined {
  if (ring.circlingSide !== undefined) return undefined;
  const coords: GeoRing[number][] = [];
  for (const vid of ring.vertexIds) {
    const vertex = getVertex(store, vid);
    if (vertex === undefined) return undefined;
    coords.push(vertex.coordinate);
  }
  return coords;
}

/**
 * Resolve a leaf's `Shape` into a GeoMultiPolygon: each top-level TERRITORY ring
 * becomes a polygon piece whose outer ring is that territory and whose holes are
 * its direct HOLE children. Enclaves (a territory nested inside a hole) become
 * their OWN polygon piece — they are positive area, so they are separate outer
 * rings, never merged into the parent's outer (教訓5.1: all pieces kept).
 *
 * This intentionally does not attempt deep enclave-of-enclave nesting beyond the
 * flat parentRingId graph U03 defines; each territory ring contributes one piece
 * with its immediate hole children, which is sufficient for the area set the
 * 形状=和 check unions over.
 *
 * 世界を一周する輪を持つ形も undefined（{@link resolveRingCoords}）。
 */
export function resolveLeafShape(shape: Shape, store: VertexStore): GeoMultiPolygon | undefined {
  const pieces = leafShapePieces(shape);
  if (pieces === undefined) return undefined;
  return resolveShapePieces(pieces, store);
}

/**
 * The COORDINATE-RESOLUTION half of {@link resolveLeafShape}, taking the ring grouping
 * {@link leafShapePieces} already produced. Exposed so a caller that needs BOTH the
 * grouping (for vertex identity) and the resolved coordinates does not have to run the
 * grouping twice — {@link resolveLeafShape} re-derives it internally, so calling both
 * on the same shape rebuilt every hole bucket and re-walked every ring (HB4-2 review #4;
 * a per-drag/per-time cost at the 5,000-terminal scale, not a per-frame one).
 *
 * Same contract as {@link resolveLeafShape}: undefined when any referenced vertex is
 * missing from the store (片落とし禁止 — no partially resolved piece, 教訓5.1).
 */
export function resolveShapePieces(
  pieces: readonly (readonly Ring[])[],
  store: VertexStore,
): GeoMultiPolygon | undefined {
  const out: GeoRing[][] = [];
  for (const piece of pieces) {
    const rings: GeoRing[] = [];
    for (const ring of piece) {
      const coords = resolveRingCoords(ring, store);
      if (coords === undefined) return undefined;
      rings.push(coords);
    }
    out.push(rings);
  }
  return out;
}

/**
 * The RING GROUPING behind {@link resolveLeafShape}, WITHOUT resolving coordinates:
 * each top-level TERRITORY ring paired with its direct HOLE children, in exactly the
 * piece order and per-piece ring order {@link resolveLeafShape} emits (index i of the
 * result corresponds to polygon piece i; index r within a piece to ring r).
 *
 * Exposed so a caller that needs VERTEX IDENTITY alongside the resolved coordinates
 * (HB4-2: "is this boundary edge incident to the vertex the user is dragging?" cannot
 * be answered from coordinates — two distinct vertices may sit at the same position,
 * and a shared vertex is shared by ID, not by proximity) can walk the SAME grouping
 * instead of re-deriving a second, drift-prone one (単一真実源 / 教訓5.29).
 *
 * Returns undefined under exactly the same hierarchy defect {@link resolveLeafShape}
 * refuses on (a hole whose parentRingId names no territory ring) — a shape that would
 * silently drop a hole is unresolvable, not partially resolvable (教訓5.1).
 */
export function leafShapePieces(shape: Shape): readonly (readonly Ring[])[] | undefined {
  const holesByParent = new Map<string, Ring[]>();
  const territories: Ring[] = [];
  // Every territory ring's id — the only ids a hole may legitimately hang under.
  // A hole is bucketed by parentRingId below and re-attached to its territory by
  // territory.id; if its parentRingId names NO territory ring (a dangling parent,
  // or a parent that is itself a hole — both ring-hierarchy defects U07 reports as
  // DanglingParent / HoleParentNotTerritory) the bucket is never consumed and the
  // hole would be SILENTLY DROPPED, emitting the leaf as a wrongly-solid area. That
  // phantom solid then drives false-positive overlap detection (U10 terminal /
  // anchor-spatial exclusion: a feature sitting in what should be a hole is reported
  // as overlapping). We refuse to resolve such a shape — undefined signals an
  // unresolvable leaf (same contract as a missing vertex), so callers (U10
  // extractTerminalShapes, hit-test, render) skip it rather than treat a fake solid
  // as real area; the actual ring-hierarchy defect is surfaced separately by U07.
  const territoryIds = new Set<string>();
  for (const ring of shape.rings) {
    if (ring.kind === RING_KIND.Territory) territoryIds.add(ring.id);
  }
  for (const ring of shape.rings) {
    if (ring.kind === RING_KIND.Territory) {
      territories.push(ring);
    } else {
      const key = ring.parentRingId;
      // A hole whose parent is not an existing territory ring would be dropped:
      // treat the whole leaf as unresolvable rather than emit a phantom solid.
      if (!territoryIds.has(key)) return undefined;
      const bucket = holesByParent.get(key);
      if (bucket === undefined) holesByParent.set(key, [ring]);
      else bucket.push(ring);
    }
  }

  const pieces: Ring[][] = [];
  for (const territory of territories) {
    const piece: Ring[] = [territory];
    const holes = holesByParent.get(territory.id) ?? [];
    for (const hole of holes) piece.push(hole);
    pieces.push(piece);
  }
  return pieces;
}

// --- 前の回の和の使い回し ----------------------------------------------------

/** 2 つの面を足した 1 回分の、入力と結果。 */
interface UnionStep {
  readonly a: GeoMultiPolygon;
  readonly b: GeoMultiPolygon;
  readonly result: GeoMultiPolygon;
}

/** 1 つの地物の形を作ったときの和の全部。`steps[段][その段の何組目か]`。 */
interface UnionTree {
  /** 経度を一周する集まりだったか。真偽で足し方が違うので、違えば使い回さない。 */
  readonly wraps: boolean;
  readonly steps: UnionStep[][];
}

/**
 * 下位領域を合わせる途中の結果を、次に同じ地物の形を作るときまで取っておく入れ物。{@link resolveFeatureArea} に
 * 渡すと、下位領域が 1 つ変わったときに、その下位領域を含む組だけを足し直す。
 *
 * 足し算は入力の座標と順序だけで結果が決まるので、同じ段の同じ組の入力が、点の順序まで含めて 1 点も違わない
 * ときだけ前の結果を返す。結果は渡さないときと同じになる。入力の配列は形を作るたびに新しくなるので、配列の
 * 参照では比べない。断られた和は取っておかず、毎回やり直す。
 *
 * 地物ごとに直近の 1 回分しか持たない。元に戻す履歴が持つ記録にはぶら下げない（ぶら下げると、履歴の数だけ
 * 古い途中結果が残る）。居なくなった地物の分は、持ち主が消す。
 */
export type AreaUnionMemo = Map<FeatureId, UnionTree>;

/** 片・輪・点の順序まで含めて、2 つの面の座標がすべて同じか。 */
export function sameArea(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  if (a === b) return true;
  return (
    a.length === b.length &&
    a.every((piece, i) => {
      const otherPiece = b[i]!;
      return (
        piece.length === otherPiece.length &&
        piece.every((ring, r) => sameRing(ring, otherPiece[r]!))
      );
    })
  );
}

function sameRing(a: GeoRing, b: GeoRing): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const p = a[i]!;
    const q = b[i]!;
    if (p !== q && !(Object.is(p.lon, q.lon) && Object.is(p.lat, q.lat))) return false;
  }
  return true;
}

// --- the single resolution entry point (教訓5.29) ---------------------------

/**
 * Union a set of sibling areas into one, PAIRWISE in a balanced tree rather than by
 * folding them one-at-a-time into a running accumulator.
 *
 * WHY (実データ由来の性能修正): the linear fold `acc = acc ∪ child` makes the
 * accumulator grow toward the WHOLE parent area, and every one of the k children then
 * pays a boolean op against that ever-growing boundary — total work ≈ k × |result|,
 * i.e. quadratic in the child count. On the real derle data (デーレ共和国 = 63 州, 約
 * 5万頂点) that single resolution measured **2.3 秒**, which the user feels as a freeze
 * on the first frame after load. Unioning pairwise makes each edge participate in
 * ~log₂(k) ops instead of ~k, so the same result costs ≈ |result| × log₂(k).
 *
 * SEAM (R3, 根本原因 A / B260): each operand is resolved from RAW stored
 * representatives, so two seam-adjacent areas can sit ~360° apart. Anchoring each
 * PAIR onto the left operand's branch (the old shape) is not enough once the whole
 * set spans well over half a turn: distant pieces pair up first, the partner lands
 * on the far side of the ±180° window, and later levels cannot repair the relative
 * placement inside the pair — connected land split into pieces one turn apart,
 * depending on the children's order. So, like the aggregate-shape check
 * (`validate.ts`, B231), ALL operands are placed into ONE longitude frame first
 * (`commonLonFrame` / `placeInLonFrame`, the single alignment source of truth),
 * and the pairwise tree then unions inside that frame without re-anchoring.
 * Inside one frame union is associative and commutative, so the result does not
 * depend on the children's order (交点の丸めの差を除く).
 *
 * A set that wraps the whole turn (`frame.wraps`) has no single window: placing it
 * would need ±360° replicas, and unioning those would emit a result several turns
 * wide for render / hit-test to consume. That case keeps the old per-pair
 * anchoring for now (B260 の残り。検査側は結果を捨てるので写しで和を作れる).
 *
 * EMPTY operands are dropped first: `x ∪ ∅ = x`, so they only cost ops. A single
 * operand is returned as resolved, without moving it into a frame.
 *
 * `memo` を渡すと、前の回と入力が同じ組は足し直さない（{@link AreaUnionMemo}）。
 */
export function unionAreasPairwise(
  areas: readonly GeoMultiPolygon[],
  featureId: FeatureId,
  memo: AreaUnionMemo | undefined,
): ShapeResolution {
  const previous = memo?.get(featureId);
  memo?.delete(featureId);
  const operands: GeoMultiPolygon[] = areas.filter((a) => a.length > 0);
  if (operands.length === 0) return ok(EMPTY_MULTI_POLYGON);
  if (operands.length === 1) return ok(operands[0]!);
  const frame = commonLonFrame(operands);
  const placed = frame.wraps ? operands : placeInLonFrame(operands, frame);
  const reusable = previous?.wraps === frame.wraps ? previous.steps : undefined;
  const steps: UnionStep[][] = [];
  memo?.set(featureId, { wraps: frame.wraps, steps });
  let rejected: ShapeResolutionFailure | undefined;
  const merged = mergePairwise(placed, (a, b, level, pair) => {
    const prior = reusable?.[level]?.[pair];
    if (prior !== undefined && sameArea(prior.a, a) && sameArea(prior.b, b)) {
      (steps[level] ??= []).push(prior);
      return prior.result;
    }
    const result = frame.wraps ? unionPairAcrossSeam(a, b) : unionInFrame(a, b);
    if (result.status === BOOLEAN_OP_STATUS.Rejected) {
      rejected = {
        kind: SHAPE_RESOLUTION_FAILURE.UnionRejected,
        featureId,
        violations: result.violations,
      };
      return undefined;
    }
    if (memo !== undefined) (steps[level] ??= []).push({ a, b, result: result.result });
    return result.result;
  });
  if (rejected !== undefined) return failed(rejected);
  return ok(merged ?? EMPTY_MULTI_POLYGON);
}

/**
 * 同じ経度の枠に載った 2 つの面を足す（和の 1 回分）。整列し直さないので、枠の中の
 * 位置関係がそのまま保たれる。長い辺を刻むのは {@link unionPairAcrossSeam} と同じ
 * 理由（B105。集合演算は一直線上の点を消すので、幅の広い面の和は経度 180 度以上の
 * 1 本の辺を持ちうる）。
 */
function unionInFrame(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const result = settledUnion(a, b);
  if (result.status === BOOLEAN_OP_STATUS.Rejected) return result;
  return { status: BOOLEAN_OP_STATUS.Ok, result: subdivideLongEdges(result.result) };
}

/**
 * 2 つの面を足す（和の 1 回分）。継ぎ目をまたいで隣り合う面は、解いたままの座標では 360 度近く離れているので、
 * 先に同じ周へ揃える（基準は `a`、`a` が空なら `b`。{@link referenceLonForPair}）。断られたら集合演算の断りをそのまま返す。
 *
 * 集約地物の派生の形のうち下位領域の全体が経度を一周する形（上）がこの 1 本を通る。結合と直轄領の記録を作る和は、
 * B260 の `promotion/periodic-union.ts` で全ての面を1つの枠へ載せてから計算する。世界を一周する土地では、切り口の辺が
 * 結果の両端に残る。地図に描くときは `world-ring/feature-world-area.ts` の `resolveDrawnArea` が切り口を消す。
 */
export function unionPairAcrossSeam(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const ref = referenceLonForPair(a, b);
  const result = settledUnion(alignMultiPolygon(a, ref), alignMultiPolygon(b, ref));
  if (result.status === BOOLEAN_OP_STATUS.Rejected) return result;
  // 派生の形の長い辺を刻む（B105）。集合演算は一直線上の点を消すので、幅の広い面の和は
  // 経度 180 度以上の 1 本の辺を持ちうる。そのまま次の整列や画面へ渡すと別の形になる。
  return { status: BOOLEAN_OP_STATUS.Ok, result: subdivideLongEdges(result.result) };
}

/**
 * 並びを 2 つずつ組にして `merge` で 1 つにまとめる（釣り合った木の形）。奇数の余りは次の段へ
 * そのまま送る。`merge` が undefined を返したら、そこで止めて undefined を返す。並びが空なら
 * undefined、1 つならそれをそのまま返す（`merge` は呼ばない）。`merge` には、何段目の何組目か（どちらも 0 から）も渡す。
 *
 * 面の和を「それまでの和へ 1 つずつ足す」形で作ると、足すたびに和の全体を集合演算に通すので、
 * 数の 2 乗で重くなる。派生の形の解決（上）と、集約地物の形の検査（`validate.ts`）が同じこれを使う。
 */
export function mergePairwise<T>(
  items: readonly T[],
  merge: (a: T, b: T, depth: number, pair: number) => T | undefined,
): T | undefined {
  let level: readonly T[] = items;
  for (let depth = 0; level.length > 1; depth += 1) {
    const next: T[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i]!;
      if (i + 1 >= level.length) {
        // Odd one out: carries to the next level untouched.
        next.push(a);
        continue;
      }
      const merged = merge(a, level[i + 1]!, depth, i / 2);
      if (merged === undefined) return undefined;
      next.push(merged);
    }
    level = next;
  }
  return level[0];
}

/**
 * Resolve the derived area of `featureId`. Leaf → its own resolved shape;
 * aggregate (anything with children, by result state) → the U06 union of its
 * direct children's resolved areas. Cycle-safe and finite via a `visited` set
 * (教訓5.28): a child that loops back is skipped, never re-entered.
 *
 * A feature that BOTH owns an explicit shape (a declared leaf) AND has children —
 * the「末端→集約」transition state the add / affiliation flow can leave behind when
 * a child is attached to an existing leaf (FR-35 末端→集約 is owned by another unit
 * and need not have run) — is NOT treated as a pure aggregate that throws away its
 * own footprint. Its derived area is the union of its OWN leaf shape with its
 * children's areas, so a parent that gained a child never silently loses its own
 * territory on the map / in hit-test (one resolution drives both — 教訓5.29; pieces
 * intact — 教訓5.1). A pure aggregate (kind === Aggregate, no shape field — FR-35)
 * has no own area, so its derived area stays exactly the union of children.
 *
 * `memo` を渡すと、前の回と同じ組の和を使い回す（{@link AreaUnionMemo}）。返す形も失敗の中身も、渡さないときと同じ。
 */
export function resolveFeatureArea(
  forest: Forest,
  store: VertexStore,
  featureId: FeatureId,
  memo?: AreaUnionMemo,
): ShapeResolution {
  // EXPLICIT-STACK post-order traversal (children first, then union at the
  // parent), so resolution depth is bounded by the heap, NOT the call stack: a
  // deep but valid (non-cyclic) chain — the spec's 5,000-object scale can nest
  // deeply — can no longer overflow the call stack (was mutually-recursive
  // resolveAreaInner ⇄ resolveAggregateArea). Cycle handling is preserved exactly
  // (教訓5.28): an id re-entered while already on the DFS contributes EMPTY rather
  // than recursing, via the shared `visited` set added in pre-order.
  const visited = new Set<FeatureId>();

  interface Frame {
    readonly featureId: FeatureId;
    readonly childIds: readonly FeatureId[];
    childIndex: number;
    /**
     * The operands of THIS frame's union: the feature's own footprint first (FR-35
     * 末端→集約 transition; EMPTY for a pure aggregate), then each completed child
     * area. They are unioned as a balanced tree when the frame completes — see
     * {@link unionAreasPairwise} for why not a running fold.
     */
    readonly parts: GeoMultiPolygon[];
  }

  const feature0 = forest.byId.get(featureId);
  if (feature0 === undefined) {
    return failed({ kind: SHAPE_RESOLUTION_FAILURE.MissingChild, featureId });
  }
  visited.add(featureId);
  const root0Children = directChildIds(forest, featureId);
  if (root0Children.length === 0) {
    return resolveOwnLeafArea(feature0, store);
  }

  // A declared leaf that has children still owns its footprint: seed the union
  // with its own area so the parent's territory is not dropped (FR-35 末端→集約
  // transition state). A pure aggregate seeds EMPTY (resolveOwnLeafArea returns
  // EMPTY for it), so the union of children is unchanged.
  const root0Own = resolveOwnLeafArea(feature0, store);
  if (root0Own.status === 'failed') return root0Own;

  const stack: Frame[] = [
    { featureId, childIds: root0Children, childIndex: 0, parts: [root0Own.area] },
  ];
  // The area a just-completed child frame contributes to its parent's union.
  let completedArea: GeoMultiPolygon | undefined;

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;

    // Collect a child's completed area as an operand (片落とし禁止). The union itself
    // happens once, pairwise, when the frame completes — see unionAreasPairwise.
    if (completedArea !== undefined) {
      frame.parts.push(completedArea);
      completedArea = undefined;
    }

    if (frame.childIndex >= frame.childIds.length) {
      // All children collected: union them as a balanced tree and hand the result up.
      stack.pop();
      const merged = unionAreasPairwise(frame.parts, frame.featureId, memo);
      if (merged.status === 'failed') return merged;
      completedArea = merged.area;
      continue;
    }

    const childId = frame.childIds[frame.childIndex]!;
    frame.childIndex += 1;

    if (visited.has(childId)) {
      // Re-entry on a cycle: contribute no area rather than recurse forever.
      completedArea = EMPTY_MULTI_POLYGON;
      continue;
    }
    const childFeature = forest.byId.get(childId);
    if (childFeature === undefined) {
      return failed({ kind: SHAPE_RESOLUTION_FAILURE.MissingChild, featureId: childId });
    }
    visited.add(childId);

    const grandChildren = directChildIds(forest, childId);
    if (grandChildren.length > 0) {
      // Aggregate child: push a frame; its area unions its own children. A
      // declared leaf that has children seeds its own footprint into the union
      // too (same 末端→集約 transition rule as the root above); a pure aggregate
      // seeds EMPTY.
      const childOwn = resolveOwnLeafArea(childFeature, store);
      if (childOwn.status === 'failed') return childOwn;
      stack.push({
        featureId: childId,
        childIds: grandChildren,
        childIndex: 0,
        parts: [childOwn.area],
      });
      continue;
    }
    // Leaf child: resolve its own area immediately (no further descent).
    const leafRes = resolveOwnLeafArea(childFeature, store);
    if (leafRes.status === 'failed') return leafRes;
    completedArea = leafRes.area;
  }

  // The root frame's accumulated area is the final result.
  return ok(completedArea ?? EMPTY_MULTI_POLYGON);
}

/**
 * Resolve a childless feature's own area (only a leaf carries an explicit shape). A
 * feature with children also seeds this footprint into its union (above). Exported so
 * the load-time check can tell whether a feature's own footprint changed between two
 * time slices without re-deriving the rule (B137).
 */
export function resolveOwnLeafArea(feature: Feature, store: VertexStore): ShapeResolution {
  if (feature.kind === FEATURE_KIND.Leaf) {
    const area = resolveLeafShape((feature as LeafFeature).shape, store);
    if (area === undefined) {
      const kind = shapeCirclesWorld(feature.shape)
        ? SHAPE_RESOLUTION_FAILURE.WorldCircling
        : SHAPE_RESOLUTION_FAILURE.MissingVertex;
      return failed({ kind, featureId: feature.id });
    }
    return ok(area);
  }
  // Point / line / a childless aggregate contribute no area to the 形状=和 set.
  return ok(EMPTY_MULTI_POLYGON);
}
