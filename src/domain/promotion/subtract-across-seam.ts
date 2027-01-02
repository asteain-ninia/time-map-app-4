// 面から別の形を引いて、保存できる形にする。
//
// 1. 引く形を、経度を 1 周ずつずらした複製も含めて引く。複製しないと、±180 度の境をまたぐ重なりが、
//    離れた形に見えて引かれない。
// 2. 面 = 差分 + 共通部分 を確かめる。引く形が面の外へはみ出すことがあるので、引く形の面積とは
//    比べない。
// 3. 集合演算が消した点を辺へ戻す。戻さないと、幅の広い面の辺が経度 180 度以上の 1 本になり、
//    読み直すと別の形になる。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  alignMultiPolygon,
  anchorLonToRef,
  LONGITUDE_PERIOD,
  referenceLonForMultiPolygon,
  replicateAcrossSeam,
  ringLonExtentCenter,
  unwrapRingClosed,
} from '../geo/index';
import {
  countLongEdgesInMultiPolygon,
  restoreDroppedPoints,
  subdivideLongEdges,
} from '../geo/long-edge';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import {
  BOOLEAN_OP_STATUS,
  difference,
  differenceAndIntersection,
  differenceWithClipBoundary,
  differenceWithCollapsedTrimTriangle,
  EMPTY_MULTI_POLYGON,
  intersection,
  settledDifference,
  settledIntersection,
  INVARIANT_VIOLATION,
  isMultiPolygonEmpty,
  isOk,
  isSliverPolygon,
  locatePointInMultiPolygon,
  POINT_LOCATION,
  QUANTIZE_SCALE,
  quantizeScalar,
  union,
  type GeoMultiPolygon,
  type GeoRing,
} from '../geometry/index';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { ringHasOneCellWidth } from '../knife/closed-split-width';
import type { Shape } from '../ring';
import { createVertexStore, type Vertex } from '../vertex';

/** {@link subtractAcrossSeam} の結果。 */
export type SubtractAcrossSeamResult =
  | {
      readonly kind: 'ok';
      /** 連続の座標の、保存できる形。 */
      readonly shape: GeoMultiPolygon;
      /** 差分の正味の面積（点を打ち直す前）。読み直しの検算に使う。 */
      readonly area: number;
    }
  | { readonly kind: 'empty' }
  | {
      readonly kind: 'rejected';
      /**
       * `diff`: 集合演算が失敗した。`add-up`: 面 = 差分 + 共通部分 が合わない。`long-edge`: 点を
       * 戻しても、経度 180 度以上の辺が残った。
       */
      readonly stage: 'diff' | 'add-up' | 'long-edge';
    };

/** 連続の座標の正味の面積（外周 − 穴）。 */
export function netLonLatArea(mp: GeoMultiPolygon): number {
  let total = 0;
  for (const poly of mp) {
    poly.forEach((ring, i) => {
      const area = Math.abs(planarRingSignedAreaX2(ring)) / 2;
      total += i === 0 ? area : -area;
    });
  }
  return total;
}

/** 外接矩形と、空の輪や非有限の座標が無いか。±360° ずらした写しの交わり判定に使う。 */
interface MpBounds {
  readonly minLon: number;
  readonly maxLon: number;
  readonly minLat: number;
  readonly maxLat: number;
  readonly outerMinLon: number;
  readonly outerMaxLon: number;
  readonly valid: boolean;
}

function boundsOfMp(mp: GeoMultiPolygon): MpBounds {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let outerMinLon = Infinity;
  let outerMaxLon = -Infinity;
  let valid = mp.length > 0;
  for (const poly of mp) {
    if (poly.length === 0) {
      valid = false;
      continue;
    }
    poly.forEach((ring, r) => {
      if (ring.length === 0) {
        valid = false;
        return;
      }
      for (const c of ring) {
        if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) {
          valid = false;
          continue;
        }
        if (c.lon < minLon) minLon = c.lon;
        if (c.lon > maxLon) maxLon = c.lon;
        if (c.lat < minLat) minLat = c.lat;
        if (c.lat > maxLat) maxLat = c.lat;
        if (r === 0) {
          if (c.lon < outerMinLon) outerMinLon = c.lon;
          if (c.lon > outerMaxLon) outerMaxLon = c.lon;
        }
      }
    });
  }
  return { minLon, maxLon, minLat, maxLat, outerMinLon, outerMaxLon, valid };
}

function perimeter(mp: GeoMultiPolygon): number {
  let total = 0;
  for (const poly of mp) {
    for (const ring of poly) {
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        total += Math.hypot(b.lon - a.lon, b.lat - a.lat);
      });
    }
  }
  return total;
}

/** `subject` ごとの揃えた形。不変な多角形の繰り返し計算を省く。 */
interface SubjectCacheEntry {
  readonly ref: number;
  readonly aligned: GeoMultiPolygon;
  readonly bounds: MpBounds;
}

const subjectCache = new WeakMap<GeoMultiPolygon, SubjectCacheEntry>();

function subjectInfoOf(subject: GeoMultiPolygon): SubjectCacheEntry {
  let entry = subjectCache.get(subject);
  if (entry === undefined) {
    const ref = referenceLonForMultiPolygon(subject);
    const aligned = alignMultiPolygon(subject, ref);
    entry = { ref, aligned, bounds: boundsOfMp(aligned) };
    subjectCache.set(subject, entry);
  }
  return entry;
}

function normalizedOf(aligned: GeoMultiPolygon): { readonly ok: false } | { readonly ok: true; readonly area: number; readonly perimeter: number } {
  const cached = normalizedCache.get(aligned);
  if (cached !== undefined) return cached;
  const normalized = union(aligned, EMPTY_MULTI_POLYGON);
  const res = !isOk(normalized)
    ? ({ ok: false } as const)
    : ({ ok: true, area: netLonLatArea(normalized.result), perimeter: perimeter(normalized.result) } as const);
  normalizedCache.set(aligned, res);
  return res;
}

const normalizedCache = new WeakMap<GeoMultiPolygon, { readonly ok: false } | { readonly ok: true; readonly area: number; readonly perimeter: number }>();

/** `clip` ごとの基準位置に揃えた形。片ごとのずらし周数が一致し、飛び地移動も起きないときだけ使い回す。 */
interface ClipCacheEntry {
  readonly baseAligned: GeoMultiPolygon;
  readonly pieces: readonly { readonly center0: number; readonly baseTurns: number }[];
  readonly hasHoles: boolean;
  readonly baseExits: boolean;
  readonly bounds: MpBounds;
}

const clipCache = new WeakMap<GeoMultiPolygon, ClipCacheEntry>();

function alignedClipFor(clip: GeoMultiPolygon, ref: number): { readonly aligned: GeoMultiPolygon; readonly bounds: MpBounds } {
  let entry = clipCache.get(clip);
  if (entry === undefined) {
    const baseRef = referenceLonForMultiPolygon(clip);
    const baseAligned = alignMultiPolygon(clip, baseRef);
    const pieces = clip.map((poly) => {
      const outer = poly[0];
      if (outer === undefined || outer.length === 0) return { center0: 0, baseTurns: 0 };
      const center0 = ringLonExtentCenter(unwrapRingClosed(outer));
      const baseTurns = Math.round((anchorLonToRef(center0, baseRef) - center0) / LONGITUDE_PERIOD);
      return { center0, baseTurns };
    });
    const hasHoles = baseAligned.some((poly) => poly.length > 1);
    const baseExits = baseAligned.some(
      (piece) =>
        piece.length > 1 && (piece[0] ?? []).some((c) => c.lon < baseRef - 180 || c.lon > baseRef + 180),
    );
    entry = { baseAligned, pieces, hasHoles, baseExits, bounds: boundsOfMp(baseAligned) };
    clipCache.set(clip, entry);
  }
  if (
    !entry.baseExits &&
    entry.pieces.every(
      ({ center0, baseTurns }) =>
        Math.round((anchorLonToRef(center0, ref) - center0) / LONGITUDE_PERIOD) === baseTurns,
    ) &&
    (!entry.hasHoles || (entry.bounds.outerMinLon >= ref - 180 && entry.bounds.outerMaxLon <= ref + 180))
  ) {
    return { aligned: entry.baseAligned, bounds: entry.bounds };
  }
  const aligned = alignMultiPolygon(clip, ref);
  return { aligned, bounds: boundsOfMp(aligned) };
}

/** 写しの複製が不要（0 周目だけがかかり、±1 周目が掛からない）か。 */
function singleUnshiftedReplica(clip: GeoMultiPolygon, clipBounds: MpBounds, subjectBounds: MpBounds): boolean {
  if (clip.length === 0 || !subjectBounds.valid || !clipBounds.valid) return false;
  if (clipBounds.maxLon - LONGITUDE_PERIOD >= subjectBounds.minLon) return false;
  if (clipBounds.minLon + LONGITUDE_PERIOD <= subjectBounds.maxLon) return false;
  for (const poly of clip) {
    const outer = poly[0];
    if (outer === undefined || outer.length === 0) return false;
    let west = Infinity;
    let east = -Infinity;
    for (const c of outer) {
      if (c.lon < west) west = c.lon;
      if (c.lon > east) east = c.lon;
    }
    if (west > subjectBounds.outerMaxLon || east < subjectBounds.outerMinLon) return false;
  }
  return true;
}

/** 1 周ずらした外接矩形が、格子丸めを含めて確実に離れているか。 */
function shiftedBoundsApart(subjectBounds: MpBounds, clipBounds: MpBounds, turn: number): boolean {
  if (!subjectBounds.valid || !clipBounds.valid) return false;
  const sMinX = quantizeScalar(subjectBounds.minLon);
  const sMaxX = quantizeScalar(subjectBounds.maxLon);
  const cMinX = quantizeScalar(clipBounds.minLon) + turn;
  const cMaxX = quantizeScalar(clipBounds.maxLon) + turn;
  if (cMaxX < sMinX - 1e-6 || sMaxX < cMinX - 1e-6) return true;
  const sMinY = quantizeScalar(subjectBounds.minLat);
  const sMaxY = quantizeScalar(subjectBounds.maxLat);
  const cMinY = quantizeScalar(clipBounds.minLat);
  const cMaxY = quantizeScalar(clipBounds.maxLat);
  return cMaxY < sMinY - 1e-6 || sMaxY < cMinY - 1e-6;
}

/** 浮動小数点の足し算の誤差ぶん（度²）。 */
const AREA_FLOAT_MARGIN = 1e-9;

/**
 * 2 つの面積の差が、座標の丸めの違いだけと言えるか。頂点を 1 目盛りずらしたときの面積の変化は
 * 「周の長さ × 目盛りの幅」を超えないので、これを上限にする。面積に比例する許容値だと、
 * 大きな面の中の小さな子が丸ごと消えても通る。
 */
export function areasMatchWithinRounding(a: number, b: number, perimeterDeg: number): boolean {
  return Math.abs(a - b) <= perimeterDeg / QUANTIZE_SCALE + AREA_FLOAT_MARGIN;
}

/**
 * `subject` から `clip` を引いて、保存できる形にする。`keepPoints` は、集合演算で消えても辺へ戻す点
 * （通常は `subject` の頂点）。入力は経度が何周ずれていてもよい。結果は連続した経度で返す。
 */
export function subtractAcrossSeam(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  keepPoints: readonly WorldCoordinate[],
  clipBoundaryPoints?: readonly WorldCoordinate[],
  options?: { readonly allowCollapsedTrimTriangle?: boolean },
): SubtractAcrossSeamResult {
  const sInfo = subjectInfoOf(subject);
  const alignedSubject = sInfo.aligned;
  const cInfo = alignedClipFor(clip, sInfo.ref);
  const alignedClip = cInfo.aligned;
  const noReplication = singleUnshiftedReplica(alignedClip, cInfo.bounds, sInfo.bounds);
  const replicatedClip = noReplication ? alignedClip : replicateAcrossSeam(alignedClip, alignedSubject);
  const restored = clipBoundaryPoints !== undefined && clipBoundaryPoints.length > 0
    ? differenceWithClipBoundary(alignedSubject, replicatedClip, clipBoundaryPoints)
    : undefined;
  // 丸めで壊れた差分を組み直すのは、確定する重なりの解決と、直轄領の作成だけ。試しに引くだけの
  // 所では、組み直さない。
  const trimming = options?.allowCollapsedTrimTriangle === true;
  // 複製が不要で通常の差を使う経路では、1 回の走査で差と 0 周目の共通部分を同時に得る。
  let sharedZeroInter: ReturnType<typeof intersection> | undefined;
  const normal = () => {
    if (noReplication && !trimming) {
      const [diffRes, interRes] = differenceAndIntersection(alignedSubject, alignedClip);
      sharedZeroInter = interRes;
      return diffRes;
    }
    return difference(alignedSubject, replicatedClip);
  };
  const addsUp = (rest: GeoMultiPolygon): boolean =>
    differenceAddsUp(
      alignedSubject,
      alignedClip,
      rest,
      trimming ? settledIntersection : intersection,
      trimming ? undefined : sharedZeroInter,
      sInfo.bounds,
      cInfo.bounds,
    );
  // 残す面の元の頂点を戻した形も、検算を通ったときだけ使う。通らなければ、戻す前の差分を使う。
  const restoredOk =
    restored !== undefined && isOk(restored) && !isMultiPolygonEmpty(restored.result) && addsUp(restored.result);
  const strictDiff = restoredOk ? restored : normal();
  const rescueAllowed = trimming && strictDiff.status === BOOLEAN_OP_STATUS.Rejected &&
    strictDiff.violations.length === 1 &&
    strictDiff.violations[0]?.kind === INVARIANT_VIOLATION.TooFewVertices &&
    strictDiff.violations[0].ringIndex === 0;
  let diff = rescueAllowed ? differenceWithCollapsedTrimTriangle(alignedSubject, replicatedClip) : strictDiff;
  if (isOk(diff) && isMultiPolygonEmpty(diff.result)) return rescueAllowed ? { kind: 'rejected', stage: 'diff' } : { kind: 'empty' };
  if (trimming && !restoredOk && !(isOk(diff) && addsUp(diff.result))) {
    // 重なりを探すときも、丸めで壊れた共通部分を組み直している。引く側も同じく組み直さないと、
    // 見つけた重なりを解決できない。
    diff = settledDifference(alignedSubject, replicatedClip);
    if (isOk(diff) && !addsUp(diff.result)) return { kind: 'rejected', stage: 'add-up' };
    if (isOk(diff) && isMultiPolygonEmpty(diff.result)) return { kind: 'empty' };
  } else if (!restoredOk && !trimming && isOk(diff) && !addsUp(diff.result)) {
    return { kind: 'rejected', stage: 'add-up' };
  }
  if (!isOk(diff)) return { kind: 'rejected', stage: 'diff' };
  // 残りが 1 目盛り未満の幅の断片だけなら、面は全部覆われている。ただし、面にもとから細い断片が 1
  // つでもあれば、残りがその断片かもしれないので、そのまま返す。
  const hasWidth = ([outer]: GeoMultiPolygon[number]): boolean => ringHasOneCellWidth(outer!);
  if (trimming && !diff.result.some(hasWidth) && alignedSubject.every(hasWidth)) return { kind: 'empty' };

  const shape = subdivideLongEdges(
    keepPoints.length === 0 ? diff.result : restoreDroppedPoints(diff.result, keepPoints),
  );
  if (countLongEdgesInMultiPolygon(shape) > 0) return { kind: 'rejected', stage: 'long-edge' };
  return { kind: 'ok', shape, area: netLonLatArea(diff.result) };
}

/** {@link mergeAcrossSeam} の結果。 */
export type MergeAcrossSeamResult =
  | { readonly kind: 'ok'; readonly shape: GeoMultiPolygon; readonly area: number }
  | { readonly kind: 'rejected' };

/**
 * `base` に、`addition` のうち `within` の中にある部分を足して、保存できる形にする。`within` が
 * undefined なら全部足す。`keepPoints` は、集合演算で消えても辺へ戻す点。面積が合わなければ
 * 失敗とする。
 */
export function mergeAcrossSeam(
  base: GeoMultiPolygon,
  addition: GeoMultiPolygon,
  within: GeoMultiPolygon | undefined,
  keepPoints: readonly WorldCoordinate[],
): MergeAcrossSeamResult {
  const ref = referenceLonForMultiPolygon(base);
  const alignedBase = alignMultiPolygon(base, ref);
  let added: GeoMultiPolygon = alignMultiPolygon(addition, ref);
  if (within !== undefined) {
    const clipped = intersection(added, replicateAcrossSeam(alignMultiPolygon(within, ref), added));
    if (!isOk(clipped)) return { kind: 'rejected' };
    added = clipped.result;
  }
  const merged = union(alignedBase, added);
  if (!isOk(merged)) return { kind: 'rejected' };
  const overlap = intersection(alignedBase, added);
  if (!isOk(overlap)) return { kind: 'rejected' };
  const area = netLonLatArea(merged.result);
  const expected = netLonLatArea(alignedBase) + netLonLatArea(added) - netLonLatArea(overlap.result);
  if (!areasMatchWithinRounding(area, expected, perimeter(alignedBase) + perimeter(added))) return { kind: 'rejected' };
  const shape = subdivideLongEdges(restoreDroppedPoints(merged.result, keepPoints));
  if (countLongEdgesInMultiPolygon(shape) > 0) return { kind: 'rejected' };
  return { kind: 'ok', shape, area };
}

/**
 * 各断片を経度 `ref` の近くに揃えてから、すべて足す。揃えずに足すと、±180 度の境界をまたぐ断片が
 * 別の形になる。失敗したら undefined。
 */
export function uniteAcrossSeam(pieces: readonly GeoMultiPolygon[], ref: number): GeoMultiPolygon | undefined {
  let out: GeoMultiPolygon = EMPTY_MULTI_POLYGON;
  for (const piece of pieces) {
    const merged = union(out, alignMultiPolygon(piece, ref));
    if (!isOk(merged)) return undefined;
    out = merged.result;
  }
  return subdivideLongEdges(out);
}

/**
 * 座標の丸めだけでできる細片の幅の上限（度）。丸めた点は元の線から 1 目盛り以内にあり、丸めは 2
 * 回まで重なる。
 */
const ROUNDING_SLIVER_WIDTH = 2 / QUANTIZE_SCALE;

/** 多角形の全部の所が、座標の丸めで説明できる細さか（{@link isSliverPolygon}）。 */
export function isRoundingSliver(polygon: readonly GeoRing[]): boolean {
  return isSliverPolygon(polygon.map((ring) => ring.map((c) => [c.lon, c.lat] as const)), ROUNDING_SLIVER_WIDTH);
}

/** 点から多角形の境までの距離（度）。 */
function distanceToBoundary(point: WorldCoordinate, mp: GeoMultiPolygon): number {
  let best = Number.POSITIVE_INFINITY;
  for (const poly of mp) {
    for (const ring of poly) {
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        const dx = b.lon - a.lon;
        const dy = b.lat - a.lat;
        const length2 = dx * dx + dy * dy;
        const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((point.lon - a.lon) * dx + (point.lat - a.lat) * dy) / length2));
        best = Math.min(best, Math.hypot(point.lon - (a.lon + t * dx), point.lat - (a.lat + t * dy)));
      });
    }
  }
  return best;
}

/**
 * 差分を計算できないときの、代わりの判定。面積と、両方向の頂点の距離で見る。面積だけでは、
 * 長い細片につながった小さな土地を見落とす。
 *
 * - `subject` のはみ出した面積が、丸めの幅の中に収まる。
 * - `subject` の頂点が、`clip` の土地から細片の幅より離れていない。
 * - `subject` の中に入った `clip` の頂点が、`subject` の境から細片の幅より離れていない。
 */
function onlyRoundingSliverOutsideByVertices(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  margin: number,
): boolean {
  const replicated = replicateAcrossSeam(clip, subject);
  // 共通部分も、度のままでは輪を閉じられないことがある。面積の検算に限り、目盛りの整数で計算し
  // 直したものも使う。
  const common = settledIntersection(subject, replicated);
  if (!isOk(common)) return false;
  if (!areasMatchWithinRounding(netLonLatArea(subject), netLonLatArea(common.result), margin)) return false;
  for (const poly of subject) {
    for (const ring of poly) {
      for (const vertex of ring) {
        if (locatePointInMultiPolygon(vertex, replicated) === POINT_LOCATION.Outside &&
            distanceToBoundary(vertex, replicated) > ROUNDING_SLIVER_WIDTH) return false;
      }
    }
  }
  for (const poly of replicated) {
    for (const ring of poly) {
      for (const vertex of ring) {
        if (locatePointInMultiPolygon(vertex, subject) === POINT_LOCATION.Inside &&
            distanceToBoundary(vertex, subject) > ROUNDING_SLIVER_WIDTH) return false;
      }
    }
  }
  return true;
}

/** 揃えた `subject` から `clip` を引いた残りが、丸めで説明できる細片だけか。 */
function onlyRoundingSliverOutside(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  margin: number,
  fallbackWhenDegenerate: boolean,
): boolean {
  const rest = difference(subject, replicateAcrossSeam(clip, subject));
  if (!isOk(rest)) {
    return fallbackWhenDegenerate && onlyRoundingSliverOutsideByVertices(subject, clip, margin);
  }
  if (!areasMatchWithinRounding(netLonLatArea(rest.result), 0, margin)) return false;
  return rest.result.every(isRoundingSliver);
}

/**
 * `subject` の土地が、丸めの細片を除いて `clip` の中にあるか。縮む分は問わない。差分を計算できない
 * 形は、{@link onlyRoundingSliverOutsideByVertices} で確認する。
 */
export function landWithinRoundingOf(subject: GeoMultiPolygon, clip: GeoMultiPolygon): boolean {
  const ref = referenceLonForMultiPolygon(subject);
  const alignedSubject = alignMultiPolygon(subject, ref);
  const alignedClip = alignMultiPolygon(clip, ref);
  return onlyRoundingSliverOutside(
    alignedSubject,
    alignedClip,
    perimeter(alignedSubject) + perimeter(alignedClip),
    true,
  );
}

/**
 * 2 つの形が、座標の丸めの違いを除いて同じ土地か。面積の合計だけで判定すると、小さな土地を丸めの
 * 違いとみなしてしまう。集合演算が失敗したら false。
 */
export function sameLandAcrossSeam(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  const ref = referenceLonForMultiPolygon(a);
  const alignedA = alignMultiPolygon(a, ref);
  const alignedB = alignMultiPolygon(b, ref);
  const margin = perimeter(alignedA) + perimeter(alignedB);
  return (
    onlyRoundingSliverOutside(alignedA, alignedB, margin, false) &&
    onlyRoundingSliverOutside(alignedB, alignedA, margin, false)
  );
}

/**
 * 2 つの形の共通部分を、`clip` を経度 1 周ずつずらした位置ごとに返す。分けて返すのは、
 * 複製どうしが隣り合っていても、足し算で面積を測れるようにするため。入力は経度を揃えておく。
 * 失敗したら `undefined`。
 */
export function commonPartsAcrossSeam(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  intersect: typeof intersection = intersection,
  zeroTurnInter?: ReturnType<typeof intersection>,
  subjectBounds?: MpBounds,
  clipBounds?: MpBounds,
): GeoMultiPolygon[] | undefined {
  const sBounds = subjectBounds ?? boundsOfMp(subject);
  const cBounds = clipBounds ?? boundsOfMp(clip);
  const parts: GeoMultiPolygon[] = [];
  for (const turn of [-LONGITUDE_PERIOD, 0, LONGITUDE_PERIOD]) {
    if (turn === 0 && zeroTurnInter !== undefined) {
      if (!isOk(zeroTurnInter)) return undefined;
      parts.push(zeroTurnInter.result);
      continue;
    }
    if (turn !== 0 && shiftedBoundsApart(sBounds, cBounds, turn)) {
      parts.push(EMPTY_MULTI_POLYGON);
      continue;
    }
    const shifted = turn === 0
      ? clip
      : clip.map((poly) =>
          poly.map((ring) => ring.map((c) => createCoordinate(c.lon + turn, c.lat))),
        );
    const common = intersect(subject, shifted);
    if (!isOk(common)) return undefined;
    parts.push(common.result);
  }
  return parts;
}

/**
 * `subject` と `clip` の経度を揃えて、共通部分を返す。重なるかは、面積の差ではなく、
 * これが空かどうかで見る。面積の差で見ると、ごく小さい重なりを見落とす。
 */
export function commonPartsInFrameOf(subject: GeoMultiPolygon, clip: GeoMultiPolygon): GeoMultiPolygon[] | undefined {
  const ref = referenceLonForMultiPolygon(subject);
  return commonPartsAcrossSeam(alignMultiPolygon(subject, ref), alignMultiPolygon(clip, ref));
}

/**
 * 面 = 差分 + 共通部分 を確かめる。差分の計算の誤りを見つけるため、共通部分の面積と合算して比べる
 * （0 周目の共通部分は、複製が不要な通常経路では差分と同じ走査から取り出す）。古いデータの、
 * 断片が重なった面で失敗しないよう、面は正規化してから測る。
 */
function differenceAddsUp(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  diff: GeoMultiPolygon,
  intersect: typeof intersection,
  zeroTurnInter?: ReturnType<typeof intersection>,
  subjectBounds?: MpBounds,
  clipBounds?: MpBounds,
): boolean {
  const normalized = normalizedOf(subject);
  if (!normalized.ok) return false;
  const commons = commonPartsAcrossSeam(subject, clip, intersect, zeroTurnInter, subjectBounds, clipBounds);
  if (commons === undefined) return false;
  const removed = commons.reduce((sum, common) => sum + netLonLatArea(common), 0);
  return areasMatchWithinRounding(
    normalized.area,
    netLonLatArea(diff) + removed,
    normalized.perimeter + perimeter(clip),
  );
}

/**
 * 組み立てた形を読み直した面積が、差分の面積と合うか。読み直すときは隣り合う頂点を
 * 短いほうでつなぐので、点を戻せていない形はここで面積が変わる。
 */
export function shapeKeepsArea(
  shape: Shape,
  vertices: readonly Vertex[],
  expectedArea: number,
): boolean {
  const readBack = resolveLeafShape(shape, createVertexStore(vertices));
  if (readBack === undefined) return false;
  const aligned = alignMultiPolygon(readBack);
  return areasMatchWithinRounding(netLonLatArea(aligned), expectedArea, perimeter(aligned));
}
