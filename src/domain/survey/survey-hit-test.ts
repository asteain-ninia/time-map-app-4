// 測量の線の当たり判定（増分 8C の中身 2・4 / 設計書 §E.1 の V15）。
//
// 1 回の測量は正距円筒の線（直線）と大円の線（曲線）の 2 本を描く。
// 右クリックで線を削除するとき、利用者がどちらをクリックするかは分からない。
// そのため、どちらに当たっても同じ測量の id を返す。削除されるのは 2 本の組である。
// 判定条件は、クリックした点から線分までの画面上の距離が 8px 以下であることである。
//
// 描いたものと当たり判定の対象を同じにする（教訓 5.29）。
// 線の形状は描画（`ui/survey/survey-batch`）と同じ `greatCirclePath` と `equirectangularPath` から
// 作る。別の近似を使うと、画面に見えている線をクリックしても当たらない箇所が生じる。
//
// 画面の px を世界座標の度に換算するとき、描画層を参照しない。
// 正距円筒の画面変換（`render/vtransform.worldToScreen`）は経度・緯度とも 1 度 = `zoom` px の等方な
// 一次変換である。このため、画面上の距離は度での距離に zoom を掛けた値に等しい。
// したがって、この関数は 1 度が何 px か（カメラの zoom）だけを受け取り、許容値を度に換算して世界
// 座標上で距離を測る。純粋なドメイン層のまま、画面の 8px と同じ判定になる。
//
// 日付変更線付近の扱い（増分 8C の中身 4）。線の経度は連続した経度で保持している。
// たとえば +179° から −179° へ測った線は 179°〜181° に描かれる。
// 描画では ±360° の複製を並べるため、地図の左端に見えているのは −181°〜−179° の複製である。
// クリックした点の経度に 360° の整数倍を加減して、線の経度の範囲に重なる複製ごとに距離を測る。

import type { WorldCoordinate } from '../coordinate';

import { equirectangularPath, greatCirclePath } from './great-circle-path';
import type { SurveyLine } from './survey-state';

/**
 * 線に当たったとみなす、クリックした点から線分までの画面上の距離の上限（px）。
 * 設計書 §E.1 の V15 による。
 */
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
 * クリックした点 `point`（連続した経度）に当たる測量線を近い順に返す。
 * どれにも当たらなければ空配列を返す。教訓 5.18 により、空配列は「当たらなかった」を表す正しい
 * 値である。
 *
 * - 1 つの測量は、2 本の線のどちらに当たっても 1 件として数え、近いほうの距離で並べる。
 * - 距離が同じなら古い線（id が小さい線）を先にして、並び順が毎回同じになるようにする。
 * - どれか 1 件に絞らない。交差や重なりで 2 件以上返った場合は、呼び出し側（右クリックの
 *   メニュー）がすべてを表示する。設計書 §E.1 の V15 の 3「勝手に決めない」に従う。
 * - `pxPerDegree`（カメラの zoom）が 0 以下または有限でない場合は空配列を返す。
 *   地図の寸法がまだ計測されていない状況では距離を定義できないため、当たらない扱いとする。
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
 * 線の経度の幅で数えた複製数の上限。異常な入力に対する保護として設ける。
 * 通常の線は 1 周（360°）に収まり、数えるのは 3〜4 個である。
 * 地図を何周もパンして測った線でもこの数には達しない。
 */
const MAX_REPLICAS = 64;

/**
 * クリックした点から折れ線までの最短距離（度）を返す。クリックした点の経度を 360° ずつずらした
 * 複製のうち、最短になりうるものだけを測る。対象は、折れ線の経度の範囲に入る複製と、
 * その両外側で最も近い 1 個ずつである（増分 8C の手直し / GPT #3）。
 *
 * 範囲の外の複製は、外へ離れるほど折れ線のどの点からも経度の差が大きくなり、緯度の差は変わらない。
 * そのため、両外側で最も近い 1 個より近くなることはない。
 * 旧版は許容値で範囲を広げて複製を数えていた。そのため、倍率がごく小さくて許容値が何千度にもなると
 * 数が上限を超え、線の真上をクリックしても当たらなかった。
 * 数える範囲は線の経度の幅だけで決まり、許容値には依存しない。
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
  // `point.lon + 360k ∈ [minLon, maxLon]` を満たす整数 k の範囲を、両外側へ 1 個ずつ広げる。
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

/** 点 (px, py) から線分 (ax, ay)–(bx, by) までの距離を返す。単位は入力座標と同じである。 */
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
