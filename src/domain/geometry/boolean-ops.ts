// U06 boolean-op wrappers — THE single window to `polygon-clipping` (spec §目的 /
// 注意点「ラッパが唯一の窓口」). Upper units MUST call union / difference /
// intersection here and never import `polygon-clipping` directly; this is the
// only module in the codebase that imports it, and the layer-direction lint plus
// upper-unit tests keep it that way.
//
// Every op runs the mandatory defense pipeline (R2), with no bypass path:
//   1. quantize all inputs onto the shared integer grid (./quantize),
//   2. call the library kernel,
//   3. re-check the result against domain invariants (./invariants),
//   4. on violation, return a discriminated *rejection* instead of the result.
//
// 教訓5.1 (集合演算は複数片を返す前提): the result is always a GeoMultiPolygon
// holding every piece the kernel returned — we never take only the first
// polygon/ring. An empty result (e.g. a difference that vanishes, or a
// non-overlapping intersection) is a successful empty multi-polygon, NOT a
// rejection (教訓5.18).

// `polygon-clipping`'s ESM build has ONLY a default export — an object carrying
// `.union` / `.difference` / `.intersection` / `.xor` — and ships NO named
// exports. Pulling the kernels in by name (`import { union } ...`) or reaching
// for them on a namespace import (`import * as pc` then `pc.union`) builds to a
// runtime `undefined` and triggers Rollup/Vite "X is not exported" warnings; the
// default import is the only shape that resolves at runtime. Under our
// esModuleInterop config TypeScript already types this synthesized default as the
// module namespace ({ union, difference, intersection, xor } with the correct
// signatures), so no extra typing or cast is needed.
import polygonClipping from 'polygon-clipping';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  checkMultiPolygonInvariants,
  type InvariantViolation,
} from './invariants';
import {
  ringHasZeroLengthEdge,
  ringIsCollinear,
  ringLiesWithinRing,
} from './predicates';
import { QUANTIZE_SCALE, quantizeMultiPolygon, quantizeRing, toCell } from './quantize';
import { restoreCutBoundary } from './restore-cut-boundary';
import {
  EMPTY_MULTI_POLYGON,
  type GeoMultiPolygon,
  type GeoRing,
} from './types';

export const BOOLEAN_OP = {
  Union: 'union',
  Difference: 'difference',
  Intersection: 'intersection',
} as const;

export type BooleanOp = (typeof BOOLEAN_OP)[keyof typeof BOOLEAN_OP];

export const BOOLEAN_OP_STATUS = {
  Ok: 'ok',
  Rejected: 'rejected',
} as const;

/**
 * Discriminated result of a boolean op (spec §実装方針「判別共用体」). Either the
 * full multi-polygon result (`ok`, possibly empty) or a `rejected` carrying the
 * invariant violations the defense layer found. No exceptions for the禁止条件
 * path — the caller handles rejection by type (FR-32 / FR-25 / 教訓5.26).
 */
export type BooleanOpResult =
  | { readonly status: typeof BOOLEAN_OP_STATUS.Ok; readonly result: GeoMultiPolygon }
  | {
      readonly status: typeof BOOLEAN_OP_STATUS.Rejected;
      readonly op: BooleanOp;
      readonly violations: readonly InvariantViolation[];
    };

/** True iff the op succeeded (narrow on this for the `result` field). */
export function isOk(
  r: BooleanOpResult,
): r is { status: typeof BOOLEAN_OP_STATUS.Ok; result: GeoMultiPolygon } {
  return r.status === BOOLEAN_OP_STATUS.Ok;
}

// --- library adapter (the ONLY place library tuple shapes appear) -----------

type LibPair = [number, number];
type LibRing = LibPair[];
type LibPolygon = LibRing[];
type LibMultiPolygon = LibPolygon[];

function multiPolygonToLib(mp: readonly WorldCoordinate[][][]): LibMultiPolygon {
  return mp.map((poly) => poly.map((ring) => ring.map((c) => [c.lon, c.lat] as LibPair)));
}

function libRingToRing(ring: LibRing): WorldCoordinate[] {
  const out: WorldCoordinate[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const pair = ring[i];
    if (pair === undefined) continue;
    const coord = createCoordinate(pair[0], pair[1]);
    // Drop polygon-clipping's repeated closing vertex (it returns first===last).
    const first = out[0];
    const isClosingDup =
      i === ring.length - 1 &&
      first !== undefined &&
      first.lon === coord.lon &&
      first.lat === coord.lat;
    if (isClosingDup) continue;
    out.push(coord);
  }
  return out;
}

function libMultiPolygonToGeo(mp: LibMultiPolygon): GeoMultiPolygon {
  // Every piece and every ring is converted — 片落とし禁止 (教訓5.1).
  return mp.map((poly) => poly.map((ring) => libRingToRing(ring)));
}

// --- the pipeline -----------------------------------------------------------

function runKernel(
  op: BooleanOp,
  subjectLib: LibMultiPolygon,
  clipLib: LibMultiPolygon,
): LibMultiPolygon {
  switch (op) {
    case BOOLEAN_OP.Union:
      return polygonClipping.union(subjectLib, clipLib);
    case BOOLEAN_OP.Difference:
      return polygonClipping.difference(subjectLib, clipLib);
    case BOOLEAN_OP.Intersection:
      return polygonClipping.intersection(subjectLib, clipLib);
    default: {
      // Exhaustiveness without importing assertNever's throw path into the happy
      // route; an unknown op is a programming error.
      const never: never = op;
      throw new Error(`Unknown boolean op: ${String(never)}`);
    }
  }
}

/**
 * Run one boolean op through the full defense pipeline. Internal; the three
 * named exports below are the public window. Quantization is unconditional —
 * there is no path to the kernel that skips it (acceptance criterion 2:
 * 量子化を迂回する経路が存在しない).
 */
function runBooleanOp(
  op: BooleanOp,
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  keepCutBoundary = false,
  clipBoundaryPoints?: readonly WorldCoordinate[],
): BooleanOpResult {
  // The WHOLE pipeline — input quantization, kernel call, AND output conversion —
  // runs inside one R2 try/catch. INPUT quantization is not safe to run outside it:
  // `quantizeCoordinate` re-mints each coordinate through `createCoordinate`, whose
  // finite + magnitude guards THROW on a pathological scalar (e.g. a corrupted
  // load carrying lon = 1e302, which the persistence schema's `.finite()` admits).
  // If that throw escaped here it would break the R2 "never throw, always a
  // discriminated rejection" contract — so it must be caught and mapped to a
  // rejection like every other degeneracy (病的入力の落とし穴 / 教訓5.26).
  return runKernelAndConvert(op, () => {
    // 1. Quantize (front half of R2 defense). Acceptance criterion 2: there is no
    // path to the kernel that skips quantization.
    const qSubject = quantizeMultiPolygon(subject);
    const qClip = quantizeMultiPolygon(clip);

    // The kernel rejects polygons with empty ring lists; an empty subject means an
    // empty result for every op except where the kernel would throw, so short-out.
    const subjectLib = multiPolygonToLib(qSubject).filter(
      (poly) => poly.length > 0 && poly[0]!.length > 0,
    );
    const clipLib = multiPolygonToLib(qClip).filter(
      (poly) => poly.length > 0 && poly[0]!.length > 0,
    );

    if (subjectLib.length === 0) {
      // Union with empty subject == clip; difference/intersection == empty.
      if (op === BOOLEAN_OP.Union) {
        // The kernel normalize call (normalizeUnion) and the lib->geo conversion
        // can both throw on degenerate clip input — the kernel itself can throw on
        // some degenerate ring lists, and conversion throws (RangeError) if the
        // kernel emits a non-finite vertex (createCoordinate's finite guard).
        return libMultiPolygonToGeo(normalizeUnion(clipLib));
      }
      return EMPTY_MULTI_POLYGON;
    }

    // 2. Kernel + 3/4 conversion: the kernel can throw on degenerate input, and
    // the lib->geo conversion can throw (RangeError) if the kernel emits a
    // non-finite vertex.
    const raw = libMultiPolygonToGeo(runKernel(op, subjectLib, clipLib));
    if (keepCutBoundary) return restoreCutBoundary(raw, qSubject, qClip);
    if (clipBoundaryPoints !== undefined && clipBoundaryPoints.length > 0) {
      // 引く側の境の元頂点のうち、呼び手が共有してよいと認めたものだけを戻す。
      // 連続の経度の枠へ載せた写しも、格子上で 360 度を法とする同じ鍵で読む。
      const turn = 360 * QUANTIZE_SCALE;
      const key = (p: WorldCoordinate): string =>
        `${String(((toCell(p.lon) % turn) + turn) % turn)},${String(toCell(p.lat))}`;
      const allowed = new Set(clipBoundaryPoints.map(key));
      return restoreCutBoundary(raw, qClip, qSubject, (p) => allowed.has(key(p)));
    }
    return raw;
  });
}

/**
 * Run a kernel-call-plus-conversion thunk inside the R2 try/catch and finalize.
 *
 * The entire critical section — calling the `polygon-clipping` kernel AND
 * converting its tuple output back to domain `GeoMultiPolygon` — runs inside one
 * try/catch. The kernel can throw on degenerate input (e.g. an outer ring with
 * an empty hole list), and the conversion can throw a `RangeError` from
 * `createCoordinate`'s finite guard when the kernel emits a NaN/±Infinity vertex
 * on degenerate geometry. Either throw is mapped to a discriminated rejection so
 * the defense layer never propagates an exception to the caller.
 */
function runKernelAndConvert(
  op: BooleanOp,
  produce: () => GeoMultiPolygon,
): BooleanOpResult {
  let geo: GeoMultiPolygon;
  try {
    geo = produce();
  } catch {
    // A kernel throw, or a non-finite vertex tripping createCoordinate's finite
    // guard, is treated as a rejection — never a silent empty success or an
    // escaping exception. The defense layer must surface it (R2).
    return {
      status: BOOLEAN_OP_STATUS.Rejected,
      op,
      violations: [],
    };
  }
  return finalizeOk(op, geo);
}

/**
 * Normalize a single (clip) multi-polygon through the kernel for the empty-subject
 * union branch. A single-argument `union(clip)` is the kernel's idempotent
 * normalize path; passing the same polygon twice (`union(clip, clip)`) only
 * inflates the sweep-line event count and memory for no behavioural gain, so we
 * call it with one argument (Codex perf指摘). An empty clip needs no kernel call.
 */
function normalizeUnion(clip: LibMultiPolygon): LibMultiPolygon {
  if (clip.length === 0) return [];
  return polygonClipping.union(clip);
}

/**
 * Drop rings that are collinear on the quantization grid from a kernel result
 * (B409). Such a ring bounds no area — the kernel emits one when e.g. an input
 * already carries an area-less piece, or re-quantization collapses a sliver
 * thinner than the grid onto one line — and keeping it would let an area-less
 * piece or hole reach a committed shape.
 *
 * Dropping, not rejecting, is the point: this exit also serves intermediate
 * arithmetic, area bookkeeping checks, overlap detection, and assembling an
 * upper region's shape from its children. Rejecting the whole op over one
 * area-less ring refused operations whose real result was clean (a parent
 * shape that could not be assembled blocked an unrelated affiliation change;
 * an intersection read as "no overlap" hid a real overlap). A collinear ring
 * is not land, so dropping it changes no area and leaves every one of those
 * answers as it was, while no committed answer keeps an area-less piece/hole.
 *
 * The drop is narrow so it cannot hide a different defect:
 *   - a ring with fewer than 3 vertices, or with a zero-length edge, is kept
 *     for the invariant check to name (TooFewVertices / ZeroLengthEdge);
 *   - a piece whose outer ring is collinear is dropped whole only when every
 *     hole is likewise area-less — an area-bearing hole inside a collapsed
 *     outer is a broken piece, kept so the check rejects it;
 *   - a collinear hole is dropped only when it lies within its outer ring
 *     (ringLiesWithinRing) — a stray hole outside the outer is kept so the
 *     check rejects it instead of the drop hiding it.
 */
function dropCollinearRings(mp: GeoMultiPolygon): GeoMultiPolygon {
  const out: GeoMultiPolygon[number][] = [];
  for (const poly of mp) {
    const outer = poly[0];
    if (outer === undefined) {
      out.push(poly); // MissingOuterRing is the check's to name.
      continue;
    }
    if (isDroppableCollinearRing(outer)) {
      if (poly.slice(1).every(isDroppableCollinearRing)) continue; // area-less piece
      out.push(poly);
      continue;
    }
    out.push(
      poly.filter(
        (ring, index) =>
          index === 0 || !isDroppableCollinearRing(ring) || !ringLiesWithinRing(outer, ring),
      ),
    );
  }
  return out;
}

/** A ring the exit may drop: collinear on the grid, with no other defect to name. */
function isDroppableCollinearRing(ring: GeoRing): boolean {
  return ring.length >= 3 && !ringHasZeroLengthEdge(ring) && ringIsCollinear(ring);
}

/**
 * Drop the tip of a fold-back no wider than one grid cell from every ring
 * (B408). When the carved face's edge lies almost on the prioritized face's
 * edge, the kernel result goes out along that edge and comes back within
 * ~half a cell of it: a spike bounding no area worth the name, which neither
 * the invariant check (adjacent edges count only when exactly collinear and
 * overlapping) nor the commit gate can see, and which a later cut through
 * the spike turns into a genuine self-crossing. Dropping the fold tip at
 * this exit — like the collinear rings above — changes the area by at most
 * (overlap length × 1 cell / 2), inside the rounding tolerance the callers'
 * area bookkeeping already allows, and covers every route that carves
 * through a boolean op (conflict resolution, merge, start-year edits).
 * Fold-backs made without a boolean op (vertex drags) are not covered.
 *
 * A vertex v with neighbours p and q is a droppable fold tip when both
 * neighbours lie on the same side of v (dot(p−v, q−v) > 0 — a vertex the
 * ring merely passes through on a straight line has dot < 0 and stays, so
 * boundary vertices restored by cutWithBoundary survive), the two edges
 * run in nearly the same direction (sin of the angle at v at most 0.01 —
 * a fold-back returns along its own line, while a genuine corner one cell
 * from a neighbour, such as a shared vertex next to a point drawn one
 * cell inside the shared edge, turns far more sharply and must stay: the
 * width test below alone cannot tell them apart, because any point one
 * cell from v lies within one cell of every line through v), and the
 * shorter of the two edges lies within one cell of the longer edge's
 * line, with its far end projecting onto the longer edge. A spike whose
 * overlap is under ~100 cells can turn more than this bound and stays;
 * it is short enough that the area and the later-cut risk stay negligible
 * next to dropping a real corner. A 3-vertex ring is left
 * alone: dropping its tip would leave 2 vertices and reject the whole op
 * over a sub-grid sliver, against the drop-don't-reject rule above.
 * Dropping one tip can expose another, so rescan until none is left;
 * each drop shrinks the ring, so this terminates.
 */
function dropSubGridFoldBacks(mp: GeoMultiPolygon): GeoMultiPolygon {
  return mp.map((poly) => poly.map(dropFoldBacksFromRing));
}

function dropFoldBacksFromRing(ring: GeoRing): GeoRing {
  let current: readonly WorldCoordinate[] = ring;
  while (current.length > 3) {
    const tip = current.findIndex((v, i) =>
      isSubGridFoldTip(
        current[(i + current.length - 1) % current.length]!,
        v,
        current[(i + 1) % current.length]!,
      ),
    );
    if (tip < 0) break;
    // quantizeRing also removes the duplicate a go-and-return spike
    // (p === q) leaves behind once its tip is gone.
    current = quantizeRing(current.filter((_, i) => i !== tip));
  }
  return current;
}

function isSubGridFoldTip(
  p: WorldCoordinate,
  v: WorldCoordinate,
  q: WorldCoordinate,
): boolean {
  // Grid-cell integers; differences reach ~7.2e9 cells, so cross products
  // overflow double precision — decide the borderline with BigInt, and let
  // a float pre-check skip the clear cases.
  const px = toCell(p.lon) - toCell(v.lon);
  const py = toCell(p.lat) - toCell(v.lat);
  const qx = toCell(q.lon) - toCell(v.lon);
  const qy = toCell(q.lat) - toCell(v.lat);
  if (px * qx + py * qy <= 0) return false; // neighbours on opposite sides: a pass-through
  // Nearly the same direction, not a corner (see above). Floats are fine:
  // only the ratio matters, and a borderline call either way drops or
  // keeps a sub-grid sliver.
  const sinAngle =
    Math.abs(px * qy - py * qx) / (Math.hypot(px, py) * Math.hypot(qx, qy));
  if (!(sinAngle <= 0.01)) return false;
  // The shorter edge's far end within 1 cell of the longer edge's line,
  // projecting onto that edge. Try both orientations; exactly one of the
  // projections can fall inside unless the edges are near-equal.
  return (
    endWithinOneCellOfEdge(px, py, qx, qy) || endWithinOneCellOfEdge(qx, qy, px, py)
  );
}

/** Is the end of edge (ex,ey) within 1 cell of edge (ax,ay)'s line, over its span? */
function endWithinOneCellOfEdge(ax: number, ay: number, ex: number, ey: number): boolean {
  const along = ax * ex + ay * ey; // projection of the end onto the edge, × |edge|
  const edgeLenSq = ax * ax + ay * ay;
  if (along <= 0 || along > edgeLenSq) return false;
  const cross = ax * ey - ay * ex; // perpendicular distance × |edge|, in cells
  // |cross| <= |edge|  ⇔  distance <= 1 cell. Floats are exact enough away
  // from the boundary; near it, redo in BigInt.
  const ratio = Math.abs(cross) / Math.sqrt(edgeLenSq);
  if (ratio < 0.5) return true;
  if (ratio > 2) return false;
  const bCross = BigInt(ax) * BigInt(ey) - BigInt(ay) * BigInt(ex);
  return bCross * bCross <= BigInt(ax) * BigInt(ax) + BigInt(ay) * BigInt(ay);
}

/**
 * 3 + 4: re-quantize the kernel output back onto the shared grid, drop
 * area-less collinear rings, then re-check invariants; ok or rejected.
 *
 * Re-quantization (Codex指摘) closes the single-truth-source hole: the kernel can
 * return non-grid coordinates (e.g. an oblique intersection point at
 * 0.8888888…), so without re-snapping the stored geometry would drift off the
 * grid and a later op (even `union(result, EMPTY)`) would change shared-vertex
 * identity and the result by op-history order. Snapping the output makes the
 * pipeline idempotent on the grid. A ring that collapses below 3 vertices after
 * re-snapping is a genuine degeneracy and is surfaced by the invariant check as a
 * rejection (TooFewVertices), not silently dropped.
 */
function finalizeOk(op: BooleanOp, raw: GeoMultiPolygon): BooleanOpResult {
  const result: GeoMultiPolygon = dropCollinearRings(
    dropSubGridFoldBacks(quantizeMultiPolygon(raw)),
  );
  const violations = checkMultiPolygonInvariants(result);
  if (violations.length > 0) {
    return { status: BOOLEAN_OP_STATUS.Rejected, op, violations };
  }
  return { status: BOOLEAN_OP_STATUS.Ok, result };
}

// --- public window ----------------------------------------------------------

/** Boolean union (A ∪ B). Returns all pieces (教訓5.1). */
export function union(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Union, a, b);
}

/** Boolean difference (A \ B). May split into multiple pieces — all are returned. */
export function difference(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b);
}

/** 削りで生まれる境に、引く面の元の一直線上の頂点を未丸めの交点から照合して戻す（B311）。 */
export function differenceWithClipBoundary(
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
  allowed: readonly WorldCoordinate[],
): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b, false, allowed);
}


/** Boolean intersection (A ∩ B). May yield multiple disjoint pieces — all returned. */
export function intersection(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Intersection, a, b);
}

/** 閉じた刃で使う 2 片。境界の元頂点を戻してから通常の量子化・検査を通す。 */
export function cutWithBoundary(
  subject: GeoMultiPolygon, clip: GeoMultiPolygon,
): readonly [BooleanOpResult, BooleanOpResult] {
  return [
    runBooleanOp(BOOLEAN_OP.Intersection, subject, clip, true),
    runBooleanOp(BOOLEAN_OP.Difference, subject, clip, true),
  ];
}

/**
 * Convenience constructor: wrap a single outer ring (no holes) into a
 * multi-polygon, so callers can build op inputs from raw rings through the
 * factory rather than hand-nesting arrays (lesson 5.39).
 */
export function multiPolygonFromRing(ring: GeoRing): GeoMultiPolygon {
  return [[ring]];
}

/** Convenience: wrap an outer ring plus hole rings into a single-piece multi-polygon. */
export function multiPolygonFromPolygon(outer: GeoRing, ...holes: GeoRing[]): GeoMultiPolygon {
  return [[outer, ...holes]];
}
