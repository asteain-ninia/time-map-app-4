// Periodic-seam (±360°) ring continuation, inverse normalization and world-wrap
// replication (U05; tech policy R3, FR-07 / FR-12).
//
// This is the domain's single source of truth for treating *rings* (closed
// vertex sequences) across the longitude seam, so that downstream consumers
// (geometric predicates, boolean ops, exclusion checks, spatial index) can
// operate on continuous coordinates without re-deriving any ±360° logic
// themselves (开发ガイド §4 单一真実源 / §5.30 過少共有の戒め).
//
// It is layered strictly on the scalar primitives in `./longitude` (U04's
// `wrapLonDeg` = the representative [-180, 180) fold, `shortestLonDeltaDeg` =
// the minimal-direction step). We do NOT re-implement seam detection or ±360°
// folding here — there is exactly one such implementation, reused (避免 drift).
//
// Latitude is never wrapped (过剰共有の戒め): the equirectangular projection
// (FR-05) treats latitude as a non-periodic coordinate, passed through verbatim.
//
// All functions are pure: inputs are never mutated, new values are returned
// (lesson 5.17), and the same input always yields the same output.

import { coordinatesEqual, createCoordinate, type WorldCoordinate } from '../coordinate';
import { ringStrictlyContains } from '../geometry/ring-relation';
import { quantizeCoordinate, quantizeScalar } from '../geometry/quantize';
import { unwrapClosedLonSequence, unwrapLonSequence, wrapLonDeg } from './longitude';
import { planarRingSignedAreaX2 } from './planar-area';

/** Full periodic span of longitude (degrees). One world turn. */
export const LONGITUDE_PERIOD = 360;

/**
 * Normalize a single coordinate's longitude into the representative half-open
 * interval [-180, +180); latitude is passed through untouched (no latitude
 * periodicity, per FR-05). Delegates the fold to U04's `wrapLonDeg` so the
 * boundary convention (+180 -> -180, -180 stays -180) lives in exactly one
 * place.
 *
 * Returns a new coordinate; the input is never mutated.
 */
export function normalizeCoordinate(coord: WorldCoordinate): WorldCoordinate {
  // Fail loudly on a corrupt coordinate rather than letting the modulo fold
  // silently propagate NaN/Infinity into downstream geometry (病的入力の落とし穴).
  if (!Number.isFinite(coord.lon)) {
    throw new RangeError(
      `normalizeCoordinate: longitude must be finite, got ${coord.lon}`,
    );
  }
  return createCoordinate(wrapLonDeg(coord.lon), coord.lat);
}

/**
 * 保存する頂点の体の座標（B80・B113・B148）。経度を [-180, 180) へ畳み、量子化の目盛りに揃える。
 * 新しい頂点の体を作る経路は全部ここを通す。ただし、元の頂点と同じ点に新しい id を作るときは
 * {@link storedCoordinateOnBranchOf} を通す（B344）。
 *
 * **畳んでから揃える**。畳む足し算と引き算は目盛りの上の値の末尾の桁をずらす（190.1234567 を畳むと
 * -169.87654329999998）ので、揃えるのを後にする。範囲の中の座標は畳む計算を通さない（足して引くと
 * 小数の端数が変わる）。揃えると 179.99999996 は 180 に丸まり上がるので、そのときだけ -180 に置き換える
 * （算術を通さない）。目盛りの上にある範囲の中の座標は、同じ値をそのまま返す（吸着先の体とビットで揃う）。
 *
 * **揃える理由（B148）**: 目盛りの外の角と目盛りの上の点が 1 つの面に混ざると、目盛りのちょうど半分の点
 * （辺の中点）が、重なりの検出で片ごとに別の向きへ丸まる（輪を連続の経度へ戻すときに前の頂点からの差を
 * 足し直すので、末尾の桁が輪の中の並びで変わる）。隣り合う 2 片のあいだに幅 1 目盛りの重なりが出た。
 *
 * 畳んで揃えるのは保存する体だけで、幾何の判定には連続の座標を使う（教訓 5.107）。
 */
export function storedCoordinate(coord: WorldCoordinate): WorldCoordinate {
  const snapped = quantizeCoordinate(foldedCoordinate(coord));
  if (snapped.lon === 180) return createCoordinate(-180, snapped.lat);
  return snapped.lon === coord.lon && snapped.lat === coord.lat ? coord : snapped;
}

/**
 * 元の頂点と同じ点に新しい id を作るときの体の座標（B344）。{@link storedCoordinate} で畳んで目盛りに揃え、
 * 経度だけを元の頂点 `original` の表記（360 度の整数倍の選び方）に合わせる。合わせた経度が [-180, 180] の外に
 * 出るとき（範囲の外で記録された元の頂点）は合わせない。
 *
 * 分割・結合は、後ろの錨に出てくる元の頂点を使い回さず、同じ点に新しい id を作る（`vertex-reuse.ts`）。
 * 読み込んだ記録には経度 180 ちょうどの頂点があり（読み込みは畳まない）、畳むと -180 になる。後ろの錨へ
 * 名前だけを替えて引き継ぐ道は、その錨の記録の体（180）を残すので、確定の年の新しい体が -180 だと、
 * 後ろの錨を持たない地物と持つ地物とで同じ id の体の表記が年で割れる。元の表記に合わせれば割れない。
 * 後ろの錨で「動いていないか」を問う比べは、表記によらず {@link samePointAcrossSeam} で同じ点と読む
 * （後ろの錨の表記が元と違う形 ―― 後の年に面を動かして戻した形 ―― がある）。
 */
export function storedCoordinateOnBranchOf(
  coord: WorldCoordinate,
  original: WorldCoordinate,
): WorldCoordinate {
  const stored = storedCoordinate(coord);
  const lon = anchorLonToRef(stored.lon, original.lon);
  return lon === stored.lon || Math.abs(lon) > 180 ? stored : createCoordinate(lon, stored.lat);
}

/**
 * 2 つの座標が同じ点か。経度の継ぎ目をまたいで畳み、量子化の目盛りに揃えてから比べる（{@link storedCoordinate}。
 * 経度 180 と -180、190 と -170 は同じ点）。B344。
 *
 * 記録の中の同じ点は、経度 180 と -180 の 2 通りの表記を持ちうる（読み込んだ記録は畳まない。動かした頂点の体は
 * 畳む。作り直した頂点は元の表記を保つ）。「動いていないか」「同じ点か」を問う比べはこれを使う。
 * 畳まずに比べる `quantizedEqual` は、同じ id の体の **記録** が揃っているか（表記まで同じか）を問う所に残す
 * （後ろの錨へ体を写す所・データ整合性チェックの同じ id の体の食い違い）。辺へ入れる・付け替える・落とす部品は、
 * 書く前に同じ点の体の表記を全部揃えるので、判定は同じ点と読む（B357）。
 *
 * ビットまで同じ座標は畳まずに答える（頂点の多い面を錨ごとに比べる所で、ほとんどの組はこちら）。
 */
export function samePointAcrossSeam(a: WorldCoordinate, b: WorldCoordinate): boolean {
  if (a.lon === b.lon && a.lat === b.lat) return true;
  const p = storedCoordinate(a);
  const q = storedCoordinate(b);
  return p.lon === q.lon && p.lat === q.lat;
}

/**
 * 同じ点なら同じ文字列になる鍵。2 つの座標の鍵が同じことと、{@link samePointAcrossSeam} が真を返すことは同じ
 * （同じ {@link storedCoordinate} を通す）。座標を文字列にして比べる・集合に入れる所で、「同じ点か」を問うときに使う。
 */
export function samePointKey(coord: WorldCoordinate): string {
  const p = storedCoordinate(coord);
  return `${String(p.lon)},${String(p.lat)}`;
}

/**
 * 経度を [-180, 180) へ畳むだけで、目盛りには揃えない（{@link storedCoordinate} の前半）。範囲の中の座標は
 * 畳む計算を通さず、同じ値を返す。
 *
 * 保存に使うのは、揃えると形が崩れるときだけ（B148 の審査）: 直す前に保存したファイルの頂点（目盛りの外）を
 * 複数まとめて動かすとき、または目盛りの外の吸着先へ引くとき。揃えると頂点ごとに丸めの向きが変わり、
 * 一緒に動く頂点どうしの間隔が変わる（主の頂点だけが吸着先の体に着く）。
 */
export function foldedCoordinate(coord: WorldCoordinate): WorldCoordinate {
  return coord.lon >= -180 && coord.lon < 180 ? coord : normalizeCoordinate(coord);
}

/** True iff every coordinate's longitude is already in [-180, +180). */
export function isRepresentativeRing(ring: readonly WorldCoordinate[]): boolean {
  for (const c of ring) {
    if (!(c.lon >= -180 && c.lon < 180)) {
      return false;
    }
  }
  return true;
}

/**
 * Unwrap a ring (closed vertex sequence) into a *continuous* longitude run.
 *
 * Each vertex after the first is offset by a whole number of ±360° turns so that
 * the step from the previous vertex is the shortest signed delta. After
 * unwrapping, every adjacent longitude difference is at most 180° in magnitude,
 * and strictly less than 180° unless the two vertices are *exactly antipodal*
 * (criterion 2: the ring forms a single, undivided continuous path). The
 * antipodal case (e.g. a vertex at 0° immediately followed by one at ±180°) is
 * genuinely 180° apart in *either* unwinding direction — no offset can shrink it
 * below 180° — so it is the unavoidable boundary of the invariant, not a seam
 * crossing that should be reduced. Latitude is copied verbatim.
 *
 * Single source of truth (技術方針 R3 / 単一真実源 §4 / §5.30): the ±360°
 * turn-counting algorithm is NOT re-implemented here. This function delegates the
 * longitude unwrap to U04's `unwrapLonSequence` (the one canonical implementation)
 * and simply re-pairs each continuous longitude with its original latitude. Any
 * fix to the unwrap rule (e.g. the antipodal float-spill correction) therefore
 * lives in exactly one place and cannot drift between a ring copy and a sequence
 * copy.
 *
 * Float-error discipline (技術方針 R2 / spec §量子化との整合) is enforced inside
 * `unwrapLonSequence`: each vertex is its stored longitude plus whole turns
 * (`lon + turns * 360`), so a vertex that needs no turn keeps its stored value bit
 * for bit and an exact predicate still sees it on its own ring (教訓 5.45;
 * `seam.stored-lon.test.ts`). Only when that value would sit more than 180° from the
 * previous vertex (a near-antipodal pair, where `lon + 360` re-adds a float residue
 * such as -179.99999999999997 + 360 = 180.00000000000003) is the vertex placed at
 * `previousUnwrapped + step` with the realised gap clamped to the bounded step, so
 * every adjacent gap stays ≤ 180°.
 *
 * Degenerate rings (0, 1 or 2 vertices) are returned with longitudes made
 * continuous the same way; emptiness is decided by length, never by a falsy
 * short-circuit (lesson 5.18). The input array is never mutated.
 */
export function unwrapRing(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  // Delegate the ±360° unwrap to the single scalar implementation, then zip the
  // continuous longitudes back with the verbatim latitudes (lat is never wrapped).
  //
  // This is the OPEN unwrap (anchored at the first vertex; every STORED adjacent gap
  // ≤ 180): its per-vertex output and first-vertex identity are a contract many
  // consumers rely on (spatial bbox, hit-test span, the round-trip rewrap). The
  // CLOSED-edge generalization (audit root cause B — making the implicit last→first
  // edge continuous too) is the job of {@link unwrapRingClosed}, used by the
  // boolean-op / area paths that actually close the ring; it must NOT silently
  // change `unwrapRing`'s open-sequence semantics.
  const unwrappedLons = unwrapLonSequence(ring.map((c) => c.lon));
  return ring.map((c, i) => createCoordinate(unwrappedLons[i]!, c.lat));
}

/**
 * Unwrap a CLOSED ring so it is continuous across the implicit closing edge
 * (last → first) as well as every interior edge (audit root cause B). Unlike
 * {@link unwrapRing}, this does NOT keep the first vertex's stored value or the
 * "every STORED adjacent gap ≤ 180" open-sequence shape: it chooses the cyclic
 * rotation whose continuous run has the smallest longitude span, which removes the
 * artificial ~360° jump an unlucky start vertex pushes into the closing edge while
 * preserving the ring's genuine net winding (a pole-encircling ring keeps its
 * >360° span). It then re-anchors the whole run by whole ±360° turns so its first
 * vertex lands on the SAME branch the open unwrap would have given it (keeping the
 * result near the stored representatives for downstream quantization).
 *
 * Use this — not {@link unwrapRing} — wherever the ring is fed to shoelace area or
 * polygon clipping, so a representative ring whose first vertex is not at the seam
 * crossing (e.g. [0, 120, -120]) is not mis-built with a spurious closing-edge
 * span. The ±360° turn-counting itself is NOT re-implemented here; it lives in
 * `unwrapClosedLonSequence` (单一真实源). Input never mutated.
 */
export function unwrapRingClosed(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  const continuous = unwrapClosedLonSequence(ring.map((c) => c.lon));
  const first = ring[0];
  const c0 = continuous[0];
  const turns =
    first === undefined || c0 === undefined
      ? 0
      : Math.round((anchorLonToRef(c0, first.lon) - c0) / LONGITUDE_PERIOD);
  return shiftWholeTurns(ring, continuous, turns);
}

/**
 * The continuous run `continuous` (one value per vertex of `stored`) moved by `turns`
 * whole ±360° turns, keeping the run continuous (all values move by the same amount).
 *
 * **Each value is rebuilt from the stored longitude** as `stored + (its own turns +
 * turns) * 360` rather than by adding to the continuous value: adding a turn to a value
 * that already carries one rounds again, and the result would no longer be what the
 * same stored vertex gives on its own (`lon ± 360`, as the ±360° probes of the hit
 * tests compute it). A vertex that needs no turn keeps its stored value bit for bit
 * (`seam.stored-lon.test.ts`; 教訓 5.45).
 *
 * The rebuild drops {@link unwrapLonSequence}'s near-antipodal clamp: an edge whose two
 * ends are 180° apart within one ULP can come out a ULP longer than 180. The closed-ring
 * consumers (boolean ops, area, containment) only need the run continuous within a
 * whole turn, which this keeps; the strict ≤ 180 bound is the open {@link unwrapRing}'s
 * contract and that path does not come through here.
 */
function shiftWholeTurns(
  stored: readonly WorldCoordinate[],
  continuous: readonly number[],
  turns: number,
): WorldCoordinate[] {
  return stored.map((c, i) => {
    const own = Math.round((continuous[i]! - c.lon) / LONGITUDE_PERIOD);
    const total = own + turns;
    return total === 0 ? c : createCoordinate(c.lon + total * LONGITUDE_PERIOD, c.lat);
  });
}

/**
 * Inverse of {@link unwrapRing}: fold each continuous longitude back into the
 * representative interval [-180, +180), per vertex. Latitude is passed through.
 *
 * Round-trip invariant (criterion 3): for any ring whose longitudes are already
 * representative, `rewrapRing(unwrapRing(ring))` equals the input vertex-for-
 * vertex (under coordinate value equality), because unwrapping only adds whole
 * ±360° turns and rewrapping removes exactly those turns. The same holds after
 * an identity geometric operation between the two steps.
 *
 * The input array is never mutated.
 */
export function rewrapRing(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  return ring.map((c) => normalizeCoordinate(c));
}

/**
 * The maximum adjacent-vertex longitude gap magnitude in a ring (treating the
 * ring as the given sequence, not closing first → last). Used by tests to
 * assert that an unwrapped ring is continuous (every gap < 180°). A ring with
 * fewer than 2 vertices has no gaps and returns 0.
 */
export function maxAdjacentLonGap(ring: readonly WorldCoordinate[]): number {
  let max = 0;
  for (let i = 1; i < ring.length; i++) {
    // noUncheckedIndexedAccess: both reads are within [0, length), but the
    // compiler still types them as possibly-undefined, so we guard.
    const prev = ring[i - 1];
    const cur = ring[i];
    if (prev === undefined || cur === undefined) {
      continue;
    }
    const gap = Math.abs(cur.lon - prev.lon);
    if (gap > max) {
      max = gap;
    }
  }
  return max;
}

/**
 * A world-wrap replica: a ring whose longitudes have all been shifted by a whole
 * number of ±360° turns, tagged with that turn count so the post-processing step
 * can fold it back. `turns === 0` is the identity replica (kept, never dropped —
 * lesson 5.18: a zero offset is a real value).
 */
export interface WrapReplica {
  /** Number of full ±360° turns added to every longitude of this replica. */
  readonly turns: number;
  /** The ring with `turns * 360` added to each longitude. */
  readonly ring: readonly WorldCoordinate[];
}

/** Shift every longitude of a ring by `turns * 360`; latitude unchanged. */
function shiftRing(ring: readonly WorldCoordinate[], turns: number): WorldCoordinate[] {
  if (turns === 0) {
    return ring.map((c) => createCoordinate(c.lon, c.lat));
  }
  const delta = turns * LONGITUDE_PERIOD;
  return ring.map((c) => createCoordinate(c.lon + delta, c.lat));
}

/**
 * Generate ±360° world-wrap replicas of a ring for boolean ops / exclusion /
 * spatial overlap pre-processing (criterion 4 / 5). For each turn count in
 * `turns` (default {-1, 0, +1}, i.e. west / identity / east) a replica is
 * produced, so two ring sets that should overlap across the seam can be aligned
 * in one continuous coordinate system.
 *
 * The replicas are a *temporary* coordinate-system alignment: every replica must
 * be carried through to post-processing and folded back (rewrapped) — the caller
 * must not keep only the first replica (lesson 5.1: set ops yield multiple
 * pieces; do not drop pieces). An empty `turns` list yields no replicas and is a
 * valid (true) result, not an error (lesson 5.18).
 *
 * The input ring is never mutated.
 */
export function worldWrapReplicas(
  ring: readonly WorldCoordinate[],
  turns: readonly number[] = [-1, 0, 1],
): WrapReplica[] {
  return turns.map((t) => ({ turns: t, ring: shiftRing(ring, t) }));
}

/**
 * Post-processing companion to {@link worldWrapReplicas}: fold every replica's
 * ring back into the representative interval. All replicas are processed (no
 * piece is dropped, lesson 5.1); the result is one rewrapped ring per replica,
 * in input order.
 */
export function rewrapReplicas(replicas: readonly WrapReplica[]): WorldCoordinate[][] {
  return replicas.map((r) => rewrapRing(r.ring));
}

/**
 * Whether two rings, once aligned in a common *continuous* coordinate system via
 * ±360° replicas, share any vertex. This is the minimal "do these overlap across
 * the seam?" wiring used by the contract test (criterion 5): it proves a consumer
 * can decide overlap *using only this module's primitives*, with no external seam
 * logic.
 *
 * The alignment happens in continuous space, which is the whole point of the
 * world-wrap machinery (技術方針 R3). Each ring is first unwrapped into a single
 * continuous longitude run; then `a` is held fixed while every ±360° replica of
 * the continuous `b` (across the given turns) is tested against it. A vertex of
 * `a` and a vertex of a replica coincide when their *continuous* coordinates are
 * equal — so a vertex stored near +179 and one stored near −181 (the same point
 * one world-turn away) are recognised as the same vertex via the +1 replica.
 *
 * Crucially the comparison is NOT done after folding the replicas back to the
 * representative interval: folding is periodic mod 360, so `rewrap(shift(x, k·360))
 * === rewrap(x)` for every k, which would collapse all replicas to one ring and
 * make the ±360° offsets inert (dead code). Comparing the *shifted* continuous
 * coordinates keeps the offsets load-bearing: changing the `turns` set changes
 * the result for cross-seam inputs.
 *
 * Returns true on the first shared continuous vertex found.
 */
export function ringsShareVertexAcrossSeam(
  a: readonly WorldCoordinate[],
  b: readonly WorldCoordinate[],
  turns: readonly number[] = [-1, 0, 1],
): boolean {
  const baseA = unwrapRing(a);
  const baseB = unwrapRing(b);
  // ±360° replicas of B's continuous run; each replica is compared in continuous
  // space (no rewrap) so the world-turn offset actually shifts the coordinates.
  for (const replica of worldWrapReplicas(baseB, turns)) {
    for (const ca of baseA) {
      for (const cb of replica.ring) {
        if (coordinatesEqual(ca, cb)) {
          return true;
        }
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Cross-ring world-turn alignment — THE single source of truth (audit root cause
// A). Per-ring `unwrapRing` anchors each ring to its OWN first vertex, so two
// independently-unwrapped rings (a hole vs its parent, an aggregate's two children,
// the outer ring vs an enclave) are NOT guaranteed to share a world turn: rings
// whose vertex lists start on opposite seam sides land ~360° apart even though they
// coincide geometrically (the latent R3 bug ring-hierarchy.ts塞いだ). Every consumer
// that compares / combines rings across the seam (ring-hierarchy, drill, aggregate
// union, the display unwrap) MUST align them through THESE helpers first, rather
// than re-deriving any ±360° folding (单一真实源 §4 / §5.30).
// ---------------------------------------------------------------------------

/**
 * Shift `lon` by the whole number of ±360° turns that lands it on the SAME branch
 * as `ref` — i.e. the representative of `lon` closest to `ref` (within
 * (ref-180, ref+180]). Pure. This is the scalar primitive every ring/multi-polygon
 * alignment below is built from.
 */
export function anchorLonToRef(lon: number, ref: number): number {
  if (!Number.isFinite(lon) || !Number.isFinite(ref)) return lon;
  const turns = Math.round((ref - lon) / LONGITUDE_PERIOD);
  return lon + turns * LONGITUDE_PERIOD;
}

/**
 * 経度の範囲 [`lonMin`, `lonMax`] の形を何度（360 の倍数）ずらせば、範囲 [`spanMin`, `spanMax`] にかかるか。端で接する
 * だけでもかかると数える。画面の経度は何周でも送れる（FR-07）ので、周の数は決め打ちせず 2 つの範囲から出す。
 * ずらさない周に近い順（0, -360, 360, …）。かかる周が無い・範囲が有限でないときは空。
 */
export function wholeTurnsOver(lonMin: number, lonMax: number, spanMin: number, spanMax: number): number[] {
  const first = Math.ceil((spanMin - lonMax) / LONGITUDE_PERIOD);
  const last = Math.floor((spanMax - lonMin) / LONGITUDE_PERIOD);
  const out: number[] = [];
  if (!Number.isFinite(first) || !Number.isFinite(last)) return out;
  for (let turn = first; turn <= last; turn += 1) out.push(turn * LONGITUDE_PERIOD);
  return out.sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
}

/**
 * 連続の輪の経度の範囲の中央。**これが輪の周を決める代表の経度**である（空の輪は 0。教訓 5.18）。
 *
 * 先頭の頂点では、幅 180 度を超える輪が 1 つの角に引かれて 1 周ずれる（Codex review #2）。
 * 頂点の平均でも足りない（B106 の調査）。平均は頂点の密な側へ偏るので、幅の広い輪の中の穴や
 * 飛び地がそこから 180 度以上離れて別の周へ行く。範囲の中央なら、輪の範囲の中のものは必ず
 * 180 度以内に入る（輪の幅は 360 度以下）。
 */
export function ringLonExtentCenter(ring: readonly WorldCoordinate[]): number {
  if (ring.length === 0) return 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const c of ring) {
    if (c.lon < min) min = c.lon;
    if (c.lon > max) max = c.lon;
  }
  return (min + max) / 2;
}

/**
 * Make a ring self-continuous ({@link unwrapRingClosed}) and then shift the WHOLE
 * ring by whole ±360° turns so the CENTER of its longitude extent sits on the branch
 * of `ref`. Use this for ONE ring against a reference; the rings of a shape go through
 * {@link alignMultiPolygon}, which keeps a hole with its outer ring.
 *
 * Anchoring by the extent center (not the first vertex or the vertex mean, see
 * {@link ringLonExtentCenter}) is load-bearing for rings that span more than 180°: a
 * region at lon 220..230 inside an outer ring spanning 0..240 has a first vertex (~220,
 * stored −140) that, anchored to reference 0, would be pulled to −140 while the outer
 * stays at 0..240 — breaking containment. For inputs already on a single representative
 * branch (the common, non-seam case) the unwrap is the identity and the anchor adds 0
 * turns, so behaviour is unchanged. The input is never mutated.
 */
export function unwrapRingAnchored(
  ring: readonly WorldCoordinate[],
  ref: number,
): WorldCoordinate[] {
  // The CLOSED unwrap (root cause B): these alignment helpers feed boolean ops,
  // shoelace area and hole/enclave containment — all of which CLOSE the ring — so a
  // ring whose first vertex is not at the seam crossing must be continuous across
  // its closing edge, not just its interior edges.
  const continuous = unwrapRingClosed(ring);
  if (continuous.length === 0) return continuous;
  const center = ringLonExtentCenter(continuous);
  const turns = Math.round((anchorLonToRef(center, ref) - center) / LONGITUDE_PERIOD);
  if (turns === 0) return continuous;
  return shiftWholeTurns(
    ring,
    continuous.map((c) => c.lon),
    turns,
  );
}

/**
 * The reference longitude a whole multi-polygon is anchored to: the center of the
 * longitude extent of the first piece's outer ring, made self-continuous
 * ({@link ringLonExtentCenter}). Defaults to 0 for an empty multi-polygon (lesson 5.18:
 * length-decided, never a falsy default; the identity alignment results).
 */
export function referenceLonForMultiPolygon(
  mp: readonly (readonly (readonly WorldCoordinate[])[])[],
): number {
  const outer = mp[0]?.[0];
  if (outer === undefined || outer.length === 0) return 0;
  return ringLonExtentCenter(unwrapRingClosed(outer));
}

/**
 * 2 つの面を同じ周へ揃えるときの基準経度: `a` の基準（{@link referenceLonForMultiPolygon}）、`a` が空なら
 * `b` の基準。和の 1 回分（`hierarchy/resolve-shape.ts` の `unionPairAcrossSeam`）と、2 つの面が等しいかの比べ
 * （`hierarchy/validate.ts` の `areasEqualWithinTolerance`）が使う。
 */
export function referenceLonForPair(
  a: readonly (readonly (readonly WorldCoordinate[])[])[],
  b: readonly (readonly (readonly WorldCoordinate[])[])[],
): number {
  return a.length > 0 ? referenceLonForMultiPolygon(a) : referenceLonForMultiPolygon(b);
}

/**
 * 片（外周と、その穴）を 1 つの枠へ揃える。**片の周を決めるのは外周だけ**で、穴は整列した
 * 外周の範囲の中へ置く。
 *
 * 輪を 1 本ずつ `ref` へ寄せてはいけない（B106）。`ref` から 180 度前後にある片は、外周と穴の
 * 平均が境の両側に分かれ、外周は +180 側、穴は -180 側の別の周へ行く。すると集合演算には
 * 穴が外周の外の輪に見え、穴を黙って捨てる。
 *
 * 穴は外周の範囲の中にあるので、範囲の中央（{@link ringLonExtentCenter}）へ寄せれば必ず外周の
 * 周に入る。
 */
function alignPiece(
  poly: readonly (readonly WorldCoordinate[])[],
  ref: number,
): WorldCoordinate[][] {
  const [outer, ...holes] = poly;
  if (outer === undefined) return [];
  const alignedOuter = unwrapRingAnchored(outer, ref);
  if (holes.length === 0) return [alignedOuter];
  const center = ringLonExtentCenter(alignedOuter);
  return [alignedOuter, ...holes.map((hole) => unwrapRingAnchored(hole, center))];
}

/**
 * 穴の中の飛び地を、その穴と同じ周へ入れ直す（B108 (b)）。
 *
 * 飛び地は保存では穴の子だが、`resolveLeafShape` では独立の片になる。片を 1 つずつ基準へ寄せると、
 * 窓（基準 ±180）の外まで広がる片の穴の中にある飛び地が反対側の周へ行き、穴と 1 周離れる。輪の入れ子が
 * 組めなくなり、最上位の領土が重なった形で確定する。
 *
 * 判定は「写した外周が穴の輪の中に入る」で行う。経度の範囲だけで見ると、幅の広い片の南北の外にある
 * 飛び地や、穴の無い片の範囲に入るだけの片まで動かして、刃物・穴あけ・結合が壊れる。外周が大きい片から
 * 順に決めるので、入れ子が何段あっても外側の穴はもう置き場が決まっている。穴を持つ片が窓の中に
 * 収まっているなら、窓の中の片は動かす先が無いので何もしない。
 *
 * 比べる前に格子へ丸める。経度をつなぐ計算と ±360 の足し算で格子の値から少しずれ、穴の縁に接する
 * 飛び地が外に見えるのを防ぐ（厳密な述語へ計算で作った点を渡さない。教訓 5.45）。
 */
function placeEnclavesInsideHoles(pieces: WorldCoordinate[][][], ref: number): WorldCoordinate[][][] {
  const exits = pieces.some(
    (piece) =>
      piece.length > 1 && (piece[0] ?? []).some((c) => c.lon < ref - 180 || c.lon > ref + 180),
  );
  if (!exits) return pieces;

  const out = [...pieces];
  // 外周の面積の大きい順。入れ子の外側を先に決める（穴の中のものは必ず外の片より小さい）。
  const largestFirst = pieces
    .map((piece, i) => ({ i, area: Math.abs(planarRingSignedAreaX2(piece[0] ?? [])) / 2 }))
    .sort((a, b) => b.area - a.area);
  const placedHoles: WorldCoordinate[][] = [];
  for (const { i } of largestFirst) {
    const piece = out[i]!;
    const outer = piece[0] ?? [];
    const inHole = (delta: number): boolean => {
      const moved = outer.map((c) => quantizeCoordinate(createCoordinate(c.lon + delta, c.lat)));
      return placedHoles.some((hole) => ringStrictlyContains(hole, moved));
    };
    if (placedHoles.length > 0 && !inHole(0)) {
      const delta = [-LONGITUDE_PERIOD, LONGITUDE_PERIOD].find(inHole);
      if (delta !== undefined) out[i] = shiftPiece(piece, delta);
    }
    for (const hole of out[i]!.slice(1)) placedHoles.push(hole.map(quantizeCoordinate));
  }
  return out;
}

function shiftPiece(piece: readonly (readonly WorldCoordinate[])[], delta: number): WorldCoordinate[][] {
  return piece.map((ring) => ring.map((c) => createCoordinate(c.lon + delta, c.lat)));
}

/**
 * Align a multi-polygon onto the common branch `ref` (defaulting to the
 * multi-polygon's own outer-ring reference), PIECE BY PIECE: each piece's outer ring
 * is anchored to `ref`, and its holes follow that outer ring (see {@link alignPiece}).
 * A piece inside another piece's hole goes on that hole's branch (see
 * {@link placeEnclavesInsideHoles}).
 * The single helper drill, the aggregate union, and the display unwrap all funnel
 * through, so a seam-crossing outer ring and its holes never land a world turn apart
 * (audit root cause A / B106). Pieces are kept intact (教訓5.1) — no ring is merged or
 * dropped. The input is never mutated.
 */
export function alignMultiPolygon(
  mp: readonly (readonly (readonly WorldCoordinate[])[])[],
  ref: number = referenceLonForMultiPolygon(mp),
): WorldCoordinate[][][] {
  return placeEnclavesInsideHoles(
    mp.map((poly) => alignPiece(poly, ref)),
    ref,
  );
}

/**
 * 引く形を、`subject` の全部の周で引けるように ±360 度の写しを作る（B108）。整列は基準 ±180 の窓の
 * 片側にしか置かないので、窓の外へ出ている `subject` の片と重なる部分は 1 周ずれている。`subject` の
 * 経度の範囲にかからない写しは作らない（継ぎ目から遠い形では入力のままになり、演算の結果も変わらない）。
 * 2 つの形の中央の差は 360 度未満に揃っているので、写しは前後 1 周ずつで足りる。
 * `subject` を渡さないと全部の写しを作る。穴は外周と同じだけずらす（片落とし禁止、教訓 5.1）。
 */
export function replicateAcrossSeam(
  clip: readonly (readonly (readonly WorldCoordinate[])[])[],
  subject?: readonly (readonly (readonly WorldCoordinate[])[])[],
): WorldCoordinate[][][] {
  let minLon = Number.NEGATIVE_INFINITY;
  let maxLon = Number.POSITIVE_INFINITY;
  if (subject !== undefined) {
    minLon = Number.POSITIVE_INFINITY;
    maxLon = Number.NEGATIVE_INFINITY;
    for (const poly of subject) {
      for (const c of poly[0] ?? []) {
        if (c.lon < minLon) minLon = c.lon;
        if (c.lon > maxLon) maxLon = c.lon;
      }
    }
  }
  const out: WorldCoordinate[][][] = [];
  for (const poly of clip) {
    const outer = poly[0];
    if (outer === undefined) continue;
    let west = Number.POSITIVE_INFINITY;
    let east = Number.NEGATIVE_INFINITY;
    for (const c of outer) {
      if (c.lon < west) west = c.lon;
      if (c.lon > east) east = c.lon;
    }
    for (const rep of worldWrapReplicas(outer)) {
      const delta = rep.turns * LONGITUDE_PERIOD;
      if (west + delta > maxLon || east + delta < minLon) continue;
      out.push(shiftPiece(poly, delta));
    }
  }
  return out;
}

/**
 * いくつもの面を 1 つの連続の経度の枠へ載せるための基準（{@link commonLonFrame}）。
 *
 * - `wraps` が偽: どの面も覆わない経度の区間がある。全部の面を `ref` へ
 *   {@link alignMultiPolygon} で揃えると、どの片も `ref` ±180 度の窓に収まる。
 * - `wraps` が真: 面の全体が経度を一周する。1 つの窓には収まらないので、`ref` へ揃えた面と、
 *   その ±360 度の写し（{@link replicateAcrossSeam}）を並べて扱う。
 */
export interface LonFrame {
  readonly ref: number;
  readonly wraps: boolean;
}

/**
 * 面の集まりに共通の経度の基準を、**面の並びによらず** 1 つに決める（B231）。
 *
 * 2 つの面を演算のたびに片方の外周の中央へ揃える形（`referenceLonForMultiPolygon` を演算ごとに
 * 取る形）は、和が育つにつれて基準が動く。全体が半周を大きく超える集まりでは、途中の和の片が
 * 相手と 1 周ずれてつながらず、足す順番で結果が変わった。ここでは集まりの全体から先に基準を決める。
 *
 * 決め方: 片（外周）ごとに、連続にした経度の範囲を円の上の区間にする。どの区間も覆わない最も広い
 * 区間（同じ幅なら経度の小さいほう）の中央の真裏を基準にする。その区間を跨ぐ片は無いので、
 * 揃えたあとの片はすべて基準 ±180 度の窓に収まり、窓の中の位置関係は球の上と同じになる。
 * 覆わない区間が無ければ（量子化の刻みで見て幅 0。幅 360 度の片が 1 つあるときも）一周とし、
 * 基準は 0 に固定する。
 *
 * 区間は頂点の経度の並びからではなく片ごとに取る（点の疎な広い片の内側を「覆っていない」と
 * 見誤らない）。区間の端は量子化の格子へ丸めてから比べる（±360 度の足し引きの誤差で、接する片の
 * 間に偽の区間を作らない）。空の集まりは基準 0 の窓。
 */
export function commonLonFrame(
  areas: readonly (readonly (readonly (readonly WorldCoordinate[])[])[])[],
): LonFrame {
  const intervals: { start: number; end: number }[] = [];
  for (const area of areas) {
    for (const piece of area) {
      const outer = piece[0];
      if (outer === undefined || outer.length === 0) continue;
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const c of unwrapRingClosed(outer)) {
        if (c.lon < min) min = c.lon;
        if (c.lon > max) max = c.lon;
      }
      // 両端をそれぞれ格子へ丸めてから幅を取る。始まりと幅を別々に丸めると、格子に乗らない座標
      // （B148 より前に保存したファイルの頂点）で接する片の、終わりと始まりが 1 目盛りずれる。
      const qMin = quantizeScalar(min);
      const width = quantizeScalar(quantizeScalar(max) - qMin);
      if (width >= LONGITUDE_PERIOD) return { ref: 0, wraps: true };
      const start = quantizeScalar(wrapLonDeg(qMin));
      intervals.push({ start, end: quantizeScalar(start + width) });
    }
  }
  if (intervals.length === 0) return { ref: 0, wraps: false };
  intervals.sort((a, b) => a.start - b.start || a.end - b.end);

  // 区間を 3 周ぶん並べてなぞり、切れ目（覆わない区間）を、始まりが 2 周目に入るものだけ拾う。
  // 1 周目は、継ぎ目を跨いで次の周の頭を覆う区間を先に効かせるための助走。
  const first = intervals[0]!.start;
  let reach = first;
  let bestWidth = 0;
  let bestStart = 0;
  for (let turn = 0; turn < 3; turn += 1) {
    const offset = turn * LONGITUDE_PERIOD;
    for (const interval of intervals) {
      const start = interval.start + offset;
      if (
        start > reach &&
        reach >= first + LONGITUDE_PERIOD &&
        reach < first + 2 * LONGITUDE_PERIOD
      ) {
        const width = quantizeScalar(start - reach);
        const at = quantizeScalar(wrapLonDeg(reach));
        if (width > bestWidth || (width === bestWidth && width > 0 && at < bestStart)) {
          bestWidth = width;
          bestStart = at;
        }
      }
      if (interval.end + offset > reach) reach = interval.end + offset;
    }
  }
  if (bestWidth <= 0) return { ref: 0, wraps: true };
  return { ref: wrapLonDeg(bestStart + bestWidth / 2 + LONGITUDE_PERIOD / 2), wraps: false };
}

/**
 * 面の集まりを {@link commonLonFrame} の枠へ載せる。面ごとに `frame.ref` へ揃え
 * （{@link alignMultiPolygon}）、一周する枠では、片ごとに ±360 度の写し（{@link replicateAcrossSeam}。
 * 穴も外周と一緒にずらす）を同じ面の片として並べる。戻り値は、枠の中でそのまま集合演算に渡せる
 * 面の並び（入力と同じ順）。
 *
 * 載せたあとは、演算のたびに整列し直さない。基準が 1 つなので、和の結果は足す順番によらない。
 */
export function placeInLonFrame(
  areas: readonly (readonly (readonly (readonly WorldCoordinate[])[])[])[],
  frame: LonFrame,
): WorldCoordinate[][][][] {
  return areas.map((area) => {
    const aligned = alignMultiPolygon(area, frame.ref);
    return frame.wraps ? replicateAcrossSeam(aligned) : aligned;
  });
}
