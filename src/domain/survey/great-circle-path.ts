// 測量線の大圏（測地線）最短経路を折れ線として生成する処理である（U37、FR-15）。
// フレームワークに依存しない純粋なドメインロジックである。
//
// FR-15 で描画すべき測量線は大圏の最短経路である。正距円筒図法の地図上では極のほうへ曲がる
// 曲線になるため、大圏上の点を球面線形補間（slerp）で補間し、折れ線として描画する。
// 短い線では処理量を抑え、長い線では滑らかになるよう、中心角の長さに応じて区間数を決める
// （仕様 §4.3）。
//
// 単一の真実源を保つ（教訓 §4 / §5.30）。ここでは大圏距離を計算しない。
// 距離の計算は U04 の `greatCircleDistanceKm` が担う。ここでは同じ大圏上に中間点を
// 配置するだけである。2 つの定義がずれないよう、テストで「折れ線の長さ ≈ U04 の大圏距離」を確認する
// （仕様 §4.3 定義のドリフト防止）。また、±360° の折り返し処理も再実装しない。
// 描画用の連続した経度の並びは U04 の `unwrapLonSequence` で生成する（技術方針 R3）。
//
// 緯度には周期性がない（FR-05）。日付変更線を持つのは経度だけであり、緯度は通常の球面座標として
// 補間し、範囲内に折り返さない。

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
 * slerp が数値的に安定して使える |sin(ω)| の最小値（L8 の根本修正）。
 * slerp の重みは `sin((1−t)·ω)/sin(ω)` と `sin(t·ω)/sin(ω)` である。
 * ω → 0 または ω → π になると分母の `sin(ω)` が 0 に近づき、重みが発散して補間点が極のほうへ
 * 飛んでしまう。
 *
 * ちょうど 0 かどうかを検査するだけでは不十分である。対蹠点に近い 2 点では ω ≈ π となり、
 * `Math.sin(π) ≈ 1.22e-16` のように 0 ではないが極めて小さい値になる。
 * そのため `omega === 0 || sinOmega === 0` の判定は通ってしまい、経路が壊れる。
 * そもそも対蹠点に近い大圏には最短経路が無限にあり、正しい曲がり方は定まらない。
 *
 * この許容値より小さい場合は、ちょうど 0 のときと同じく、両端点を結ぶだけの直線を代わりの値として
 * 返す。1e-9 は ω が 0° または 180° から約 5.7e-8° 以内であることに相当する。
 * 利用者がクリックで指定できる近さをはるかに下回るため、通常の弧が劣化することはない。
 */
export const SLERP_MIN_SIN = 1e-9;

/**
 * 中心角 `centralAngleDeg`（度）の弧に対する区間数を自動決定する。
 * およそ {@link DEGREES_PER_SEGMENT}° ごとに 1 区間とし、[{@link MIN_PATH_SEGMENTS},
 * {@link MAX_PATH_SEGMENTS}] の範囲に収める。0° の弧（同一の端点）でも最小値を返し、
 * 呼び出し側が常に有効な折れ線を受け取れるようにする。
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
 * `a` から `b` までの大圏上の補間点を返す（両端点を含む）。経度は連続した値として保持する。
 * 各補間点の経度を U04 の `unwrapLonSequence` で連続した値に直し、`a.lon` の近くから最短の差分ずつ
 * 進むようにする。これにより、日付変更線をまたぐ経路でも ±180° で跳ね返らず、
 * 1 本の連続した線になる（FR-14 折り返し非分断）。スクロール後のどの位置でも見えるようにするのは、
 * U17 の描画側の複製処理が担う。
 *
 * slerp のつぶれた入力を扱う（仕様 §4.6 退化入力）。
 * - 同一の端点（0° の弧）の場合は、NaN を出さずに 2 つの端点を返す。
 * - 折れ線の端点がクリック地点と一致するよう、結果は常に厳密に `a` で始まり `b` で終わる
 *   （受け入れ基準 3 / §4.7）。
 *
 * `segments` を省略した場合は区間数を自動決定する。呼び出し側（テストなど）から
 * 上書きすることもできる。
 */
export function greatCirclePath(
  a: WorldCoordinate,
  b: WorldCoordinate,
  segments?: number,
): WorldCoordinate[] {
  // 始点を基準にした座標系で計算する。端点の経度を範囲 [-180, 180) に収め、小さな絶対値で中心角と
  // slerp を計算する。これにより、両端点を +360k ずらしても経路の形と区間数が変わらない（AC-2）。
  // 800° のような生の値で中心角を計算すると浮動小数点精度が落ち、自動決定の区間数が 1
  // ずれることがある。先に範囲 [-180, 180) に収めればその影響を避けられる。
  //
  // 最後に出力のすべての経度へ周回分のオフセットを足し戻し、描画される始点の経度を、
  // クリックされた値 `a.lon` に厳密に一致させる。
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

  // 0° の弧、または対蹠点に近い場合（ω ≈ π）は、slerp の分母 sin(ω) が 0 になるか極めて小さくなる。
  // そのまま割ると補間点が極へ飛んでしまう（L8）。`Math.sin(π) ≈ 1.22e-16 ≠ 0` なので、
  // ちょうど 0 かどうかを調べるだけでは対蹠点付近を見逃す。代わりに |sin(ω)| を許容値と比較する。
  // 該当する場合は両端点だけを結ぶ直線（曲がりのない線）を代わりの値として返す。
  // 結果は `a` の経度を基準にした連続座標 `[a, b]` になる。
  // 対蹠点に近い大圏には一意の最短経路がないため、特定の曲がり方を正とする必要もない。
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
 * 始点基準の範囲 [-180, 180) の座標系で計算した点列を連続した経度の並びに直し、
 * `turnOffset` を足し戻して元のクリック座標系に戻す。
 * - 最初の経度を `baseLon`（範囲 [-180, 180) に収めた始点の経度）に固定し、
 *   残りを U04 の `unwrapLonSequence` で連続した値に直す。
 *   隣接する点同士が符号付きの最短差分になり、日付変更線をまたいでも 1 本の折れ線になる（FR-14）。
 * - すべての経度に `turnOffset`（360° の整数倍。始点の周回数に相当する）を足す。
 *   これにより、描画される始点の経度がクリックされた値 `a.lon` と厳密に一致する。
 *   表示と描画の 360° ずれを防ぎ、±360k の周回に対して経路の形を完全に不変にする（AC-2）。
 *
 * 緯度は変更せずにそのまま通す。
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
 * 地図平面（正距円筒図法）上の 2 点を結ぶ直線。始点を固定し、終点を最短差分だけ離れた連続した経度に
 * 置いた 2 端点だけの折れ線である。正距円筒距離に対応する線であり、大圏の曲線とは異なるスタイルで
 * 描画する（仕様 §4.3 / FR-15）。終点の経度を始点からの最短差分で決めるため、
 * 日付変更線をまたいでも遠回りせず 1 本の線になる。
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
