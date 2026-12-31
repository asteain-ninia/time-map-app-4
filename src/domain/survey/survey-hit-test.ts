// 測量の線の当たり判定。
//
// 1 回の測量は、正距円筒の線と大円の線の 2 本を描く。どちらに当たっても、同じ測量の id を返す。
// 削除するときは 2 本とも消える。
//
// 線の形は、描画と同じ `greatCirclePath` と `equirectangularPath` で作る。別の近似を使うと、
// 見えている線をクリックしても当たらない所ができる。
//
// 画面では、経度も緯度も 1 度が `zoom` px になる。だから許容範囲を度に直せば、描画の変換を
// 使わずに、画面の px と同じ判定になる。
//
// 線の経度は連続した値で持つ（+179 度から −179 度への線は 179〜181 度）。描画は 360 度ずつずらした
// 写しを並べるので、クリックした点もずらしながら、重なる写しごとに距離を測る。

import type { WorldCoordinate } from '../coordinate';

import { equirectangularPath, greatCirclePath } from './great-circle-path';
import type { SurveyLine } from './survey-state';

/** 線に当たったとみなす、画面上の距離の上限（px）。 */
export const SURVEY_LINE_HIT_TOLERANCE_PX = 8;

/** 経度 1 周の角度（度）。複製の間隔として使う。 */
const LONGITUDE_PERIOD_DEG = 360;

/** 1 本の測量線に当たったときの記録。近い順に並べるため距離も保持する。 */
export interface SurveyLineHit {
  /** 当たった測量の id。2 本の線のどちらに当たっても同じ値になる。 */
  readonly lineId: number;
  /** クリックした点から、その測量の 2 本の線のうち近いほうまでの距離（画面 px）。 */
  readonly distancePx: number;
}

/**
 * クリックした点 `point`（連続した経度）に当たる測量を、近い順に返す。無ければ空の配列。
 *
 * - 1 つの測量は、2 本のうち近いほうの距離で並べる。距離が同じなら、id が小さいほうを先にする。
 * - 2 件以上あっても、1 件に絞らない。右クリックのメニューが、全部を出す。
 * - `pxPerDegree` が 0 以下か有限でなければ、空の配列を返す。地図の大きさがまだ
 *   決まっていないときである。
 */
export function surveyLinesAt(
  lines: readonly SurveyLine[],
  point: WorldCoordinate,
  pxPerDegree: number,
  tolerancePx: number = SURVEY_LINE_HIT_TOLERANCE_PX,
): SurveyLineHit[] {
  if (
    lines.length === 0 ||
    !Number.isFinite(pxPerDegree) ||
    pxPerDegree <= 0 ||
    !Number.isFinite(tolerancePx) ||
    tolerancePx < 0 ||
    !Number.isFinite(point.lon) ||
    !Number.isFinite(point.lat)
  ) {
    return [];
  }
  const toleranceDeg = tolerancePx / pxPerDegree;
  const hits: SurveyLineHit[] = [];
  for (const line of lines) {
    const distDeg = Math.min(
      distanceToPolylineDeg(point, equirectangularPath(line.start, line.end)),
      distanceToPolylineDeg(point, greatCirclePath(line.start, line.end)),
    );
    if (distDeg <= toleranceDeg) {
      hits.push({ lineId: line.id, distancePx: distDeg * pxPerDegree });
    }
  }
  hits.sort((a, b) => a.distancePx - b.distancePx || a.lineId - b.lineId);
  return hits;
}

/**
 * ずらした写しを数える上限。異常な入力から守る。ふつうは 3〜4 個で、何周も動かして測った線でも
 * 届かない。
 */
const MAX_REPLICAS = 64;

/**
 * クリックした点から折れ線までの、いちばん短い距離（度）。点の経度を 360 度ずつずらし、
 * 折れ線の経度の範囲に入るものと、その両外側の 1 個ずつだけを測る。それより外は、
 * 離れるほど遠くなる。
 *
 * 数える範囲は、許容範囲では広げない。縮小すると許容範囲が何千度にもなり、数の上限を超えて、
 * 線の真上でも当たらなくなる。
 */
function distanceToPolylineDeg(point: WorldCoordinate, path: readonly WorldCoordinate[]): number {
  if (path.length === 0) return Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const p of path) {
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  if (!Number.isFinite(minLon) || !Number.isFinite(maxLon)) return Infinity;
  // `point.lon + 360k` が `minLon`〜`maxLon` に入る整数 k の範囲を、両外側へ 1 個ずつ広げる。
  const kMin = Math.ceil((minLon - point.lon) / LONGITUDE_PERIOD_DEG) - 1;
  const kMax = Math.floor((maxLon - point.lon) / LONGITUDE_PERIOD_DEG) + 1;
  // 巨大な経度によって整数の精度が不足する異常な入力では計測しない。
  if (!Number.isSafeInteger(kMin) || !Number.isSafeInteger(kMax) || kMax - kMin > MAX_REPLICAS) {
    return Infinity;
  }
  let best = Infinity;
  for (let k = kMin; k <= kMax; k += 1) {
    const px = point.lon + k * LONGITUDE_PERIOD_DEG;
    const py = point.lat;
    if (path.length === 1) {
      const only = path[0]!;
      best = Math.min(best, Math.hypot(px - only.lon, py - only.lat));
      continue;
    }
    for (let i = 0; i + 1 < path.length; i += 1) {
      const a = path[i]!;
      const b = path[i + 1]!;
      best = Math.min(best, distanceToSegment(px, py, a.lon, a.lat, b.lon, b.lat));
    }
  }
  return best;
}

/** 点 (px, py) から線分 (ax, ay)–(bx, by) までの距離。単位は、渡した座標と同じ。 */
function distanceToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
