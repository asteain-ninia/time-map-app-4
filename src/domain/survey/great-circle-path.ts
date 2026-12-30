// 測量線の大圏の経路を折れ線にする。大圏は正距円筒図法の地図では曲線になるので、
// 球面線形補間（slerp）で途中の点を取る。距離はここでは計算せず、`greatCircleDistanceKm` が求める。

import type { WorldCoordinate } from '../coordinate';
import { shortestLonDeltaDeg, unwrapLonSequence, wrapLonDeg } from '../geo/longitude';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** 対蹠点に近い弧に対する補間区間数の既定の上限。 */
export const MAX_PATH_SEGMENTS = 256;
/** 最小の区間数。非常に短い線でも少なくとも 1 区間として描画する。 */
export const MIN_PATH_SEGMENTS = 1;
/** 区間数を自動決定するときに使う、1 区間あたりの中心角（度）。 */
export const DEGREES_PER_SEGMENT = 2;

/**
 * slerp を使える |sin(ω)| の最小値。ω が 0 か π に近いと、割る数が 0 に近づき、
 * 途中の点が極のほうへ飛ぶ。`Math.sin(π)` は 0 ではなく約 1.22e-16 なので、0 との比較では
 * 見分けられない。
 *
 * これより小さければ、両端を直線で結ぶ。地球の反対側の 2 点には最短の経路が無限にあり、
 * 正しい曲がり方は決まらない。1e-9 は約 5.7e-8 度にあたり、クリックで指せる細かさよりずっと
 * 小さい。
 */
export const SLERP_MIN_SIN = 1e-9;

/**
 * 中心角（度）に応じた区間の数。{@link DEGREES_PER_SEGMENT} 度ごとに 1 区間とし、[{@link
 * MIN_PATH_SEGMENTS}, {@link MAX_PATH_SEGMENTS}] に収める。
 */
export function segmentCountForAngle(centralAngleDeg: number): number {
  if (!Number.isFinite(centralAngleDeg) || centralAngleDeg <= 0) {
    return MIN_PATH_SEGMENTS;
  }
  const n = Math.ceil(centralAngleDeg / DEGREES_PER_SEGMENT);
  return Math.min(MAX_PATH_SEGMENTS, Math.max(MIN_PATH_SEGMENTS, n));
}

/** 緯度・経度（度）を球面上の単位ベクトルに変換する。 */
function toUnitVector(coord: WorldCoordinate): [number, number, number] {
  const lat = coord.lat * DEG_TO_RAD;
  const lon = coord.lon * DEG_TO_RAD;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lon), cosLat * Math.sin(lon), Math.sin(lat)];
}

/** 単位ベクトルを緯度・経度（度）に戻す。 */
function toLonLat(v: [number, number, number]): WorldCoordinate {
  const [x, y, z] = v;
  const lat = Math.asin(clamp(z, -1, 1)) * RAD_TO_DEG;
  const lon = Math.atan2(y, x) * RAD_TO_DEG;
  return { lon, lat };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** 2 座標間の中心角（ラジアン）を数値的に安定な方法で求める。 */
function centralAngleRad(a: WorldCoordinate, b: WorldCoordinate): number {
  const va = toUnitVector(a);
  const vb = toUnitVector(b);
  const dot = clamp(va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2], -1, 1);
  // 外積の大きさを使うと、小さな弧でも大きな弧でも安定した角度が得られる。
  const cx = va[1] * vb[2] - va[2] * vb[1];
  const cy = va[2] * vb[0] - va[0] * vb[2];
  const cz = va[0] * vb[1] - va[1] * vb[0];
  const crossMag = Math.sqrt(cx * cx + cy * cy + cz * cz);
  return Math.atan2(crossMag, dot);
}

/**
 * `a` から `b` までの大圏の点（両端を含む）。最初は必ず `a`、最後は `b` と同じ地点になる。経度は
 * `a.lon` から連続した値にするので、日付変更線をまたいでも線が切れない。
 *
 * `segments` を省略すると、区間の数を長さから決める。
 */
export function greatCirclePath(
  a: WorldCoordinate,
  b: WorldCoordinate,
  segments?: number,
): WorldCoordinate[] {
  // 経度を [-180, 180) に収めてから計算し、最後に周の分を戻す。800 度のような大きい値のままだと
  // 精度が落ち、何周目で押したかで区間の数が変わることがある。
  const aFoldLon = wrapLonDeg(a.lon);
  const turnOffset = a.lon - aFoldLon; // 360 の整数倍（浮動小数点誤差を含む）。
  const aLocal: WorldCoordinate = { lon: aFoldLon, lat: a.lat };
  const bLocalLon = aFoldLon + shortestLonDeltaDeg(aFoldLon, b.lon);
  const bLocal: WorldCoordinate = { lon: bLocalLon, lat: b.lat };

  const omega = centralAngleRad(aLocal, bLocal);
  const n =
    segments !== undefined && segments >= MIN_PATH_SEGMENTS
      ? Math.floor(segments)
      : segmentCountForAngle(omega * RAD_TO_DEG);

  // 2 点が同じ所か、地球のほぼ反対側にあるときは、直線で結ぶ（{@link SLERP_MIN_SIN}）。
  const sinOmega = Math.sin(omega);
  if (omega === 0 || Math.abs(sinOmega) < SLERP_MIN_SIN) {
    return continuousLon([aLocal, bLocal], aFoldLon, turnOffset);
  }

  const va = toUnitVector(aLocal);
  const vb = toUnitVector(bLocal);
  const raw: WorldCoordinate[] = [];
  for (let i = 0; i <= n; i += 1) {
    const t = i / n;
    if (i === 0) {
      raw.push(aLocal);
      continue;
    }
    if (i === n) {
      raw.push(bLocal);
      continue;
    }
    const f0 = Math.sin((1 - t) * omega) / sinOmega;
    const f1 = Math.sin(t * omega) / sinOmega;
    const v: [number, number, number] = [
      f0 * va[0] + f1 * vb[0],
      f0 * va[1] + f1 * vb[1],
      f0 * va[2] + f1 * vb[2],
    ];
    raw.push(toLonLat(v));
  }
  return continuousLon(raw, aFoldLon, turnOffset);
}

/**
 * 点の経度を `baseLon` から始まる連続した値に直し、`turnOffset`（360 度の整数倍）を足して、
 * 始点の経度を押した値に合わせる。
 */
function continuousLon(
  points: readonly WorldCoordinate[],
  baseLon: number,
  turnOffset: number,
): WorldCoordinate[] {
  if (points.length === 0) {
    return [];
  }
  const seq: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    if (p === undefined) {
      continue;
    }
    seq.push(i === 0 ? baseLon : p.lon);
  }
  const unwrapped = unwrapLonSequence(seq);
  const out: WorldCoordinate[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const lon = unwrapped[i];
    if (p === undefined || lon === undefined) {
      continue;
    }
    out.push({ lon: lon + turnOffset, lat: p.lat });
  }
  return out;
}

/**
 * 地図の上の直線。正距円筒の距離にあたる。終点の経度は始点から短いほうに置くので、
 * 日付変更線をまたいでも遠回りしない。
 */
export function equirectangularPath(
  a: WorldCoordinate,
  b: WorldCoordinate,
): WorldCoordinate[] {
  const endLon = a.lon + shortestLonDeltaDeg(a.lon, b.lon);
  return [
    { lon: a.lon, lat: a.lat },
    { lon: endLon, lat: b.lat },
  ];
}
