// 面から別の形を引いて、保存できる形にする処理（B108・B105 と、重なりの解決の削り）。
//
// 引いた結果を記録に書く経路はここを通す（開発ガイド §5.44）。やることは 3 つある。
//   1. 引く形を、面の全部の周で引く。整列は基準 ±180 の窓の片側にしか置かないので、窓の外へ出ている
//      片や幅いっぱいの片と重なる部分は 1 周ずれて離れた形に見え、引かれない（B108）。
//   2. 引けたことを、別の計算で確かめる。面 = 差分 + 共通部分。差分の誤りを差分の結果と比べても
//      見つからない。引く形が面の外へはみ出す正当な場合があるので（所属変更）、引く形の面積とは
//      比べない。
//   3. 保存できる形へ戻す。集合演算が一直線上の点を消すと、幅の広い面の辺が経度 180 度以上の
//      1 本になり、読み直すと別の形になる（B105）。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  alignMultiPolygon,
  LONGITUDE_PERIOD,
  referenceLonForMultiPolygon,
  replicateAcrossSeam,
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
       * `diff`: 集合演算が失敗した（残りの形を計算できない）。`add-up`: 面 = 差分 + 共通部分 が
       * 合わない（B108 の検算。残りの面積が合わない）。`long-edge`: 点を打ち直しても経度 180
       * 度以上の辺が残った。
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

/** 浮動小数点の足し算の誤差ぶん（度²）。 */
const AREA_FLOAT_MARGIN = 1e-9;

/**
 * 2 つの面積の差が、座標の丸めの違いだけと言えるか。頂点を 1 格子ずらしても面積の変化は「周の長さ
 * ×格子の幅」を超えないので、これを上限にする。面積に比例する許容値にすると、大きな面で小さな子の
 * 分が丸ごと消えても通ってしまう。
 */
export function areasMatchWithinRounding(a: number, b: number, perimeterDeg: number): boolean {
  return Math.abs(a - b) <= perimeterDeg / QUANTIZE_SCALE + AREA_FLOAT_MARGIN;
}

/**
 * `subject` から `clip` を引いて保存できる形にする。`keepPoints` は集合演算が消しても辺へ戻す点
 * （ふつうは `subject` の頂点。同じ座標へ戻せば同じ id に当たる）。
 *
 * 入力は `resolveLeafShape` の出力のように、どの周にあってもよい。結果は 1 つの連続の枠にある。
 */
export function subtractAcrossSeam(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  keepPoints: readonly WorldCoordinate[],
  clipBoundaryPoints?: readonly WorldCoordinate[],
  options?: { readonly allowCollapsedTrimTriangle?: boolean },
): SubtractAcrossSeamResult {
  const ref = referenceLonForMultiPolygon(subject);
  const alignedSubject = alignMultiPolygon(subject, ref);
  const alignedClip = alignMultiPolygon(clip, ref);
  const replicatedClip = replicateAcrossSeam(alignedClip, alignedSubject);
  const normal = () => difference(alignedSubject, replicatedClip);
  const restored = clipBoundaryPoints !== undefined && clipBoundaryPoints.length > 0
    ? differenceWithClipBoundary(alignedSubject, replicatedClip, clipBoundaryPoints)
    : undefined;
  // 丸めで壊れた差分の救済（B463 と、下の B457 の組み直し）は、形の確定を行う競合解決と、直轄領の作成（B641）が
  // 使う。B198 の共有候補の試し引き等は厳密なまま。
  const trimming = options?.allowCollapsedTrimTriangle === true;
  const addsUp = (rest: GeoMultiPolygon): boolean =>
    differenceAddsUp(alignedSubject, alignedClip, rest, trimming ? settledIntersection : intersection);
  // 優先面の元の頂点を戻すには、通常の量子化・不変条件と差分の検算も通る必要がある。
  // 戻すことでそれらを通らなくなった形では、以前どおりの差分に戻す。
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
    // 重なりの検出は、丸めで壊れた共通部分も組み直して結果を返す（B457）。削りも同じ組み直しで減算する。
    // 減算できなければ、見つけた重なりをどちらの面を残しても解決できない。
    diff = settledDifference(alignedSubject, replicatedClip);
    if (isOk(diff) && !addsUp(diff.result)) return { kind: 'rejected', stage: 'add-up' };
    if (isOk(diff) && isMultiPolygonEmpty(diff.result)) return { kind: 'empty' };
  } else if (!restoredOk && !trimming && isOk(diff) && !addsUp(diff.result)) {
    return { kind: 'rejected', stage: 'add-up' };
  }
  if (!isOk(diff)) return { kind: 'rejected', stage: 'diff' };
  // 残りが丸めでできた幅 1 目盛り未満の片だけなら、削る面は全部覆われている（B921）。削る面に
  // もとから細い片（飛び地など）が 1 つでもあれば、残りがその片かもしれないので、そのまま返す。
  const hasWidth = ([outer]: GeoMultiPolygon[number]): boolean => ringHasOneCellWidth(outer!);
  if (trimming && !diff.result.some(hasWidth) && alignedSubject.every(hasWidth)) return { kind: 'empty' };

  const shape = subdivideLongEdges(restoreDroppedPoints(diff.result, keepPoints));
  if (countLongEdgesInMultiPolygon(shape) > 0) return { kind: 'rejected', stage: 'long-edge' };
  return { kind: 'ok', shape, area: netLonLatArea(diff.result) };
}

/** {@link mergeAcrossSeam} の結果。 */
export type MergeAcrossSeamResult =
  | { readonly kind: 'ok'; readonly shape: GeoMultiPolygon; readonly area: number }
  | { readonly kind: 'rejected' };

/**
 * `base` に、`addition` のうち `within` の中にある部分を足して、保存できる形にする（州がなくなった年の土地を国へ
 * 返す。`return-land.ts`）。`within` が undefined なら `addition` を全部足す。`keepPoints` は集合演算で消えても辺に
 * 戻す点。結果は `base` と同じ連続の枠に収まる。足し算が合わない（面積が `base` ＋ 足した分 − 重なり にならない）なら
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
 * 経度 `ref` を基準とした枠に、各片を 1 つずつ揃えてから全部足す。揃える前に足すと、経度 180 度をまたぐ片
 * （へこみのある形など）が代表値の座標のまま合わさり、別の形になる。集合演算が失敗したら undefined を返す。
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
 * 座標の丸めだけでできる片の幅の上限（度）。丸めた点は元の線から 1 目盛り以内にあり、丸めは 2 回まで重なる（州と国の
 * 境の交点と、それを使った加算）。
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
 * 差分が退化して計算できないときの代わりの判定。斜めの切り口の角を目盛りへ丸めると、元の外へ出る
 * 細片の頂点が目盛りの上で重なって輪が潰れ、差分計算そのものが拒否される。面積（共通部分と
 * 比べてはみ出しが丸めの幅の中か）と、両方向の頂点の距離で判定する。具体的には、`subject` の頂点は
 * `clip` の土地から細片の幅より離れておらず、`subject` の中に入った `clip` の頂点は `subject` の
 * 境から細片の幅より離れていないかを見る。面積だけでは長い細片につながった小さな土地を
 * 見落とすので、頂点の距離を併用する。
 */
function onlyRoundingSliverOutsideByVertices(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  margin: number,
): boolean {
  const replicated = replicateAcrossSeam(clip, subject);
  // 別の年の交点が加わった辺は、差と同じく共通部分も度単位では輪を閉じられない
  // ことがある。面積の検算に限り、目盛りの整数で計算し直した共通部分も使う。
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

/** 整列済みの `subject` から `clip` を引いた残りが、座標の丸めで説明できる細片だけか。 */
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
 * `subject` の土地が、丸めの細片を除いて `clip` の中にあるか。削った形が元の土地の外へ出ていないかを
 * 見る片方向の判定で、縮む分は問わない。細片が潰れて差分が計算できない形では、面積と頂点の距離で
 * 代わりに見る（{@link onlyRoundingSliverOutsideByVertices}）。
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
 * 2 つの形が、座標の丸めの違いを除いて同じ土地か。どちらから引いても、残るのが丸めで説明できる細い片だけのとき真。
 * 面積の合計だけで判定すると、終わった州の跡のような小さな土地を丸めの違いと見なしてしまう。集合演算が失敗したら
 * false。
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
 * 2 つの形の共通部分を、`clip` の周ごとに返す。整列は基準 ±180 の窓の片側にしか置かないので、1 周ずれた
 * 所の重なりは写しと比べないと検出できない。周ごとに分けて返すのは、写しどうしが隣り合う形でも足し算で
 * 測れるようにするため。入力は同じ基準へ揃えておく。集合演算（`intersect`）が失敗したら `undefined` を
 * 返す。
 */
export function commonPartsAcrossSeam(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  intersect: typeof intersection = intersection,
): GeoMultiPolygon[] | undefined {
  const parts: GeoMultiPolygon[] = [];
  for (const turn of [-LONGITUDE_PERIOD, 0, LONGITUDE_PERIOD]) {
    const shifted = clip.map((poly) =>
      poly.map((ring) => ring.map((c) => createCoordinate(c.lon + turn, c.lat))),
    );
    const common = intersect(subject, shifted);
    if (!isOk(common)) return undefined;
    parts.push(common.result);
  }
  return parts;
}

/**
 * `subject` と `clip` を `subject` の枠へ揃えて、共通部分を返す（{@link commonPartsAcrossSeam}）。2 つが重なるかは、
 * 面積の差でなく、これが空かどうかで見る。面積の差で見ると、ごく小さい子（例: 1500 平方度の直轄領の中の
 * 0.001×0.001 度）を「重ならない」と読む。
 */
export function commonPartsInFrameOf(subject: GeoMultiPolygon, clip: GeoMultiPolygon): GeoMultiPolygon[] | undefined {
  const ref = referenceLonForMultiPolygon(subject);
  return commonPartsAcrossSeam(alignMultiPolygon(subject, ref), alignMultiPolygon(clip, ref));
}

/**
 * 面 = 差分 + 共通部分 を確認する。共通部分は ±360 の写しごとに測る。差分の複製の処理を通さないのは、
 * その処理の誤りをここで検出するため。面は正規化してから測る（古いデータの重なった片で誤って
 * 失敗させないため）。
 */
function differenceAddsUp(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  diff: GeoMultiPolygon,
  intersect: typeof intersection,
): boolean {
  const normalized = union(subject, EMPTY_MULTI_POLYGON);
  if (!isOk(normalized)) return false;
  const commons = commonPartsAcrossSeam(subject, clip, intersect);
  if (commons === undefined) return false;
  const removed = commons.reduce((sum, common) => sum + netLonLatArea(common), 0);
  return areasMatchWithinRounding(
    netLonLatArea(normalized.result),
    netLonLatArea(diff) + removed,
    perimeter(normalized.result) + perimeter(clip),
  );
}

/**
 * 組み立てた形を読み直した面積が、差分の面積と合うか。読み直しは隣り合う頂点を最短方向で繋ぐので、
 * 打ち直せていない形はここで面積が変わる。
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
