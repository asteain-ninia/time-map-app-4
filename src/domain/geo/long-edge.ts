// Domain layer (U05 / geo): **1 辺で経度 180 度以上を渡る辺** の検出（N-51 / 技術方針 §6.8）。
//
// **なぜ 1 か所に置くのか**（増分 3 の手直し A5 / 反証 #4 / GPT #7）。保存形式は
// 「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、**1 辺で
// 180 度以上を渡る形は保存して読み直すと必ず別の形になる**。これは不具合ではなく保存形式の
// 恒久的な表現限界なので、**書く側で止めるか、点を打ち直すしかない**（技術方針 §6.8）。
//
// ところが増分 3 の時点で、この関門は **追加の道具にしか無かった**。編集で頂点を大きく
// 引きずる／ナイフで切る／結合する／穴をあける／リングを足す、のどれを通っても素通りする
// ので、「追加では断られる形が、編集では作れてしまう」という食い違いが残っていた。
// そこで述語をここへ移し、**追加も編集も同じ 1 本を呼ぶ**（教訓 5.29 単一真実源）。
//
// **入力は「連続経度」の列である。** [-180,180) へ畳んだ代表値の列に掛けてはいけない。
// 継ぎ目をまたぐ正しい形（179° → −179°）は代表値では 358° の差に見えるが、読み込み側が
// 最短方向で繋ぐので往復は正しく戻る ―― これを断ると、日付変更線をまたぐ地物が
// 1 つも編集できなくなる。断るべきなのは **利用者が意図した差が 180 度以上のとき**で、
// それが表れるのは「描いている枠／画面の枠に置き直した連続な列」である。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { insertBoundaryVertices } from '../geometry/insert-boundary-vertices';
import { isOnQuantizeGrid, QUANTIZE_SCALE, quantizeCoordinate, quantizeScalar, toCell } from '../geometry/quantize';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { gridInteriorParameter, type CellPoint } from './grid-edge';

/**
 * 1 辺で許される経度差の上限（度）。技術方針 §6.8:「読み込み側は隣り合う頂点の経度差が
 * **180 度を超えたら** ±360 度ずらす」。ちょうど 180 度はどちら回りか決まらないので、
 * **180 度以上を「渡れない」とみなす**（境界を安全側に倒す）。
 */
export const MAX_EDGE_LON_SPAN_DEG = 180;

/** {@link MAX_EDGE_LON_SPAN_DEG} を量子化の格子の整数で表した値（比べるのは格子の上で）。 */
const MAX_EDGE_LON_SPAN_CELLS = MAX_EDGE_LON_SPAN_DEG * QUANTIZE_SCALE;

/** 量子化の格子の 1 周（整数）。 */
const TURN_CELLS = 360 * QUANTIZE_SCALE;

/** 格子の整数で表した経度の差が、1 辺で渡れない長さか。長い辺の判定はここだけに置く。 */
function isLongSpan(cells: number): boolean {
  return Math.abs(cells) >= MAX_EDGE_LON_SPAN_CELLS;
}

/**
 * 経度差が {@link MAX_EDGE_LON_SPAN_DEG} 以上の辺の、**始点の添字**を返す。
 *
 * `closed` が真（面のリング）のときは最後の頂点から先頭へ戻る「閉じる辺」も見る（その添字は
 * `coordinates.length - 1`）。線・点は開いた列として見る。
 *
 * 経度差は量子化の格子の整数で比べる。保存されるのは格子の上の値なので、度の差の浮動小数で比べると、
 * 格子の上ではちょうど 180 度の辺（89.9° → 269.9°）が 179.99999999999997 と出て通ってしまう（GPT の審査）。
 *
 * 単一の真実源（教訓 5.29）: 追加の確定の関門も、作図中に辺を赤くする描画も、編集・ナイフ・
 * 結合・穴あけ・リング編集の確定の関門も、この 1 本を呼ぶ。「確定は止まるのに赤くならない」
 * ような食い違いが構造的に起きない。
 */
export function longEdgeStartIndexes(
  coordinates: readonly WorldCoordinate[],
  closed: boolean,
): readonly number[] {
  const out: number[] = [];
  const n = coordinates.length;
  if (n < 2) return out;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i += 1) {
    const a = coordinates[i]!;
    const b = coordinates[(i + 1) % n]!;
    if (isLongSpan(toCell(b.lon) - toCell(a.lon))) out.push(i);
  }
  return out;
}

/**
 * 打った点を、直前の点から**短いほう**でつながる周へ置く。経度の差が 180 度を超えていれば 360 度の倍数だけ
 * ずらし、180 度以下なら `point` をそのまま返す。ちょうど 180 度は短いほうが決まらないので動かさず、
 * {@link longEdgeStartIndexes} が断る（差は同じ目盛りの整数で測る）。
 *
 * 点を打つ道具は、下書きへ点を入れるときと、カーソルを追う点を描くときに、どちらもこれを通す。下書きが連続の
 * 経度の列になるので、下見の線と確定の計算が同じ列を読む（[0度中心] で地図の左右の端に分けて打っても、端の
 * 外へ続けて打ったときと同じ列になる）。閉じる辺は置き直せる点が無いので、長ければ確定が断る（輪が世界を
 * 一周する形）。
 */
export function placedShortWay(previous: WorldCoordinate | undefined, point: WorldCoordinate): WorldCoordinate {
  if (previous === undefined) return point;
  const cells = toCell(point.lon) - toCell(previous.lon);
  if (Math.abs(cells) <= MAX_EDGE_LON_SPAN_CELLS) return point;
  const placed = createCoordinate(point.lon - 360 * Math.round(cells / TURN_CELLS), point.lat);
  return isOnQuantizeGrid(point) ? quantizeCoordinate(placed) : placed;
}

/** その列に長すぎる辺が 1 本でもあるか（数を数えない呼び出し側のための薄い口）。 */
export function hasLongEdge(coordinates: readonly WorldCoordinate[], closed: boolean): boolean {
  return longEdgeStartIndexes(coordinates, closed).length > 0;
}

/**
 * 多角形の集まり（ブーリアン演算の出力など）の中で、長すぎる辺の **本数** を数える。
 * リングは必ず閉じているものとして数える（外周も穴も飛び地も同じ規則）。
 *
 * **渡す多角形は連続経度でなければならない**（`alignMultiPolygon` を通した後の値）。
 * ナイフ・結合・穴あけの出力は代表値へ畳む前がその形なので、確定の直前にそのまま渡せる。
 */
export function countLongEdgesInMultiPolygon(mp: GeoMultiPolygon): number {
  let count = 0;
  for (const polygon of mp) {
    for (const ring of polygon) {
      count += longEdgeStartIndexes(ring, true).length;
    }
  }
  return count;
}

/**
 * 保存されている 2 つの経度の差（格子の整数）を、読み込みと同じ決まりで短いほうの差にする。180 度以下なら
 * そのまま返し（ちょうど 180 度は向きが決まらないので保存の向きのまま）、超えていれば 360 度の倍数だけ戻す。
 */
function shortWayCells(cells: number): number {
  if (Math.abs(cells) <= MAX_EDGE_LON_SPAN_CELLS) return cells;
  return cells - TURN_CELLS * Math.round(cells / TURN_CELLS);
}

/** 輪 1 本（線情報は 1 本の列）の頂点の並び。`coordinates` は保存されている座標（経度は畳んだ値でよい）。 */
export interface VertexRun<Id> {
  readonly ids: readonly Id[];
  readonly coordinates: readonly WorldCoordinate[];
}

/** {@link introducedLongEdgeStartIndexes} が、番号の変わった頂点と半周以上の移動を読むための手がかり。 */
export interface IntroducedLongEdgeHints<Id> {
  /** 操作の後の番号 → 前の番号（動いた頂点の番号の付け替え）。 */
  readonly previousIdOf?: ReadonlyMap<Id, Id>;
  /**
   * 利用者が画面で動かした経度の量（度）。動いた頂点の動いた向きを、この値に近い周で読む。無ければ短いほうで読む
   * （半周未満の移動ならそれで合う）。
   */
  readonly movedLonDeg?: number;
}

/**
 * 操作の前の並び `before` と後の並び `after` を比べ、**この操作で新しく長くなった辺**の、後の並びでの始点の添字を返す。
 *
 * 保存されている座標は畳んであり、読み込みは隣り合う頂点を短いほうでつなぐので、後の並びだけを見ても長い辺は
 * 分からない（185 度の辺は反対回りの 175 度の辺に見える）。そこで前の並びを短いほうでつないだ連続の経度を枠にし、
 * 後の頂点を枠の上に置いてから辺を測る:
 *   - 前にもあった頂点は、前の位置に、動いた量を足した所に置く。
 *   - 前に無かった頂点（辺に追加した頂点、吸着で別の頂点に置き換わった頂点）は、1 つ前の頂点から短いほうでつながる
 *     所に置く。次の前からある頂点までの辺が、枠の上の残りの長さになる。
 *   - 頂点が削除されて隣り合うようになった 2 つの頂点の辺は、削除された頂点を通る道のりの長さになる。
 *
 * 前から長さの変わっていない辺（前も隣り合っていて、両端が動いていないか、同じだけ動いた辺）は、長くても数えない。
 * もともと長い辺を持つ記録の、関係のない編集と、その辺ごと動かす移動を断らないためである。前の並びと共通の頂点が
 * 1 つも無ければ、比べる枠が無いので空を返す。
 *
 * 長さの判定は {@link longEdgeStartIndexes} と同じ {@link isLongSpan}。純粋。
 */
export function introducedLongEdgeStartIndexes<Id>(
  before: VertexRun<Id>,
  after: VertexRun<Id>,
  closed: boolean,
  hints: IntroducedLongEdgeHints<Id> = {},
): readonly number[] {
  const n = before.ids.length;
  const m = after.ids.length;
  if (n === 0 || m < 2) return [];

  const beforeIndex = new Map<Id, number>();
  before.ids.forEach((id, i) => beforeIndex.set(id, i));
  const beforeLon = before.coordinates.map((c) => toCell(c.lon));
  // 前の並びを短いほうでつないだ連続の経度（枠）。輪を一周して戻ったときのずれが `winding`（ふつうは 0）。
  const frame: number[] = [beforeLon[0]!];
  for (let i = 1; i < n; i += 1) frame.push(frame[i - 1]! + shortWayCells(beforeLon[i]! - beforeLon[i - 1]!));
  const winding = closed ? frame[n - 1]! + shortWayCells(beforeLon[0]! - beforeLon[n - 1]!) - frame[0]! : 0;

  const afterLon = after.coordinates.map((c) => toCell(c.lon));
  const movedHint = hints.movedLonDeg === undefined ? undefined : hints.movedLonDeg * QUANTIZE_SCALE;
  /** 後の頂点ごとの、前の並びでの添字（前に無ければ -1）と、動いた量。 */
  const matched: number[] = [];
  const moved: number[] = [];
  const anchors: number[] = [];
  after.ids.forEach((id, j) => {
    const previousId = hints.previousIdOf?.get(id);
    const i = (previousId === undefined ? undefined : beforeIndex.get(previousId)) ?? beforeIndex.get(id) ?? -1;
    matched.push(i);
    if (i < 0) {
      moved.push(0);
      return;
    }
    anchors.push(j);
    let delta = shortWayCells(afterLon[j]! - beforeLon[i]!);
    if (delta !== 0 && movedHint !== undefined) delta += TURN_CELLS * Math.round((movedHint - delta) / TURN_CELLS);
    moved.push(delta);
  });
  if (anchors.length === 0) return [];

  const edgeCount = closed ? m : m - 1;
  const span = new Array<number>(edgeCount).fill(0);
  const unchanged = new Array<boolean>(edgeCount).fill(false);
  const stepFrom = (j: number): number => shortWayCells(afterLon[(j + 1) % m]! - afterLon[j]!);
  const adjacentBefore = (i: number, k: number): boolean =>
    Math.abs(i - k) === 1 || (closed && Math.abs(i - k) === n - 1);
  /** 前からある頂点 `p` から、次の前からある頂点 `q` までの `count` 本の辺を測る。 */
  const measure = (p: number, q: number, count: number): void => {
    const ip = matched[p]!;
    const iq = matched[q]!;
    // 前の並びを p から q へ進む道のり。輪の終わりをまたぐ分は一周のずれを足す。
    const path = frame[iq]! - frame[ip]! + (closed && iq <= ip ? winding : 0);
    const expected = path + moved[q]! - moved[p]!;
    let walked = 0;
    for (let e = 0; e < count - 1; e += 1) {
      const j = (p + e) % m;
      span[j] = stepFrom(j);
      walked += span[j]!;
    }
    const last = (p + count - 1) % m;
    span[last] = expected - walked;
    unchanged[last] = count === 1 && moved[p] === moved[q] && adjacentBefore(ip, iq);
  };
  if (closed) {
    anchors.forEach((p, k) => {
      const q = anchors[(k + 1) % anchors.length]!;
      measure(p, q, (q - p + m) % m || m);
    });
  } else {
    // 線情報の端の、前に無かった頂点は、隣から短いほうでつなぐ。
    for (let j = 0; j < anchors[0]!; j += 1) span[j] = stepFrom(j);
    for (let k = 0; k + 1 < anchors.length; k += 1) measure(anchors[k]!, anchors[k + 1]!, anchors[k + 1]! - anchors[k]!);
    for (let j = anchors[anchors.length - 1]!; j < edgeCount; j += 1) span[j] = stepFrom(j);
  }

  const out: number[] = [];
  for (let j = 0; j < edgeCount; j += 1) {
    if (isLongSpan(span[j]!) && !unchanged[j]) out.push(j);
  }
  return out;
}

/** 長い辺を刻むときの、1 辺の経度差の上限（度）。{@link MAX_EDGE_LON_SPAN_DEG} より十分小さい。 */
export const LONG_EDGE_FILL_STEP_DEG = 90;

/**
 * 長い辺を {@link LONG_EDGE_FILL_STEP_DEG} 度以下に刻む（輪を閉じる辺も見る）。長い辺が無ければ
 * 入力をそのまま返す。**渡す多角形は連続経度でなければならない。**
 *
 * 集合演算は一直線上の点を消すので、幅の広い面の和や差の結果には長い辺ができる。その座標は
 * 1 度でも整列（`alignMultiPolygon`）を通すと最短方向へ繋ぎ直され、別の形になる。
 * だから次の演算や画面へ渡す前にここを通す（B105）。
 */
export function subdivideLongEdges(mp: GeoMultiPolygon): GeoMultiPolygon {
  if (countLongEdgesInMultiPolygon(mp) === 0) return mp;
  return mp.map((polygon) =>
    polygon.map((ring) => {
      const starts = new Set(longEdgeStartIndexes(ring, true));
      if (starts.size === 0) return ring;
      const out: WorldCoordinate[] = [];
      ring.forEach((a, i) => {
        out.push(a);
        if (!starts.has(i)) return;
        const b = ring[(i + 1) % ring.length]!;
        const parts = Math.ceil(Math.abs(b.lon - a.lon) / LONG_EDGE_FILL_STEP_DEG);
        for (let k = 1; k < parts; k += 1) {
          const t = k / parts;
          out.push(
            createCoordinate(
              quantizeScalar(a.lon + (b.lon - a.lon) * t),
              quantizeScalar(a.lat + (b.lat - a.lat) * t),
            ),
          );
        }
      });
      return out;
    }),
  );
}

/** 点と線分の距離の二乗と、線分に沿った位置（0〜1 に丸める）。許容値の形だけが使う。 */
function pointSegmentDistance2(
  p: WorldCoordinate,
  a: WorldCoordinate,
  b: WorldCoordinate,
): { readonly d2: number; readonly t: number } {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.lon - a.lon) * dx + (p.lat - a.lat) * dy) / length2));
  const x = a.lon + dx * t - p.lon;
  const y = a.lat + dy * t - p.lat;
  return { d2: x * x + y * y, t };
}

/**
 * 集合演算が消した `candidates` の点のうち、結果の辺の上に**ちょうど**乗るものを、元の座標の
 * まま辺へ挿し直す（経度は結果の枠の周へ置く）。形は 1 格子も変わらない。
 *
 * 分け残しの辺で、消えた点を挿し直す理由は 2 つある。(1) 頂点が消えると 1 本の長い辺になり
 * 保存できない（B105）。(2) 消えた頂点を隣も引いていると、隣との共有が切れる。元の座標へ
 * 戻せば、組み立ての座標の照合で同じ id に当たる。
 *
 * 「乗る」の判定は格子の整数の外積が 0 のときだけ（§5.45。実在の頂点と、同じ格子の結果の辺を
 * 比べるので許容値を持たない）。整数は最大で 3.6e9 なので、積は BigInt で計算する。
 * 渡す多角形は連続経度で、量子化された座標であること。
 *
 * ただし分割の従来経路だけは、切り口の点が格子の外の交点を丸めた点で終わるため、元の頂点が
 * 片の辺にちょうどは乗らないことがある（B277）。その呼び手は `toleranceCells` を渡し、辺から
 * その幅以内で、両端からはその幅より離れた点も戻す（端の除外は、正規化が 1 目盛りの近さで
 * 重ねた点を短い辺として生き返らせないため）。許容値を渡す形では候補と結果が同じ連続経度の
 * 枠にある前提で、経度を周ごとに置き直さない。
 */
export interface RestoreDroppedPointsOptions {
  /** 辺からこの目盛り以内の点も戻す。省略・0 なら、ちょうど乗る点だけ。 */
  readonly toleranceCells?: number;
  /**
   * 全部の結果のどれにも無い候補だけを戻す（{@link restoreDroppedPointsAcross} 専用）。
   * 分割の従来経路は、片のどれかに残る元の頂点をほかの片へ戻さない（B277）。
   */
  readonly onlyCandidatesMissingFromAllResults?: boolean;
}

export function restoreDroppedPoints(
  mp: GeoMultiPolygon,
  candidates: readonly WorldCoordinate[],
  options?: RestoreDroppedPointsOptions,
): GeoMultiPolygon {
  const toleranceCells = options?.toleranceCells ?? 0;
  const wrap = (lon: number): number => ((lon % TURN_CELLS) + TURN_CELLS) % TURN_CELLS;
  // 許容値の形は連続経度の枠のまま比べるので、+180 と -180 を同じ鍵にしない。
  const keyOf = (lon: number, lat: number): string =>
    toleranceCells > 0 ? `${String(lon)},${String(lat)}` : `${String(wrap(lon))},${String(lat)}`;
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  for (const polygon of mp) {
    for (const ring of polygon) {
      for (const c of ring) {
        const lon = toCell(c.lon);
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
    }
  }
  // 候補の全部を周ごとに並べる。ある輪に残っている点も、別の輪の辺の上で消えていることがあるので、
  // 点の有無は輪ごとに見る（下の `ringHas`）。全部の輪で共通に見ると、その輪へ挿し直されない。
  const seen = new Set<string>();
  const points: CellPoint[] = [];
  for (const c of candidates) {
    const lat = toCell(c.lat);
    const stored = toCell(c.lon);
    const key = keyOf(stored, lat);
    if (seen.has(key)) continue; // 同じ座標を 2 度数えない（+180 と -180 も同じ点）。
    seen.add(key);
    if (toleranceCells > 0) {
      // 結果の経度の範囲から許容値より外の候補は、どの辺にも当たらない。
      if (stored < minLon - toleranceCells || stored > maxLon + toleranceCells) continue;
      points.push({ lon: stored, lat });
      continue;
    }
    const first = Math.ceil((minLon - stored) / TURN_CELLS);
    const last = Math.floor((maxLon - stored) / TURN_CELLS);
    for (let turn = first; turn <= last; turn += 1) {
      points.push({ lon: stored + turn * TURN_CELLS, lat });
    }
  }
  if (points.length === 0) return mp;
  points.sort((p, q) => p.lon - q.lon);

  const firstAtOrAbove = (lon: number): number => {
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid]!.lon < lon) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const restoreOnRing = (ring: GeoRing): GeoRing => {
    // この輪が持っている点。1 つの輪が同じ点を 2 度引かない（FR-32）。辺に当たったときだけ作る。
    let own: Set<string> | undefined;
    const ringHas = (p: CellPoint): boolean => {
      own ??= new Set(ring.map((c) => keyOf(toCell(c.lon), toCell(c.lat))));
      return own.has(keyOf(p.lon, p.lat));
    };
    // 辺ごとに、その辺の上に乗る候補を集める。辺に沿った順に並べて挿すのは `insertBoundaryVertices`。
    return insertBoundaryVertices(ring, (a, b) => {
      const ax = toCell(a.lon);
      const ay = toCell(a.lat);
      const bx = toCell(b.lon);
      const by = toCell(b.lat);
      const loX = Math.min(ax, bx);
      const hiX = Math.max(ax, bx);
      const loY = Math.min(ay, by);
      const hiY = Math.max(ay, by);
      const hits: { coordinate: WorldCoordinate; parameter: number }[] = [];
      const start = { lon: ax, lat: ay };
      const end = { lon: bx, lat: by };
      if (toleranceCells > 0) {
        // 度のまま比べる（格子の整数のままでは、辺の長さの積で距離の二乗が丸まる）。
        const tol = toleranceCells / QUANTIZE_SCALE;
        const tol2 = tol * tol;
        for (let j = firstAtOrAbove(loX - toleranceCells); j < points.length; j += 1) {
          const p = points[j]!;
          if (p.lon > hiX + toleranceCells) break;
          if (p.lat < loY - toleranceCells || p.lat > hiY + toleranceCells) continue;
          if (ringHas(p)) continue;
          const coordinate = createCoordinate(p.lon / QUANTIZE_SCALE, p.lat / QUANTIZE_SCALE);
          const { d2, t } = pointSegmentDistance2(coordinate, a, b);
          if (t <= 0 || t >= 1 || d2 > tol2) continue;
          const dist2 = (q: WorldCoordinate): number =>
            (coordinate.lon - q.lon) * (coordinate.lon - q.lon) +
            (coordinate.lat - q.lat) * (coordinate.lat - q.lat);
          if (dist2(a) <= tol2 || dist2(b) <= tol2) continue;
          hits.push({ coordinate, parameter: t });
        }
        return hits;
      }
      for (let j = firstAtOrAbove(loX); j < points.length; j += 1) {
        const p = points[j]!;
        if (p.lon > hiX) break;
        if (p.lat < loY || p.lat > hiY) continue;
        const parameter = gridInteriorParameter(start, end, p);
        if (parameter === undefined || ringHas(p)) continue;
        own!.add(keyOf(p.lon, p.lat));
        // 始点からの格子の距離は最大でも約 5.4e9 で、数にしても誤差が無い（並びは bigint で比べたときと同じ）。
        hits.push({
          coordinate: createCoordinate(p.lon / QUANTIZE_SCALE, p.lat / QUANTIZE_SCALE),
          parameter: Number(parameter),
        });
      }
      return hits;
    });
  };

  return mp.map((polygon) => polygon.map(restoreOnRing));
}

/**
 * 1 回の集合演算の結果（合体（結合）の和、分割の片の全部、穴あけの穴をあけた面と新しい面）の全部へ、
 * {@link restoreDroppedPoints} で `keepPoints` を挿し直す。長い辺の有無によらず戻す。
 *
 * 集合演算は、操作と関係のない所でも一直線上の途中の頂点を消す。戻す理由は 2 つある。
 * (1) 消えた頂点を隣も引いていると、隣にだけ残って結果の辺の途中に乗る T 字になり、後でその頂点を
 * 動かすと結果が付いて来ず隙間ができる（合体（結合）の B279、穴あけの B280、分割の切り口が共有頂点の
 * すぐ横を通る形）。(2) 南極点の行で世界を一周する面では、頂点が消えると 1 本の長い辺になり保存できない
 * （B265・B272・B273）。挿し直しても残る長い辺は、呼び出し側が断る。
 *
 * 全部の結果へ同じ点を渡すのは、結果どうしが辺を共有するため（分割の 2 つの片は切り口を、穴あけの 2 つの
 * 面は穴の縁を共有する）。片方にだけ戻すと、共有する辺の座標と頂点の並びが食い違う。`keepPoints` には、
 * 演算に渡した面の頂点を全部（分割の線・穴あけの範囲の点も）、格子の上の座標で渡す。元の頂点と同じ座標へ
 * 戻すので、提案の組み立てが座標で元の id を当てる。ここで揃えるのは座標と並びで、id は提案の組み立てが、結果
 * どうしで共有する 1 つの頂点の表から当てる（`piece-vertices.ts`。分割の 2 つの片も、穴あけの 2 つの面も同じ）。
 */
export function restoreDroppedPointsAcross(
  results: readonly GeoMultiPolygon[],
  keepPoints: readonly WorldCoordinate[],
  options?: RestoreDroppedPointsOptions,
): GeoMultiPolygon[] {
  let candidates = keepPoints;
  if (options?.onlyCandidatesMissingFromAllResults === true) {
    const present = new Set<string>();
    for (const mp of results) {
      for (const polygon of mp) {
        for (const ring of polygon) {
          for (const c of ring) present.add(`${String(toCell(c.lon))},${String(toCell(c.lat))}`);
        }
      }
    }
    candidates = keepPoints.filter(
      (c) => !present.has(`${String(toCell(c.lon))},${String(toCell(c.lat))}`),
    );
  }
  return results.map((mp) => restoreDroppedPoints(mp, candidates, options));
}
