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
//   - no ring is collinear on the quantization grid (it bounds no area; B409),
//   - no ring self-intersects,
//   - the territory→hole ring hierarchy is coherent: each polygon piece's hole
//     rings lie inside its outer ring (the result is a flat list of outer+holes
//     per piece; we verify holes are actually contained, not stray rings).
//
// Pure: no mutation, no side effects.

import { ringHasZeroLengthEdge, ringIsCollinear, ringSelfIntersects } from './predicates';
import {
  cellRingStrictlyContains,
  landsOverlap,
  toCellPolygon,
  type CellBox,
  type CellPolygon,
} from './ring-relation';
import type { GeoMultiPolygon, GeoRing } from './types';

export const INVARIANT_VIOLATION = {
  /** A ring has fewer than 3 vertices (cannot bound an area). */
  TooFewVertices: 'too-few-vertices',
  /** A ring has a zero-length edge after quantization. */
  ZeroLengthEdge: 'zero-length-edge',
  /**
   * Every vertex of a ring lies on one straight line on the quantization grid,
   * so the ring bounds no area (B409). Named apart from SelfIntersection: the
   * float coordinates of grid-collinear points sit slightly off the line, so
   * the float self-intersection scan passes them, and where it does catch a
   * collinear ring "self-intersecting" misleads — the ring has no area.
   * The boolean-op exit drops such rings before this check (./boolean-ops);
   * this kind is what a direct caller of the check (e.g. split restoration)
   * is told.
   */
  CollinearRing: 'collinear-ring',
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
  // Collinear before self-intersection (B409): a collinear ring folds back on
  // itself, so the self-intersection scan would also claim it where the float
  // coordinates happen to be exactly on the line — but "no area" is the truth
  // to report, and grid-collinear points are slightly off the line in float,
  // so without this the ring passed as a valid piece/hole.
  if (ringIsCollinear(ring)) return INVARIANT_VIOLATION.CollinearRing;
  if (ringSelfIntersects(ring)) return INVARIANT_VIOLATION.SelfIntersection;
  return undefined;
}

/** 2 つの範囲が面積を共有するか（縁で触れるだけなら共有しない。土地も重ならない）。 */
function boxesShareArea(a: CellBox, b: CellBox): boolean {
  return a.west < b.east && b.west < a.east && a.south < b.north && b.south < a.north;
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
  // 輪どうしの関係は保存の格子の整数で比べる（./ring-relation）。比べる相手が居るときだけ直す。
  const cellPolygons = mp.map((poly) => (mp.length > 1 || poly.length > 1 ? toCellPolygon(poly) : []));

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
        const hole = cellPolygons[p]?.[r];
        const outerCells = cellPolygons[p]?.[0];
        if (hole === undefined || outerCells === undefined || statuses[r] !== undefined) continue;
        if (!cellRingStrictlyContains(outerCells, hole)) {
          violations.push({
            kind: INVARIANT_VIOLATION.HoleNotContained,
            polygonIndex: p,
            ringIndex: r,
          });
        }
      }
    }

    // Holes within this piece must not overlap each other (disjoint-hole契约).
    checkHolesDisjoint(cellPolygons[p] ?? [], p, statuses, violations);
  }

  // Distinct polygon pieces must have disjoint interiors (disjoint-piece契约).
  checkPiecesDisjoint(cellPolygons, ringStatus, violations);

  return violations;
}

/** Flag any two holes of one polygon whose interiors overlap. bbox-prefiltered. */
function checkHolesDisjoint(
  poly: CellPolygon,
  polygonIndex: number,
  statuses: (InvariantViolationKind | undefined)[],
  violations: InvariantViolation[],
): void {
  for (let r = 1; r < poly.length; r += 1) {
    const hole = poly[r];
    if (hole === undefined || statuses[r] !== undefined) continue;
    const bb = hole.box;
    if (bb === undefined) continue;
    for (let s = r + 1; s < poly.length; s += 1) {
      const other = poly[s];
      if (other === undefined || statuses[s] !== undefined) continue;
      if (other.box === undefined || !boxesShareArea(bb, other.box)) continue;
      if (landsOverlap([hole], [other])) {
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
 * prefiltered on the outer rings. {@link landsOverlap} is hole-aware, so a legal
 * ENCLAVE — a piece whose outer ring is nested inside a HOLE of another piece
 * (飛び地; see types.ts) — is not flagged.
 */
function checkPiecesDisjoint(
  mp: readonly CellPolygon[],
  ringStatus: (InvariantViolationKind | undefined)[][],
  violations: InvariantViolation[],
): void {
  // Precompute, once, the pieces with a well-formed outer ring + its bbox.
  const pieces: { index: number; poly: CellPolygon; box: CellBox }[] = [];
  for (let p = 0; p < mp.length; p += 1) {
    const poly = mp[p];
    const box = poly?.[0]?.box;
    if (poly === undefined || box === undefined || ringStatus[p]?.[0] !== undefined) continue;
    pieces.push({ index: p, poly, box });
  }
  for (let i = 0; i < pieces.length; i += 1) {
    const a = pieces[i]!;
    for (let j = i + 1; j < pieces.length; j += 1) {
      const b = pieces[j]!;
      if (!boxesShareArea(a.box, b.box)) continue;
      if (landsOverlap(a.poly, b.poly)) {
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

/** True iff the multi-polygon satisfies every invariant. */
export function isMultiPolygonValid(mp: GeoMultiPolygon): boolean {
  return checkMultiPolygonInvariants(mp).length === 0;
}
