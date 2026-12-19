// U06 post-op invariant re-check (technical policy R2, back half of the defense
// layer). After `polygon-clipping` returns, the result multi-polygon is
// re-validated against this app's domain invariants before it is allowed back
// into the domain. A violation is NOT thrown and NOT swallowed: the caller gets
// a discriminated rejection result (see ./boolean-ops) carrying the reason, so
// FR-32 / FR-25 禁止条件 are testable return values, not exceptions
// (spec §実装方針「結果型の設計（判別共用体）」/ 教訓5.26).
//
// Invariants enforced (acceptance criterion 2):
//   - every ring has >= 3 vertices,
//   - no ring has a zero-length edge (post-quantization),
//   - no ring self-intersects,
//   - the territory→hole ring hierarchy is coherent: each polygon piece's hole
//     rings lie inside its outer ring (the result is a flat list of outer+holes
//     per piece; we verify holes are actually contained, not stray rings).
//
// Pure: no mutation, no side effects.

import { toCell } from '../geo/grid-edge';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import {
  pointInPolygon,
  POINT_LOCATION,
  ringHasZeroLengthEdge,
  ringSelfIntersects,
  ringStrictlyContains,
  segmentsIntersect,
  SEGMENT_RELATION,
} from './predicates';
import { isOnQuantizeGrid } from './quantize';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from './types';

export const INVARIANT_VIOLATION = {
  /** A ring has fewer than 3 vertices (cannot bound an area). */
  TooFewVertices: 'too-few-vertices',
  /** A ring has a zero-length edge after quantization. */
  ZeroLengthEdge: 'zero-length-edge',
  /** A ring crosses itself (non-simple). */
  SelfIntersection: 'self-intersection',
  /** A hole ring is not contained within its polygon's outer ring. */
  HoleNotContained: 'hole-not-contained',
  /** A polygon piece has no outer ring. */
  MissingOuterRing: 'missing-outer-ring',
  /**
   * Two outer rings of distinct polygon pieces overlap, OR two hole rings within
   * the same polygon overlap. The multi-polygon type契约 (types.ts) requires
   * disjoint polygon pieces and non-overlapping holes; an overlap means the kernel
   * (or a hand edit) produced a self-inconsistent multi-polygon.
   */
  OverlappingPieces: 'overlapping-pieces',
} as const;

export type InvariantViolationKind =
  (typeof INVARIANT_VIOLATION)[keyof typeof INVARIANT_VIOLATION];

export interface InvariantViolation {
  readonly kind: InvariantViolationKind;
  /** Index of the offending polygon piece within the multi-polygon. */
  readonly polygonIndex: number;
  /** Index of the offending ring within its polygon (0 = outer), if applicable. */
  readonly ringIndex?: number;
  /**
   * For a relational violation (OverlappingPieces) the index of the SECOND
   * polygon piece / ring involved. Absent for single-ring violations.
   */
  readonly otherPolygonIndex?: number;
  readonly otherRingIndex?: number;
}

function checkRing(ring: GeoRing): InvariantViolationKind | undefined {
  if (ring.length < 3) return INVARIANT_VIOLATION.TooFewVertices;
  if (ringHasZeroLengthEdge(ring)) return INVARIANT_VIOLATION.ZeroLengthEdge;
  if (ringSelfIntersects(ring)) return INVARIANT_VIOLATION.SelfIntersection;
  return undefined;
}

/**
 * True iff the hole ring is genuinely contained within the outer ring.
 *
 * Delegates to the shared {@link ringStrictlyContains} predicate (单一真实源):
 * vertex-only containment is UNSOUND for concave outers (slot/notch shapes
 * polygon-clipping or hand edits produce) — every hole vertex can sit in solid
 * material while a hole EDGE crosses out through a notch — and a single on-boundary
 * vertex probe yields Boundary, not Inside. The predicate combines three robust
 * checks (no vertex strictly outside; no edge stretch outside; some real interior
 * strictly inside), avoiding any centroid probe. The same predicate backs U26
 * split re-parenting so both call sites agree on containment.
 */
function holeContainedInOuter(hole: GeoRing, outer: GeoRing): boolean {
  return ringStrictlyContains(outer, hole);
}

// --- ring overlap (piece-vs-piece, hole-vs-hole) ----------------------------

interface Bbox {
  readonly minLon: number;
  readonly minLat: number;
  readonly maxLon: number;
  readonly maxLat: number;
}

function ringBbox(ring: GeoRing): Bbox | undefined {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const v of ring) {
    if (v.lon < minLon) minLon = v.lon;
    if (v.lat < minLat) minLat = v.lat;
    if (v.lon > maxLon) maxLon = v.lon;
    if (v.lat > maxLat) maxLat = v.lat;
  }
  if (!Number.isFinite(minLon)) return undefined;
  return { minLon, minLat, maxLon, maxLat };
}

/** True iff two AABBs share interior area (touching edges/corners do not count). */
function bboxesOverlap(a: Bbox, b: Bbox): boolean {
  return a.minLon < b.maxLon && b.minLon < a.maxLon && a.minLat < b.maxLat && b.minLat < a.maxLat;
}

// --- cross-ring edge-pair sweep (Codex perf MED: O(n·m) 全対 → sort-and-sweep) --

/** A tagged edge record for the two-ring sweep: which ring + index + AABB. */
interface TaggedEdge {
  readonly side: 0 | 1;
  readonly index: number;
  readonly minLon: number;
  readonly maxLon: number;
  readonly minLat: number;
  readonly maxLat: number;
}

function taggedEdgesOf(ring: GeoRing, side: 0 | 1, out: TaggedEdge[]): void {
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    if (p === undefined || q === undefined) continue;
    out.push({
      side,
      index: i,
      minLon: p.lon < q.lon ? p.lon : q.lon,
      maxLon: p.lon > q.lon ? p.lon : q.lon,
      minLat: p.lat < q.lat ? p.lat : q.lat,
      maxLat: p.lat > q.lat ? p.lat : q.lat,
    });
  }
}

/**
 * Enumerate the CROSS-ring edge pairs whose AABBs overlap, via one sort-and-sweep
 * over both rings' lon intervals, calling `test(a1,a2,b1,b2)` (always ring-a edge
 * first) until it returns true. Replaces the previous all-pairs O(n·m) loops
 * (Codex MED「geometry invariants O(n²) — 10万頂点で固まる」): spread-out real
 * rings drop to near-linear pair counts; a pathological all-spanning ring can
 * still degrade — exactness over speed (R2). Transient sort only, no index (the
 * U06 spec's RBush 禁止 is about cross-shape candidate narrowing, not the inner
 * enumeration of one exact check). Touching AABBs are KEPT (strict rejects), so
 * boundary-contact pairs always reach `test`.
 */
function anyCrossRingEdgePair(
  a: GeoRing,
  b: GeoRing,
  test: (
    a1: GeoRing[number],
    a2: GeoRing[number],
    b1: GeoRing[number],
    b2: GeoRing[number],
  ) => boolean,
): boolean {
  const edges: TaggedEdge[] = [];
  taggedEdgesOf(a, 0, edges);
  taggedEdgesOf(b, 1, edges);
  edges.sort((x, y) => x.minLon - y.minLon);
  const m = edges.length;
  const an = a.length;
  const bn = b.length;
  for (let x = 0; x < m; x += 1) {
    const ex = edges[x];
    if (ex === undefined) continue;
    for (let y = x + 1; y < m; y += 1) {
      const ey = edges[y];
      if (ey === undefined) continue;
      if (ey.minLon > ex.maxLon) break; // sorted: no later lon overlap possible
      if (ey.side === ex.side) continue; // cross-ring pairs only
      if (ey.minLat > ex.maxLat || ey.maxLat < ex.minLat) continue;
      const ea = ex.side === 0 ? ex : ey;
      const eb = ex.side === 0 ? ey : ex;
      const a1 = a[ea.index];
      const a2 = a[(ea.index + 1) % an];
      const b1 = b[eb.index];
      const b2 = b[(eb.index + 1) % bn];
      if (a1 === undefined || a2 === undefined || b1 === undefined || b2 === undefined) {
        continue;
      }
      if (test(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/**
 * その環の頂点が **全部 1 本の直線の上に並んでいる** か（増分 3 の手直し D7。バグ狩り #11）。
 *
 * 一直線に並んだ 3 点は面積を囲めない。ところが自己交差の判定はこれを「交差している」と
 * 答えるので、利用者には「交差しない形状にしてください」と案内が出て、**何を直せばよいのか
 * 分からない**（実データで実際にこの文が出た）。だから確定の関門では一直線を**先に**見分ける。
 *
 * 面積が 0 という条件では足りない: 対称な蝶結び（0,0）(2,2)(2,0)(0,2) は符号つき面積が
 * ちょうど 0 になるが、これは正真正銘の自己交差であって「一直線」ではない。だから
 * **共線性そのもの**を見る。判定は外積が 0 かどうかで、しきい値を持たない。
 *
 * 全部の点が保存の目盛り（1e-7 度）の上にあるときは、目盛りの整数どうしの外積で見る
 * （B409）。目盛りの倍数を倍精度の数で持つと、目盛りの上で一直線の点も倍精度の値としては
 * わずかに外れ、外積が 0 にならないことがある。積は 2^53 を超えうるので BigInt で計算する。
 * 目盛りの外の点を含む環は、保存時もその座標を使うので従来どおり実座標で見る
 * （丸めて一直線とは読まない）。
 *
 * 頂点が 3 個未満の環、および全部が同じ点の環も真（囲めない）。
 */
export function ringIsCollinear(ring: GeoRing): boolean {
  if (ring.length < 3) return true;
  const a = ring[0]!;
  // 最初に見つかる「a と違う点」を通る直線を基準にする。1 つも無ければ全部同じ点である。
  const b = ring.find((p) => p.lon !== a.lon || p.lat !== a.lat);
  if (b === undefined) return true;
  if (ring.every(isOnQuantizeGrid)) {
    const ax = BigInt(toCell(a.lon));
    const ay = BigInt(toCell(a.lat));
    const dx = BigInt(toCell(b.lon)) - ax;
    const dy = BigInt(toCell(b.lat)) - ay;
    for (const c of ring) {
      if ((BigInt(toCell(c.lon)) - ax) * dy - (BigInt(toCell(c.lat)) - ay) * dx !== 0n) {
        return false;
      }
    }
    return true;
  }
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  for (const c of ring) {
    if ((c.lon - a.lon) * dy - (c.lat - a.lat) * dx !== 0) return false;
  }
  return true;
}

/**
 * True iff two rings share a positive-length boundary run AND keep their
 * interiors on the SAME geometric side of that shared line — the signature of a
 * coincident / boundary-overlapping pair (e.g. an identical duplicate piece, or a
 * duplicate hole) whose interiors therefore overlap.
 *
 * This is the case the proper-crossing + strictly-Inside-vertex witnesses in
 * {@link ringsOverlap} / {@link piecesSolidOverlap} structurally cannot see: for
 * two coincident rings every edge pair is Collinear (never Proper) and every
 * vertex lies on the other's boundary (pointInPolygon → Boundary, never Inside),
 * so without this check a fully-coincident duplicate would pass the disjoint
 * invariant. A legal edge-adjacent touch (two pieces sharing a border) is NOT
 * flagged: there the two rings traverse the shared edge in OPPOSITE winding
 * sense, putting their interiors on OPPOSITE sides → returns false.
 *
 * Robust & epsilon-free: the shared run is detected by `segmentsIntersect`'s
 * exact Collinear classification (orient2d signs); the interior side of each ring
 * is derived from its winding sign (signed area) and the directed edge — no
 * coordinate-scale-dependent offset probe.
 */
export function ringsBoundaryCoincidentSameSide(a: GeoRing, b: GeoRing): boolean {
  // Interior-side sign per ring: +1 if interior is on the LEFT of each directed
  // edge (CCW winding), -1 if on the RIGHT (CW winding). A degenerate (zero-area)
  // ring has no interior side and cannot coincide-overlap.
  // Only the sign of the planar signed area is consumed, so float imprecision in the
  // magnitude is irrelevant here.
  const wa = planarRingSignedAreaX2(a);
  const wb = planarRingSignedAreaX2(b);
  if (wa === 0 || wb === 0) return false;
  const sideA = wa > 0 ? 1 : -1;
  const sideB = wb > 0 ? 1 : -1;

  // Candidate pairs come from the shared sort-and-sweep (Codex perf MED); the
  // per-pair decision below is unchanged.
  return anyCrossRingEdgePair(a, b, (a1, a2, b1, b2) => {
    if (a1 === undefined || a2 === undefined || b1 === undefined || b2 === undefined) {
      return false;
    }
    if (segmentsIntersect(a1, a2, b1, b2).relation !== SEGMENT_RELATION.Collinear) {
      return false;
    }
    // The two edges are collinear and overlap along a positive-length run.
    // Each ring's inward normal along its edge is leftNormal(dir) scaled by its
    // winding sign. The edges are parallel; if they point the SAME way the
    // shared direction is identical, if OPPOSITE the directions are negated.
    const dax = a2.lon - a1.lon;
    const day = a2.lat - a1.lat;
    const dbx = b2.lon - b1.lon;
    const dby = b2.lat - b1.lat;
    // Sign of the dot product tells whether the two edge directions are aligned
    // (+) or anti-aligned (-) along the shared line.
    const sameDir = dax * dbx + day * dby >= 0 ? 1 : -1;
    // Interiors land on the same geometric side of the shared line iff the
    // inward-normal directions agree once relative edge orientation is folded in.
    return sideA === sideB * sameDir;
  });
}

/**
 * True iff two simple rings have OVERLAPPING INTERIORS (not merely boundary
 * contact). Used to enforce the multi-polygon type契约 (types.ts): polygon pieces
 * are disjoint and holes within one piece do not overlap. A boundary-only touch
 * (shared edge / vertex) is NOT an overlap. Detection:
 *   - any Proper edge crossing means the boundaries cross → interiors overlap;
 *   - a vertex of one strictly Inside the other witnesses nesting/overlap;
 *   - a coincident boundary run with interiors on the same side witnesses a
 *     duplicate / fully-overlapping ring that the first two probes structurally
 *     miss (every edge Collinear, every vertex on the other's Boundary).
 * Both rings are assumed already validated as simple (caller checks checkRing).
 */
function ringsOverlap(a: GeoRing, b: GeoRing): boolean {
  if (anyProperCrossing(a, b)) return true;
  // No proper crossing: check nesting. A vertex of one ring strictly inside the
  // other means one contains the other (overlapping interiors). A per-vertex bbox
  // reject skips the O(edges) pointInPolygon for vertices that cannot be inside
  // (Codex perf MED — the common boundary-adjacent case pays almost nothing).
  const aPoly: GeoPolygon = [a];
  const bPoly: GeoPolygon = [b];
  const abb = ringBbox(a);
  const bbb = ringBbox(b);
  for (const v of a) {
    if (bbb !== undefined && !pointInBbox(v, bbb)) continue;
    if (pointInPolygon(v, bPoly) === POINT_LOCATION.Inside) return true;
  }
  for (const v of b) {
    if (abb !== undefined && !pointInBbox(v, abb)) continue;
    if (pointInPolygon(v, aPoly) === POINT_LOCATION.Inside) return true;
  }
  // No proper crossing and no strictly-Inside vertex: a fully/partly coincident
  // boundary (identical duplicate ring) still overlaps — detect it explicitly.
  return ringsBoundaryCoincidentSameSide(a, b);
}

/** True iff `p` lies inside-or-on the bbox (a point strictly outside cannot be Inside the ring). */
function pointInBbox(p: { lon: number; lat: number }, bb: Bbox): boolean {
  return p.lon >= bb.minLon && p.lon <= bb.maxLon && p.lat >= bb.minLat && p.lat <= bb.maxLat;
}

/** True iff any cross-ring edge pair Proper-crosses (sweep-pruned enumeration). */
function anyProperCrossing(a: GeoRing, b: GeoRing): boolean {
  return anyCrossRingEdgePair(a, b, (a1, a2, b1, b2) => {
    if (a1 === undefined || a2 === undefined || b1 === undefined || b2 === undefined) {
      return false;
    }
    return segmentsIntersect(a1, a2, b1, b2).relation === SEGMENT_RELATION.Proper;
  });
}

/**
 * Validate the whole result multi-polygon. Returns the list of violations (empty
 * = valid). All pieces and all rings are checked — no piece is skipped (教訓5.1).
 * An empty multi-polygon is valid (教訓5.18: an empty result is a true value).
 *
 * Each ring's structural check (`checkRing`, which includes the O(n²) self-
 * intersection scan) is computed exactly ONCE and cached, then reused by the
 * containment and overlap passes (Codex perf指摘: it was previously run two or
 * three times per ring).
 */
export function checkMultiPolygonInvariants(mp: GeoMultiPolygon): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  // Per-(piece,ring) cache of the structural check result, computed once.
  const ringStatus: (InvariantViolationKind | undefined)[][] = [];

  for (let p = 0; p < mp.length; p += 1) {
    const poly = mp[p];
    if (poly === undefined) {
      ringStatus.push([]);
      continue;
    }
    const statuses: (InvariantViolationKind | undefined)[] = [];
    for (let r = 0; r < poly.length; r += 1) {
      const ring = poly[r];
      const status = ring === undefined ? undefined : checkRing(ring);
      statuses.push(status);
      if (status !== undefined) {
        violations.push({ kind: status, polygonIndex: p, ringIndex: r });
      }
    }
    ringStatus.push(statuses);

    const outer = poly[0];
    if (outer === undefined) {
      violations.push({ kind: INVARIANT_VIOLATION.MissingOuterRing, polygonIndex: p });
      continue;
    }

    // Containment: each hole (index >= 1) must sit inside the outer ring. Only
    // run when the outer ring is itself well-formed (containment is meaningless
    // for a self-intersecting outer). Reuses the cached ring statuses.
    if (statuses[0] === undefined) {
      for (let r = 1; r < poly.length; r += 1) {
        const hole = poly[r];
        if (hole === undefined || statuses[r] !== undefined) continue;
        if (!holeContainedInOuter(hole, outer)) {
          violations.push({
            kind: INVARIANT_VIOLATION.HoleNotContained,
            polygonIndex: p,
            ringIndex: r,
          });
        }
      }
    }

    // Holes within this piece must not overlap each other (disjoint-hole契约).
    checkHolesDisjoint(poly, p, statuses, violations);
  }

  // Distinct polygon pieces must have disjoint interiors (disjoint-piece契约).
  checkPiecesDisjoint(mp, ringStatus, violations);

  return violations;
}

/** Flag any two holes of one polygon whose interiors overlap. bbox-prefiltered. */
function checkHolesDisjoint(
  poly: GeoPolygon,
  polygonIndex: number,
  statuses: (InvariantViolationKind | undefined)[],
  violations: InvariantViolation[],
): void {
  for (let r = 1; r < poly.length; r += 1) {
    const hole = poly[r];
    if (hole === undefined || statuses[r] !== undefined) continue;
    const bb = ringBbox(hole);
    if (bb === undefined) continue;
    for (let s = r + 1; s < poly.length; s += 1) {
      const other = poly[s];
      if (other === undefined || statuses[s] !== undefined) continue;
      const obb = ringBbox(other);
      if (obb === undefined || !bboxesOverlap(bb, obb)) continue;
      if (ringsOverlap(hole, other)) {
        violations.push({
          kind: INVARIANT_VIOLATION.OverlappingPieces,
          polygonIndex,
          ringIndex: r,
          otherPolygonIndex: polygonIndex,
          otherRingIndex: s,
        });
      }
    }
  }
}

/**
 * Flag any two distinct polygon pieces whose SOLID regions overlap. bbox-
 * prefiltered on the outer rings.
 *
 * Crucially this is hole-aware so it does NOT reject a legal ENCLAVE — a piece
 * whose outer ring is nested inside a HOLE of another piece (飛び地; see types.ts
 * / predicates.ts). Two pieces overlap iff their outer boundaries Proper-cross, or
 * a vertex of one piece's outer ring lies strictly inside the *solid* of the other
 * (i.e. inside its outer AND outside all of its holes). An enclave's outer
 * vertices fall inside the parent's HOLE → outside the parent's solid → not
 * flagged.
 */
function checkPiecesDisjoint(
  mp: GeoMultiPolygon,
  ringStatus: (InvariantViolationKind | undefined)[][],
  violations: InvariantViolation[],
): void {
  // Precompute, once, the pieces with a well-formed outer ring + its bbox.
  const pieces: { index: number; poly: GeoPolygon; outer: GeoRing; bbox: Bbox }[] = [];
  for (let p = 0; p < mp.length; p += 1) {
    const poly = mp[p];
    if (poly === undefined) continue;
    const outer = poly[0];
    if (outer === undefined || ringStatus[p]?.[0] !== undefined) continue;
    const bbox = ringBbox(outer);
    if (bbox === undefined) continue;
    pieces.push({ index: p, poly, outer, bbox });
  }
  for (let i = 0; i < pieces.length; i += 1) {
    const a = pieces[i]!;
    for (let j = i + 1; j < pieces.length; j += 1) {
      const b = pieces[j]!;
      if (!bboxesOverlap(a.bbox, b.bbox)) continue;
      if (piecesSolidOverlap(a.poly, a.outer, b.poly, b.outer)) {
        violations.push({
          kind: INVARIANT_VIOLATION.OverlappingPieces,
          polygonIndex: a.index,
          ringIndex: 0,
          otherPolygonIndex: b.index,
          otherRingIndex: 0,
        });
      }
    }
  }
}

/**
 * True iff the SOLID regions (outer minus holes) of two polygon pieces overlap.
 * A Proper crossing of the two outer boundaries means the outer-bounded regions
 * interleave; otherwise nesting is witnessed by an outer vertex of one piece lying
 * strictly inside the other piece's solid (hole-aware `pointInPolygon`).
 *
 * Two pieces with COINCIDENT outer rings (an identical duplicate piece) are also
 * flagged: their outer-bounded regions are the same, which the proper-crossing and
 * strictly-Inside-vertex probes structurally miss (every outer edge Collinear,
 * every outer vertex on the other's Boundary). This cannot misfire on a legal
 * ENCLAVE — an enclave's outer ring is nested inside the parent's HOLE, so the two
 * outer rings are disjoint, share no boundary run, and {@link
 * ringsBoundaryCoincidentSameSide} returns false.
 *
 * The vertex-in-solid and outer-vs-outer probes are NOT sufficient on their own:
 * a small piece whose outer vertices all sit inside a CONCAVE (U-shaped) hole of
 * the other piece — so every vertex is OUTSIDE that piece's solid — can still poke
 * an EDGE through the notch wall into the solid. That intrusion crosses the other
 * piece's HOLE boundary (a Proper crossing of an outer edge against a hole-ring
 * edge) without crossing its outer ring and without putting any vertex in the
 * solid, so we test outer-edge-vs-other-hole-edge crossings explicitly. A legal
 * enclave stays strictly inside the parent hole and never crosses the hole
 * boundary, so this probe does not misfire on it.
 */
function piecesSolidOverlap(
  polyA: GeoPolygon,
  outerA: GeoRing,
  polyB: GeoPolygon,
  outerB: GeoRing,
): boolean {
  if (anyProperCrossing(outerA, outerB)) return true;
  // Vertex-in-solid nesting probes, with a per-vertex bbox reject on the other
  // piece's OUTER ring (a vertex strictly outside that bbox cannot be Inside).
  const bbA = ringBbox(outerA);
  const bbB = ringBbox(outerB);
  for (const v of outerA) {
    if (bbB !== undefined && !pointInBbox(v, bbB)) continue;
    if (pointInPolygon(v, polyB) === POINT_LOCATION.Inside) return true;
  }
  for (const v of outerB) {
    if (bbA !== undefined && !pointInBbox(v, bbA)) continue;
    if (pointInPolygon(v, polyA) === POINT_LOCATION.Inside) return true;
  }
  // Edge pokes through a concave hole notch of the other piece: an outer edge of
  // one piece Proper-crosses a hole ring of the other. Such a crossing means the
  // edge passes from the other piece's hole (empty) into its solid (or vice
  // versa), so the solids overlap even though no vertex lands in the solid.
  if (outerRingCrossesHoleOf(outerA, polyB)) return true;
  if (outerRingCrossesHoleOf(outerB, polyA)) return true;
  return ringsBoundaryCoincidentSameSide(outerA, outerB);
}

/**
 * True iff any edge of `outer` Proper-crosses a hole ring (index >= 1) of `poly`.
 * A proper crossing of a hole boundary means `outer` passes through the notch/
 * mouth of that hole, transitioning between the hole's empty region and the
 * surrounding solid — the witness for the "piece pokes through a concave hole"
 * overlap that vertex-in-solid and outer-vs-outer tests structurally miss. A legal
 * enclave (outer nested wholly inside the hole) never crosses the hole boundary,
 * so this returns false for it.
 */
function outerRingCrossesHoleOf(outer: GeoRing, poly: GeoPolygon): boolean {
  for (let h = 1; h < poly.length; h += 1) {
    const hole = poly[h];
    if (hole === undefined) continue;
    if (anyProperCrossing(outer, hole)) return true;
  }
  return false;
}

/** True iff the multi-polygon satisfies every invariant. */
export function isMultiPolygonValid(mp: GeoMultiPolygon): boolean {
  return checkMultiPolygonInvariants(mp).length === 0;
}
