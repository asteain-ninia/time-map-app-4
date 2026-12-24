// U10 terminal-pair exclusion detection (FR-26 / FR-27, domain layer, pure).
//
// The map-wide rule: TERMINAL features (those that own a shape and have no
// sub-regions) must never overlap with positive area; boundary contact (shared
// edge / shared vertex / zero-area touch) is NOT an overlap (FR-26). Aggregate
// features carry no exclusion constraint and are never indexed nor tested
// (FR-27 / 教訓5.25) — this function only ever receives terminal shapes, so the
// "exclude aggregates" rule is enforced at the type boundary: an aggregate
// simply is not in the input list.
//
// Single source of truth (教訓5.30): "positive-area overlap vs boundary contact"
// is decided by U06's boolean `settledIntersection` (the same defense-pipeline kernel
// that every other unit shares, re-settled when grid rounding breaks the result),
// NOT by a second predicate implemented here. An intersection that is a non-empty
// multi-polygon = overlap; an empty result (disjoint, or edge/vertex touch which has zero area) = no overlap.
//
// World seam (技術方針 R3 / spec §世界端ラップ対応): longitude is a continuous
// scalar. Two terminals stored near the +180 / −180 ends can be neighbours on
// the map; to catch that we generate ±360° replicas of each shape via U05's
// `worldWrapReplicas` and index/test the replicas too, while never reporting a
// shape as overlapping its own replica (a replica is the same feature one world
// turn away).
//
// Candidate narrowing (NFR 5.1 / 5.2): each terminal's bbox is queried against
// the R-tree, so only near neighbours run the (costly) geometric predicate —
// the O(n²) all-pairs scan is avoided. Pairs are reported once, normalised to
// (min id, max id) order, never double-counted (spec §注意点「ペアの二重計上」).

import type { WorldCoordinate } from '../coordinate';
import type { FeatureId } from '../ids';
import { idToString } from '../ids';
import { alignMultiPolygon, LONGITUDE_PERIOD, worldWrapReplicas, type WrapReplica } from '../geo/seam';
import { isOk, overlapIsBelowGrid, settledIntersection } from '../geometry/boolean-ops';
import { pointInPolygon, POINT_LOCATION } from '../geometry/index';
import {
  EMPTY_MULTI_POLYGON,
  isMultiPolygonEmpty,
  type GeoMultiPolygon,
  type GeoRing,
} from '../geometry/types';
import { multiPolygonBBox, bboxesIntersect, type BBox } from './bbox';
import { SpatialIndex, type IndexEntry } from './rtree';

/** A terminal feature reduced to the only things exclusion checking needs. */
export interface TerminalShape {
  readonly id: FeatureId;
  /** The terminal's evaluated shape (continuous-longitude rings, U05). */
  readonly shape: GeoMultiPolygon;
}

/** One detected overlap: the unordered id pair plus the overlap area itself. */
export interface OverlapPair {
  readonly a: FeatureId;
  readonly b: FeatureId;
  /**
   * The intersection area (every piece — a single overlap may split into
   * several disjoint pieces, 教訓5.1; we keep them all). Always non-empty for a
   * reported pair.
   */
  readonly overlap: GeoMultiPolygon;
  /**
   * 重なりが、全部の所が座標の目盛りより細い片だけ（`geometry/boolean-ops.ts` の `overlapIsBelowGrid`。B457 の残り）。
   * 座標は目盛りより細かく表せないので、こういう重なりは、どちらの面を削っても丸めで残ることがある。
   *
   * 検出はこの重なりも返す。削れば消える形が多いので、重なりの解決は、残っているあいだ削り続ける。数えない所が
   * この印で見分ける:
   *   - 確定の手続き（`consistency/orchestrator.ts`）: 上限まで削って残っても確定を断らない。
   *   - 読み込みの検査（`persistence/consistency.ts`）: 開いた書類の重なりとして挙げない。
   *   - 形を変えない編集の確定の検査（`ui/consistency-overlap-detector.ts` の `detectAllOverlaps`）: 前から在る
   *     重なりとして聞かない。
   *   - 読み込みの修復の差し引き（`ui/file-ops/repair-overlap-subtract.ts`）: 削った後に残っていても断らない。
   * 目盛りより太い所が 1 か所でもあれば付かない。幅 1 目盛りの細長い重なりも、長い細片の端に付いた小さな土地も、
   * 重なりと数える。
   */
  readonly belowGrid?: true;
}

/**
 * A geometric-predicate counter. The exclusion run threads one through so tests
 * can prove the candidate narrowing kept predicate calls to O(n)-ish rather
 * than N(N-1)/2 (受け入れ基準3 / 5; 退行を計測で検出する, 教訓1.7).
 */
export interface PredicateCounter {
  count: number;
}

export interface DetectOptions {
  /**
   * The ±360° turn offsets used for seam replication. Default {-1, 0, +1}
   * (west / identity / east) covers neighbours across either seam. Passing
   * just {0} disables seam handling (used by tests to isolate behaviour).
   */
  readonly seamTurns?: readonly number[];
  /** Optional predicate-call counter (for the narrowing / benchmark tests). */
  readonly counter?: PredicateCounter;
  /**
   * これらの地物のどれかを含む組だけを調べる。形の変わった面がこの集合なら、他の組の重なりは
   * 変わらないので調べなくてよい（実データの全組は 1 回 1 秒かかる）。空の集合なら何も調べない。
   */
  readonly onlyInvolving?: ReadonlySet<FeatureId>;
  /** 偽を返す組は調べない。`a`・`b` は返す組（{@link OverlapPair}）と同じ並び。 */
  readonly onlyPair?: (a: FeatureId, b: FeatureId) => boolean;
  /** 前に調べた組の積の覚え（{@link createOverlapRecall}）。同じ座標の組は集合演算を呼び直さない。 */
  readonly recall?: OverlapRecall;
}

/**
 * 組ごとの、最後に計算した積の覚え。年の切れ目を続けて調べる 1 回の検出のあいだだけ持つ（同じ面の名前だけが違う記録や、
 * 確定済みと結果の同じ形は、別のオブジェクトでも座標が同じ）。積は 2 つの形の座標だけで決まるので、輪の並びと座標が
 * 全部同じなら前の積がそのまま答えになる。
 */
export interface OverlapRecall {
  readonly last: Map<string, RecalledOverlap>;
}

interface RecalledOverlap {
  readonly a: GeoMultiPolygon;
  readonly b: GeoMultiPolygon;
  readonly piece: GeoMultiPolygon | undefined;
  /** `piece` が座標の目盛りより細い片だけか（{@link OverlapPair.belowGrid}）。 */
  readonly belowGrid: boolean;
}

export function createOverlapRecall(): OverlapRecall {
  return { last: new Map() };
}

function sameGeometry(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  if (a === b) return true;
  return (
    a.length === b.length &&
    a.every((poly, i) => {
      const otherPoly = b[i]!;
      return (
        poly.length === otherPoly.length &&
        poly.every((ring, j) => {
          const otherRing = otherPoly[j]!;
          return (
            ring.length === otherRing.length &&
            ring.every((c, k) => {
              const d = otherRing[k]!;
              return c === d || (Object.is(c.lon, d.lon) && Object.is(c.lat, d.lat));
            })
          );
        })
      );
    })
  );
}

const DEFAULT_SEAM_TURNS: readonly number[] = [-1, 0, 1];

/**
 * Make a terminal's shape SEAM-CONTINUOUS before it is indexed / tested (M6 root
 * fix). The shapes arrive from U08's `resolveLeafShape`, which returns RAW stored
 * representatives with zero seam handling — so a single leaf whose territory
 * straddles the seam can be stored folded (e.g. a ring `[179, −179, …]`). Read
 * verbatim, its bbox spans the WRONG way round the world (~358° instead of ~2°),
 * which both (1) blows up candidate narrowing to all-pairs (NFR 5.1/5.2 退行) and
 * (2) feeds polygon-clipping a backwards ring, producing phantom overlaps /
 * missed real ones. `replicateShape` only shifts whole rings by ±360°, so it can
 * never repair an intra-ring 179→−179 jump.
 *
 * `alignMultiPolygon` is the SINGLE seam-continuity source (audit root cause A/B):
 * it unwraps each ring across its closing edge AND anchors every ring (outer +
 * holes + enclaves) onto one common branch, so a folded seam ring becomes its
 * true ~2°-wide continuous self and a hole on the opposite seam side does not land
 * a world-turn away. For an already-continuous single-branch shape this is the
 * identity. Pure; the input is never mutated.
 *
 * 形のオブジェクトごとに 1 回だけ作って覚える。形は書き換えない値で、末端の形の覚え（`TerminalShapeCache`）が
 * 触っていない面へ同じオブジェクトを返すので、後の年の切れ目を続けて調べるときに、動いていない面をそろえ直さない。
 * 鍵は弱い参照なので、形を引くものが無くなれば覚えも回収される。返す値は読むだけ。
 */
export function seamContinuousShape(shape: GeoMultiPolygon): SeamContinuousShape {
  const known = continuousShapes.get(shape);
  if (known !== undefined) return known;
  const aligned = alignMultiPolygon(shape) as GeoMultiPolygon;
  const made: SeamContinuousShape = { shape: aligned, bbox: multiPolygonBBox(aligned) };
  continuousShapes.set(shape, made);
  return made;
}

/** 連続の経度に開いた形と、それを囲む矩形（頂点が 1 つも無い形なら undefined）。 */
export interface SeamContinuousShape {
  readonly shape: GeoMultiPolygon;
  readonly bbox: BBox | undefined;
}

const continuousShapes = new WeakMap<GeoMultiPolygon, SeamContinuousShape>();

/** Shift every ring of a multi-polygon by `turns` world turns (via U05 per ring). */
function replicateShape(shape: GeoMultiPolygon, turns: number): GeoMultiPolygon {
  return shape.map((poly) =>
    poly.map((ring) => {
      // worldWrapReplicas over a single turn returns exactly one replica; we use
      // U05 so the ±360° offset lives in one place (单一真实源), never re-derived.
      const replicas: WrapReplica[] = worldWrapReplicas(ring, [turns]);
      const replica = replicas[0];
      return (replica?.ring ?? ring) as GeoRing;
    }),
  );
}

/** A candidate placement of a terminal: its (possibly seam-shifted) shape + bbox. */
interface Placement {
  readonly id: FeatureId;
  readonly turns: number;
  /** The unshifted seam-continuous shape. */
  readonly base: GeoMultiPolygon;
  readonly bbox: BBox;
  /** `base` moved by `turns`, built by {@link placedShape} when a candidate first needs it. */
  shape: GeoMultiPolygon | undefined;
}

function placedShape(p: Placement): GeoMultiPolygon {
  p.shape ??= replicateShape(p.base, p.turns);
  return p.shape;
}

/**
 * The bbox of {@link replicateShape}`(shape, turns)` without building the replica. Bit-identical to
 * folding the replica's coordinates: adding one constant and rounding never reverses an order, so the
 * smallest / largest longitude stays the smallest / largest after the shift.
 */
function shiftedBBox(box: BBox, turns: number): BBox {
  const delta = turns * LONGITUDE_PERIOD;
  return { minX: box.minX + delta, minY: box.minY, maxX: box.maxX + delta, maxY: box.maxY };
}

// --- candidate early-reject: does a placement REACH the shared overlap box? ----
//
// The R-tree + `bboxesIntersect` pre-filter already discards pairs whose whole-shape
// bboxes are disjoint, but a WIDE shape's bbox (a sprawling multi-island country, a
// shape spanning a hemisphere) still intersects the bbox of many features its actual
// geometry never comes near — a small feature sitting in the CONCAVE notch of a big
// one, or anywhere inside its bbox but far from every edge. Each such pair otherwise
// pays a full `polygon-clipping` intersection that returns empty (real-data load
// benchmark: ~1/3 of the bbox-candidate pairs, and HALF the clipping time, were
// exactly these). This cheap linear test skips them BEFORE the kernel (task 手順3(b)).
//
// SOUNDNESS (the output must be byte-for-byte unchanged — 完全不変): A∩B lies wholly
// inside R = bbox(A) ∩ bbox(B), because A∩B ⊆ A ⊆ bbox(A) and A∩B ⊆ B ⊆ bbox(B). So
// A∩B ⊆ A∩R and A∩B ⊆ B∩R: if EITHER side does not reach R at all, A∩B is provably
// empty and the clipping call is skipped. The test can therefore only skip pairs the
// kernel would report empty — never a real overlap — so the pair set AND the
// accumulated overlap geometry are identical to the un-narrowed run (the naive
// reference in overlap.test.ts pins this as a property, seams on). It is applied only
// to the indexed detector; the naive reference stays exhaustive so the equality holds.
//
// `reaches R` is itself a conservative over-approximation of "P ∩ R ≠ ∅":
//   (1) any EDGE of P whose bbox meets R — covers every case where P's boundary
//       enters R (a vertex of P in R, or an edge passing through R); AND
//   (2) R wholly inside P (P's interior covers R with NO boundary of P inside R) —
//       caught by one corner of R lying inside an outer ring of P.
// Returning `true` too readily merely forgoes a skip (still correct); a false `false`
// would drop a detection, which (1)+(2) provably never do. Holes are ignored in (2)
// (a corner falling in a hole only makes us KEEP the pair — a safe over-approx).

/** Intersection rectangle of two bboxes KNOWN to intersect (may be degenerate to a
 * line/point when they only touch). Precondition: `bboxesIntersect(a, b)`. */
function bboxOverlapRect(a: BBox, b: BBox): BBox {
  return {
    minX: Math.max(a.minX, b.minX),
    minY: Math.max(a.minY, b.minY),
    maxX: Math.min(a.maxX, b.maxX),
    maxY: Math.min(a.maxY, b.maxY),
  };
}

/** True iff segment [p→q]'s axis-aligned bbox meets rect `r` (inclusive) — a
 * conservative superset of "the edge intersects r": an edge that truly enters r
 * always passes, so relying on it can never drop a real overlap. */
function edgeBoxMeetsRect(p: WorldCoordinate, q: WorldCoordinate, r: BBox): boolean {
  const minLon = p.lon < q.lon ? p.lon : q.lon;
  const maxLon = p.lon < q.lon ? q.lon : p.lon;
  if (minLon > r.maxX || maxLon < r.minX) return false;
  const minLat = p.lat < q.lat ? p.lat : q.lat;
  const maxLat = p.lat < q.lat ? q.lat : p.lat;
  return minLat <= r.maxY && maxLat >= r.minY;
}

/** True iff shape `mp` MAY intersect rectangle `r` — the sound `reaches R` test
 * documented above. One linear pass over every ring's edges, plus (only when no edge
 * reaches r) a single point-in-outer-ring probe for the R-wholly-inside-P case. */
function shapeReachesRect(mp: GeoMultiPolygon, r: BBox): boolean {
  for (const poly of mp) {
    for (const ring of poly) {
      const n = ring.length;
      for (let i = 0; i < n; i += 1) {
        const p = ring[i];
        const q = ring[(i + 1) % n];
        if (p === undefined || q === undefined) continue;
        if (edgeBoxMeetsRect(p, q, r)) return true;
      }
    }
  }
  // No boundary of P enters R, so P∩R is nonempty only if R sits wholly inside P.
  // One corner of R against each piece's OUTER ring settles that (pointInPolygon is
  // the single point-in-polygon truth source — 教訓5.30; holes omitted = safe
  // over-approx). Anything but a strict `outside` keeps the pair.
  const corner: WorldCoordinate = { lon: r.minX, lat: r.minY };
  for (const poly of mp) {
    const outer = poly[0];
    if (outer !== undefined && pointInPolygon(corner, [outer]) !== POINT_LOCATION.Outside) {
      return true;
    }
  }
  return false;
}

/**
 * Detect every positive-area overlap among the given TERMINAL shapes, using the
 * R-tree to narrow candidates and U05 replicas to catch seam-crossing pairs.
 *
 * Pure: same input → same output, no mutation of the inputs. The returned pairs
 * are unique (normalised id order) and each carries the full overlap area.
 */
export function detectTerminalOverlaps(
  terminals: readonly TerminalShape[],
  options: DetectOptions = {},
): OverlapPair[] {
  const steps = detectTerminalOverlapSteps(terminals, options);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

/**
 * {@link detectTerminalOverlaps} を、集合演算 1 回ごとに区切って進める形。大きな面では 1 つの切れ目だけで画面が
 * 止まって見えるので、確定の手続きはこの区切りで画面へ譲る。
 */
export function* detectTerminalOverlapSteps(
  terminals: readonly TerminalShape[],
  options: DetectOptions = {},
): Generator<void, OverlapPair[], void> {
  const seamTurns = options.seamTurns ?? DEFAULT_SEAM_TURNS;
  const counter = options.counter;
  const onlyInvolving = options.onlyInvolving;

  // 1. Build placements: the identity (turns 0) plus a seam replica per turn for
  //    shapes that have any extent. Replicas at turn 0 duplicate the identity, so
  //    we only add non-zero turns as extra placements.
  const placements: Placement[] = [];
  for (const t of terminals) {
    // Seam-continuous the raw representative shape FIRST (M6): the bbox and every
    // ±360° replica are then derived from a ring that never folds backwards.
    const { shape, bbox } = seamContinuousShape(t.shape);
    if (bbox === undefined) continue; // empty shape: cannot overlap anything.
    placements.push({ id: t.id, turns: 0, base: shape, bbox, shape });
    for (const turns of seamTurns) {
      if (turns === 0) continue;
      placements.push({ id: t.id, turns, base: shape, bbox: shiftedBBox(bbox, turns), shape: undefined });
    }
  }

  // 2. Index every placement (identity + replicas) so a query rectangle can find
  //    seam-shifted neighbours too.
  const index = new SpatialIndex<number>();
  const entries: IndexEntry<number>[] = placements.map((p, i) => ({
    ref: i,
    minX: p.bbox.minX,
    minY: p.bbox.minY,
    maxX: p.bbox.maxX,
    maxY: p.bbox.maxY,
  }));
  index.bulkLoad(entries);

  // 3. For each identity placement, query its bbox and test only candidates.
  //    We anchor queries on the CANONICAL-side identity placement (turns 0, and
  //    a.id is the smaller id of the pair) so each unordered pair is reached from
  //    exactly one direction; the candidate may be ANY placement (identity or
  //    replica) of the *other* feature.
  //
  //    Anchoring on the canonical side matters for two reasons:
  //    - It is the SAME test family the naïve reference runs (A-identity against
  //      every ±360° turn of B), so the indexed and naïve overlap geometries agree
  //      piece-for-piece (narrowing-correctness invariant). A-identity∩B+1 is the
  //      same intersection as A−1∩B-identity one turn over, so testing A-identity
  //      against every B turn captures the whole pair without anchoring A's
  //      replicas too.
  //    - It prevents DOUBLE counting: A-identity∩B-identity and B-identity∩
  //      A-identity are the same geometric piece; anchoring on only the smaller id
  //      records it once.
  //
  //    A given unordered pair (A,B) can be reachable through MULTIPLE placements
  //    of B — B's identity AND B's ±360° replica — when A is wide enough to span
  //    both world turns. We must NOT short-circuit on "pair already seen" and keep
  //    only the first piece: that drops the other seam turn's overlap (片落とし禁止,
  //    教訓5.1). Instead we ACCUMULATE every non-empty intersection piece across
  //    all placements of the same pair, mirroring the naïve accumulation, and emit
  //    each pair once with the full overlap area (受け入れ基準3「取りこぼさない」).
  const accumulated = new Map<string, OverlapPair>();
  for (const a of placements) {
    if (a.turns !== 0) continue; // anchor on identity placements only.
    const aKey = idToString(a.id);
    const candidates = index.search(a.bbox);
    for (const cand of candidates) {
      const b = placements[cand.ref];
      if (b === undefined) continue;
      // Skip self (same feature id): a feature never overlaps itself, and its own
      // ±360° replica is the same feature one turn away (排他検証から自己複製を除外).
      if (b.id === a.id) continue;
      // Canonical direction only: process each unordered pair from its smaller-id
      // anchor (mirrors the naïve i<j ordering; avoids counting A∩B twice and
      // matches the naïve test family A-identity × B-turns).
      if (aKey > idToString(b.id)) continue;
      if (onlyInvolving !== undefined && !onlyInvolving.has(a.id) && !onlyInvolving.has(b.id)) {
        continue;
      }
      if (options.onlyPair?.(a.id, b.id) === false) continue;
      // Cheap reject: bbox must actually intersect (search is inclusive).
      if (!bboxesIntersect(a.bbox, b.bbox)) continue;

      // Sound early-reject BEFORE the costly polygon-clipping kernel: A∩B ⊆ the shared
      // overlap box, so if either side does not reach that box the intersection is
      // provably empty (see shapeReachesRect). Skipping such a pair cannot change the
      // detector's output — only avoid an empty-result kernel call (完全不変).
      const overlapBox = bboxOverlapRect(a.bbox, b.bbox);
      // B227: 共通部分を囲む矩形が線か点なら、積に正の面積は無い。目盛りによるしきい値は設けず、
      // 幅も高さも正なら、どんなに細くても従来どおり U06 に判断を任せる。
      if (overlapBox.minX >= overlapBox.maxX || overlapBox.minY >= overlapBox.maxY) continue;
      const aShape = placedShape(a);
      const bShape = placedShape(b);
      if (!shapeReachesRect(aShape, overlapBox) || !shapeReachesRect(bShape, overlapBox)) {
        continue;
      }

      const recalled = options.recall?.last.get(placementKey(a, b));
      let piece: GeoMultiPolygon | undefined;
      let belowGrid: boolean;
      if (recalled !== undefined && sameGeometry(recalled.a, aShape) && sameGeometry(recalled.b, bShape)) {
        ({ piece, belowGrid } = recalled);
      } else {
        yield;
        if (counter !== undefined) counter.count += 1;
        piece = overlapArea(aShape, bShape);
        belowGrid = piece !== undefined && overlapIsBelowGrid(aShape, bShape, piece);
        options.recall?.last.set(placementKey(a, b), { a: aShape, b: bShape, piece, belowGrid });
      }
      if (piece === undefined) continue; // boundary contact / disjoint: not overlap.

      // Accumulate this placement's piece into the pair's running overlap. Each
      // distinct B placement (identity / replica) contributes its own geometry;
      // none is dropped (full overlap area per 受け入れ基準3).
      const key = pairKey(a.id, b.id);
      const prior = accumulated.get(key);
      accumulated.set(
        key,
        prior === undefined
          ? makePair(a.id, b.id, piece, belowGrid)
          : makePair(prior.a, prior.b, [...prior.overlap, ...piece], prior.belowGrid === true && belowGrid),
      );
    }
  }

  return [...accumulated.values()];
}

/**
 * The positive-area intersection of two shapes, or undefined when they do not
 * overlap (disjoint, or only touch at edges/vertices → zero area).
 *
 * `intersection` でなく `settledIntersection` を呼ぶ（B457）。`intersection` は、交点を目盛りへ丸めた形が検査に
 * 落ちると断る。断りを「重ならない」と読むと、100 平方度を超える重なりでも、横に目盛り以下の細片が出るだけで
 * 見逃す。`settledIntersection` も断りうるのは、数でない座標、組み直しの上限まで収まらない形、原点を替えても
 * カーネルが例外を投げる形（`intersection` が断る乱数の 10,936 組では、どれも 0 件）。
 */
function overlapArea(a: GeoMultiPolygon, b: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const res = settledIntersection(a, b);
  if (!isOk(res)) return undefined;
  if (isMultiPolygonEmpty(res.result)) return undefined;
  return res.result;
}

/**
 * Stable unordered-pair key: smaller id string first (normalised order).
 *
 * 先の id の長さを前に付ける（B137 の審査）。id は任意の文字列を許す（区切りの NUL も入りうる）
 * ので、区切りでつなぐだけだと ('a', 'b\u0000c') と ('a\u0000b', 'c') が同じ鍵になり、後の組が
 * 先の組に混ざって消えた。長さがあれば 2 つの id の境目は 1 通りに決まる。区切りの NUL は
 * 読みやすさのためだけに残す（`\u0000` のエスケープで書き、ソースをテキストのままにする）。
 */
function pairKey(x: FeatureId, y: FeatureId): string {
  const sx = idToString(x);
  const sy = idToString(y);
  const [lo, hi] = sx <= sy ? [sx, sy] : [sy, sx];
  return `${String(lo.length)}:${lo}\u0000${hi}`;
}

/** 組と、相手をずらした周の数（写しごとに積が違う）。 */
function placementKey(a: Placement, b: Placement): string {
  return `${String(b.turns)}:${pairKey(a.id, b.id)}`;
}

/** Build a pair in normalised (min id, max id) order. */
function makePair(x: FeatureId, y: FeatureId, overlap: GeoMultiPolygon, belowGrid: boolean): OverlapPair {
  const sx = idToString(x);
  const sy = idToString(y);
  const [a, b] = sx <= sy ? [x, y] : [y, x];
  return { a, b, overlap, ...(belowGrid ? { belowGrid: true as const } : {}) };
}

// --- reference implementation (for narrowing-correctness tests) -------------

/**
 * Naïve all-pairs reference detector: tests every unordered pair with the same
 * U06 predicate and seam replication, with NO spatial index. Used by tests to
 * prove the indexed `detectTerminalOverlaps` returns the SAME set (受け入れ基準3:
 * 絞りが取りこぼさない) and to benchmark the predicate-call advantage (基準5).
 */
export function detectTerminalOverlapsNaive(
  terminals: readonly TerminalShape[],
  options: DetectOptions = {},
): OverlapPair[] {
  const seamTurns = options.seamTurns ?? DEFAULT_SEAM_TURNS;
  const counter = options.counter;
  const reported = new Map<string, OverlapPair>();

  for (let i = 0; i < terminals.length; i += 1) {
    const a = terminals[i];
    if (a === undefined) continue;
    // Same seam-continuity normalization as the indexed detector (M6) so the two
    // detectors test identical geometry (narrowing-correctness invariant).
    const { shape: aShape, bbox: aBox } = seamContinuousShape(a.shape);
    if (aBox === undefined) continue;
    for (let j = i + 1; j < terminals.length; j += 1) {
      const b = terminals[j];
      if (b === undefined) continue;
      const { shape: bShape, bbox: bBox } = seamContinuousShape(b.shape);
      if (bBox === undefined) continue;
      if (a.id === b.id) continue;

      // Test the identity A against every ±360° replica of B (and identity).
      let overlap: GeoMultiPolygon = EMPTY_MULTI_POLYGON;
      let belowGrid = true;
      for (const turns of seamTurns) {
        const shiftedB = turns === 0 ? bShape : replicateShape(bShape, turns);
        if (counter !== undefined) counter.count += 1;
        const piece = overlapArea(aShape, shiftedB);
        if (piece !== undefined) {
          // Accumulate all pieces across replicas (片落とし禁止, 教訓5.1).
          overlap = [...overlap, ...piece];
          belowGrid &&= overlapIsBelowGrid(aShape, shiftedB, piece);
        }
      }
      if (!isMultiPolygonEmpty(overlap)) {
        reported.set(pairKey(a.id, b.id), makePair(a.id, b.id, overlap, belowGrid));
      }
    }
  }
  return [...reported.values()];
}
