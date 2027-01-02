// 経度で 180 度以上を渡る辺を見つける。
//
// 保存した座標は、隣の頂点と短いほうでつながるものとして読む。そのため、1 辺で 180 度以上を渡る
// 形は、保存して開くと別の形になる。点を足してもらうしかないので、追加でも編集でも同じ関数で断る。
//
// 渡すのは、連続した経度の列。[-180, 180) に収めた列を渡してはいけない。日付変更線をまたぐ正しい
// 辺（179° → −179°）が、358 度の差に見える。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { insertBoundaryVertices } from '../geometry/insert-boundary-vertices';
import { isOnQuantizeGrid, QUANTIZE_SCALE, quantizeCoordinate, quantizeScalar, toCell } from '../geometry/quantize';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { gridInteriorParameter, type CellPoint } from './grid-edge';
import { LONGITUDE_PERIOD, unwrapRingClosed } from './seam';

/** 1 辺の経度差の上限（度）。ちょうど 180 度は、どちら回りか決まらないため受け付けない。 */
export const MAX_EDGE_LON_SPAN_DEG = 180;

/** 同じ上限を、座標の格子の整数で表した値。 */
const MAX_EDGE_LON_SPAN_CELLS = MAX_EDGE_LON_SPAN_DEG * QUANTIZE_SCALE;

/** 量子化の座標の格子での 1 周（整数）。 */
const TURN_CELLS = 360 * QUANTIZE_SCALE;

/** 格子の整数で表した経度の差が、1 辺で渡れない長さか。長い辺の判定はここだけに置く。 */
function isLongSpan(cells: number): boolean {
  return Math.abs(cells) >= MAX_EDGE_LON_SPAN_CELLS;
}

/**
 * 経度差が {@link MAX_EDGE_LON_SPAN_DEG} 以上の辺の、始点の添字を返す。`closed` なら、
 * 最後の頂点から先頭へ戻る辺も調べる。
 *
 * 差は格子の整数で比べる。度のままだと、ちょうど 180 度の辺（89.9° → 269.9°）が
 * 179.99999999999997 になり、通ってしまう。
 *
 * 確定の検査も、描きかけの辺を赤くする描画も、これを使う。頂点や面の移動などは、前後を比べる
 * {@link introducedLongEdgeStartIndexes} を使う。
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
 * 180 度以上の辺を、短い側でつながる頂点の列にするための分割点。a から b の順に返す。点の
 * 数はいちばん少なくする（1 周未満なら 1 点、1 周なら 2 点）。西の端から数えて等分するので、辺の
 * 向きや周回が違っても同じ点になる。
 */
export function longEdgeSplitPoints(a: WorldCoordinate, b: WorldCoordinate): WorldCoordinate[] {
  const [west, east] = a.lon < b.lon ? [a, b] : [b, a];
  // 1 を足すのは、1 周に 1 目盛り足りない辺で、丸めてちょうど 180 度の辺ができるのを防ぐため。
  const parts = Math.floor((2 * (toCell(east.lon) - toCell(west.lon) + 1)) / TURN_CELLS) + 1;
  const out = Array.from({ length: parts - 1 }, (_, k) => {
    const share = (from: number, to: number): number => from + Math.round(((to - from) * (k + 1)) / parts);
    return createCoordinate(
      share(toCell(west.lon), toCell(east.lon)) / QUANTIZE_SCALE,
      share(toCell(west.lat), toCell(east.lat)) / QUANTIZE_SCALE,
    );
  });
  return west === a ? out : out.reverse();
}

/**
 * 打った点を、直前の点から短いほうでつながる周回に置く。ちょうど 180 度なら動かさず、
 * {@link longEdgeStartIndexes} が断る。
 *
 * 点を打つツールは、打った点もカーソルを追う点も、これを通す。描きかけの形がいつも連続した経度の
 * 列になり、予告の線と確定の計算が合う。
 */
export function placedShortWay(previous: WorldCoordinate | undefined, point: WorldCoordinate): WorldCoordinate {
  if (previous === undefined) return point;
  const cells = toCell(point.lon) - toCell(previous.lon);
  if (Math.abs(cells) <= MAX_EDGE_LON_SPAN_CELLS) return point;
  const placed = createCoordinate(point.lon - 360 * Math.round(cells / TURN_CELLS), point.lat);
  return isOnQuantizeGrid(point) ? quantizeCoordinate(placed) : placed;
}

/**
 * 描きかけの輪が、閉じると世界を一周するか（閉じる辺の経度差が 180 度を超えるか）。点は
 * {@link placedShortWay} で置くので、180 度を超えうるのは閉じる辺だけ。ちょうど 180 度は、
 * どちら回りか決まらないので一周としない。
 */
export function closingEdgeCirclesWorld(continuous: readonly WorldCoordinate[]): boolean {
  const first = continuous[0];
  const last = continuous[continuous.length - 1];
  if (continuous.length < 3 || first === undefined || last === undefined) return false;
  return Math.abs(toCell(first.lon) - toCell(last.lon)) > MAX_EDGE_LON_SPAN_CELLS;
}

/**
 * 保存した輪が、極を囲んで世界を一周するか。隣の頂点と短いほうでつないで 1 周すると、経度が
 * 360 度の倍数だけずれる輪。描きかけの形には {@link closingEdgeCirclesWorld} を使う。
 *
 * ちょうど 180 度の辺は、どちら回りか決まらない。どちらかの回り方でずれが 0 になるなら、
 * 一周としない。幅がちょうど 180 度の四角が、一周に見えるため。
 */
export function ringCirclesWorld(stored: readonly WorldCoordinate[]): boolean {
  const n = stored.length;
  if (n < 3) return false;
  let total = 0;
  let halfTurns = 0;
  for (let i = 0; i < n; i += 1) {
    const cells = shortWayCells(toCell(stored[(i + 1) % n]!.lon) - toCell(stored[i]!.lon));
    if (Math.abs(cells) === MAX_EDGE_LON_SPAN_CELLS) halfTurns += 1;
    else total += cells;
  }
  for (let east = 0; east <= halfTurns; east += 1) {
    if (total + MAX_EDGE_LON_SPAN_CELLS * (2 * east - halfTurns) === 0) return false;
  }
  return true;
}

/** 列に長すぎる辺が 1 本でもあるかを返す。本数が不要な呼び出し側のための薄いラッパー。 */
export function hasLongEdge(coordinates: readonly WorldCoordinate[], closed: boolean): boolean {
  return longEdgeStartIndexes(coordinates, closed).length > 0;
}

/**
 * 長すぎる辺の数。どの輪も、閉じているものとして数える。連続した経度で渡す
 * （`alignMultiPolygon` の後か、集合演算の結果のまま）。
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
 * 保存した 2 つの経度の差（格子の整数）を、短いほうの差に直す。ちょうど 180 度は、
 * 向きが決まらないので、そのまま返す。
 */
function shortWayCells(cells: number): number {
  if (Math.abs(cells) <= MAX_EDGE_LON_SPAN_CELLS) return cells;
  return cells - TURN_CELLS * Math.round(cells / TURN_CELLS);
}

/**
 * 輪を短いほうでつないで 1 周したときの、経度のずれ（目盛り）。ふつうは 0、世界を一周する輪なら
 * ±1 周。
 */
function turnCells(coordinates: readonly WorldCoordinate[]): number {
  const n = coordinates.length;
  return coordinates.reduce((sum, c, i) => sum + shortWayCells(toCell(coordinates[(i + 1) % n]!.lon) - toCell(c.lon)), 0);
}

/** 輪 1 つか、線 1 本の頂点の並び。`coordinates` は、保存した座標のままでよい。 */
export interface VertexRun<Id> {
  readonly ids: readonly Id[];
  readonly coordinates: readonly WorldCoordinate[];
}

/**
 * `before` をつないだ経度を、`after` の辺を測る枠に使えるか。残った頂点の経度が、
 * どれも同じ周数だけずれていれば使える。途中で変わるのは、前の輪の切れ目をまたいでつなぎ
 * 直したとき。残った頂点が 2 つ未満なら、使えないとする。動かして番号の変わった頂点は、
 * `hints` で突き合わせる。
 */
export function keepsLongitudeFrame<Id>(
  before: VertexRun<Id>,
  after: VertexRun<Id>,
  hints: Pick<IntroducedLongEdgeHints<Id>, 'previousIdOf' | 'movedLonDeg' | 'snapped'> = {},
): boolean {
  const original = unwrapRingClosed(before.coordinates);
  const lons = new Map(before.ids.map((id, i) => [id, original[i]!.lon]));
  const turns = unwrapRingClosed(after.coordinates).flatMap(({ lon }, i) => {
    const id = after.ids[i]!;
    // 吸着先の面には、掴んだ頂点の前の番号が無い。動いていない頂点として突き合わせる。
    const dragged = previousIdIn(after, i, hints);
    const previousId = dragged !== undefined && lons.has(dragged) ? dragged : undefined;
    const was = lons.get(previousId ?? id);
    const moved = previousId === undefined ? 0 : hints.movedLonDeg ?? 0;
    return was === undefined ? [] : [Math.round((lon - was - moved) / LONGITUDE_PERIOD)];
  });
  return turns.length >= 2 && turns.every((turn) => turn === turns[0]);
}

/** {@link IntroducedLongEdgeHints.snapped} の中身。 */
export interface SnappedVertexHint<Id> {
  /** 吸着先の番号（後の並びでの番号）。 */
  readonly id: Id;
  /** 掴んだ頂点の、前の並びでの番号。 */
  readonly previousId: Id;
  /** 離した座標（吸着先の位置）。経度の表記は 1 周ずれていてよい。 */
  readonly landing: WorldCoordinate;
}

/**
 * {@link introducedLongEdgeStartIndexes} が、番号の変わった頂点と、180 度以上の移動を読むための
 * 手がかり。
 */
export interface IntroducedLongEdgeHints<Id> {
  /** 操作の後の番号から、前の番号を引く。ここにある頂点は、利用者が動かしたもの。 */
  readonly previousIdOf?: ReadonlyMap<Id, Id>;
  /**
   * 利用者が動かした経度（度）。動いた向きを、この値に近い周回で読む。無ければ、
   * 短いほうとみなす。
   */
  readonly movedLonDeg?: number;
  /**
   * 吸着して、吸着先の番号になった頂点。吸着先が、離した座標と同じ点にある並びでだけ、
   * 「掴んだ頂点が元の位置から動いた」と読む。
   *
   * 位置が違う並び（吸着先がほかの年で動いているとき）では使わない。使うと、向きを読み違えて、
   * 保存できる形を断ってしまう。前から吸着先を持っている輪にも使わない。
   */
  readonly snapped?: SnappedVertexHint<Id>;
  /**
   * 世界を一周する輪か。一周の輪は、1〜2 点のとき 180 度以上の辺を持つので、前か後が 2 点以下なら、
   * 辺の長さでは拒否しない。正しく一周しているかは、確定時の検査で確認する。
   */
  readonly circling?: boolean;
}

/** 2 つの座標が、格子の上で同じ点か。経度の 1 周の違いは同じとみなす。 */
function samePointOnGrid(a: WorldCoordinate, b: WorldCoordinate): boolean {
  return toCell(a.lat) === toCell(b.lat) && (toCell(a.lon) - toCell(b.lon)) % TURN_CELLS === 0;
}

/** 後の並びの `i` 番目の頂点の、動かす前の番号。無ければ undefined。 */
function previousIdIn<Id>(
  after: VertexRun<Id>,
  i: number,
  { previousIdOf, snapped }: Pick<IntroducedLongEdgeHints<Id>, 'previousIdOf' | 'snapped'>,
): Id | undefined {
  const id = after.ids[i]!;
  const renamed = previousIdOf?.get(id);
  if (renamed !== undefined) return renamed;
  if (snapped === undefined || id !== snapped.id) return undefined;
  return samePointOnGrid(after.coordinates[i]!, snapped.landing) ? snapped.previousId : undefined;
}

/**
 * 後の並びの `j` 番目の頂点の、前の並びでの添字。前に無ければ undefined。`renamed` は、
 * 動かして番号の変わった頂点（{@link previousIdIn}）として見つかったか。
 */
function matchIn<Id>(
  beforeIndex: ReadonlyMap<Id, number>, after: VertexRun<Id>, j: number, hints: IntroducedLongEdgeHints<Id>,
): { readonly index: number; readonly renamed: boolean } | undefined {
  const previousId = previousIdIn(after, j, hints);
  const from = previousId === undefined ? undefined : beforeIndex.get(previousId);
  const index = from ?? beforeIndex.get(after.ids[j]!);
  return index === undefined ? undefined : { index, renamed: from !== undefined };
}

/**
 * 輪の並びが前と逆か。`order` は、残った頂点の前の並びでの添字を、後の並びの順に並べたもの。
 * 3 点以上残れば、その順で決まる。2 点以下では決まらないので undefined。
 */
function runsReversed(order: readonly number[]): boolean | undefined {
  if (order.length < 3) return undefined;
  // 1 周する間に、添字の下がる所は、同じ向きなら 1 か所、逆なら 1 か所を除く全部になる。
  const drops = order.filter((at, k) => order[(k + 1) % order.length]! < at).length;
  return drops === order.length - 1;
}

/**
 * 操作の前の並び `before` と後の並び `after` を比べ、この操作で新しく長くなった辺の、
 * 後の並びでの始点の添字を返す。
 *
 * 保存した座標は短いほうでつながるので、後だけを見ても長い辺は分からない（185 度の辺は、
 * 反対回りの 175 度に見える）。そこで、前の並びをつないだ連続の経度を枠にして、
 * 後の頂点を置いてから測る。
 *   - 前にもあった頂点は、前の位置に、動いた量を足した所へ置く。吸着で番号の変わった頂点も、
 *     {@link IntroducedLongEdgeHints.snapped} に当てはまれば同じ。
 *   - 前に無かった頂点は、1 つ前の頂点から短いほうでつながる所へ置く。
 *   - 間の頂点が消えて隣どうしになった辺は、消えた頂点を通る道のりの長さになる。
 *
 * 長さの変わらない辺は、長くても数えない。もともと長い辺のある地物の、関係の無い編集を
 * 断らないため。前と同じ頂点が 1 つも無ければ、空を返す。1 つの並びに同じ番号が 2 回出る、
 * 壊れた形は考えない。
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
  const matches = after.ids.map((_, j) => matchIn(beforeIndex, after, j, hints));
  if (hints.circling === true) {
    if (Math.min(n, m) <= 2) return [];
    // 土地の計算は、一周の輪をいつも同じ向きに並べる。逆向きに描かれた輪を削ると並びが
    // 逆になるので、そろえてから比べる。一周の向きは、残った頂点の順で決まらないときだけ見る。
    // 半周以上動いた頂点があると、並びが同じでも向きは逆に読めることがある。
    const reversedRun = runsReversed(matches.flatMap((match) => (match === undefined ? [] : [match.index])));
    if (reversedRun ?? turnCells(before.coordinates) * turnCells(after.coordinates) < 0) {
      const reversed = { ids: [...before.ids].reverse(), coordinates: [...before.coordinates].reverse() };
      return introducedLongEdgeStartIndexes(reversed, after, closed, hints);
    }
  }

  const beforeLon = before.coordinates.map((c) => toCell(c.lon));
  // 前の並びをつないだ経度（枠）。`winding` は、1 周したときのずれ。ふつうは 0。
  const frame: number[] = [beforeLon[0]!];
  for (let i = 1; i < n; i += 1) frame.push(frame[i - 1]! + shortWayCells(beforeLon[i]! - beforeLon[i - 1]!));
  const winding = closed ? frame[n - 1]! + shortWayCells(beforeLon[0]! - beforeLon[n - 1]!) - frame[0]! : 0;

  const afterLon = after.coordinates.map((c) => toCell(c.lon));
  const movedHint = hints.movedLonDeg === undefined ? undefined : hints.movedLonDeg * QUANTIZE_SCALE;
  /** 後の頂点ごとの、前の並びでの添字（前に無ければ -1）と、動いた量。 */
  const matched: number[] = [];
  const moved: number[] = [];
  const anchors: number[] = [];
  matches.forEach((match, j) => {
    matched.push(match?.index ?? -1);
    if (match === undefined) {
      moved.push(0);
      return;
    }
    anchors.push(j);
    let delta = shortWayCells(afterLon[j]! - beforeLon[match.index]!);
    // 動かした量で周回を決めるのは、動いた頂点だけ。番号の変わった頂点は、経度が同じでも（緯度だけ
    // 動いた、ちょうど 1 周動いた）、動かした量から決める。
    if (movedHint !== undefined && (match.renamed || delta !== 0)) {
      delta += TURN_CELLS * Math.round((movedHint - delta) / TURN_CELLS);
    }
    moved.push(delta);
  });
  if (anchors.length === 0) return [];

  const edgeCount = closed ? m : m - 1;
  const span = new Array<number>(edgeCount).fill(0);
  const unchanged = new Array<boolean>(edgeCount).fill(false);
  const stepFrom = (j: number): number => shortWayCells(afterLon[(j + 1) % m]! - afterLon[j]!);
  const adjacentBefore = (i: number, k: number): boolean =>
    Math.abs(i - k) === 1 || (closed && Math.abs(i - k) === n - 1);
  /** 前からある頂点 `p` から、次の前からある頂点 `q` までの辺を測る。 */
  const measure = (p: number, q: number, count: number): void => {
    const ip = matched[p]!;
    const iq = matched[q]!;
    // 前の並びを p から q へ進む距離。輪の終わりをまたぐ分は一周のずれを足す。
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

/** 長い辺を分けるときの、1 辺の経度差の上限（度）。 */
export const LONG_EDGE_FILL_STEP_DEG = 90;

/**
 * 長い辺を {@link LONG_EDGE_FILL_STEP_DEG} 度以下に分ける。無ければそのまま返す。連続した経度で
 * 渡す。
 *
 * 集合演算は、一直線の途中の点を消すので、幅の広い面では長い辺ができる。そのまま
 * `alignMultiPolygon` に通すと別の形になるので、次の計算や画面へ渡す前にここを通す。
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

/** 点と線分の距離の 2 乗と、線分上で最も近い位置（0〜1）を返す。許容幅を指定したときだけ使う。 */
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

/** {@link restoreDroppedPoints} の、省ける引数。 */
export interface RestoreDroppedPointsOptions {
  /** 辺からこの距離（格子の目盛り）以内の点も返す。省略するか 0 なら、ちょうど辺の上にある点だけ。 */
  readonly toleranceCells?: number;
  /**
   * 候補を、渡された経度のままの位置にだけ戻す。+180 度と -180 度を別の点とみなすので、
   * 東西の端が重なる輪の両端の頂点が、両方とも戻る。候補と結果が同じ枠にあること。
   */
  readonly sameTurn?: boolean;
  /** どの結果にも無い候補だけを戻す（{@link restoreDroppedPointsAcross} が使う）。 */
  readonly onlyCandidatesMissingFromAllResults?: boolean;
}

/**
 * 集合演算が消した `candidates` のうち、結果の辺の上にちょうどある点を、元の座標のまま辺に戻す。形は
 * 変わらない。
 *
 * 戻さないと、辺が長くなって保存できなくなったり、隣の面との共有頂点が切れたりする。元の座標なら、確定の
 * ときに同じ番号が当たる。
 *
 * 辺の上かは、格子の整数で正しく調べる。連続した経度で、格子に丸めた座標を渡すこと。
 *
 * 分割の一部では、切り口が丸められて、元の頂点が辺からわずかに外れる。そのときだけ `toleranceCells` を渡す。
 * 辺の両端に近い点は戻さない。丸めで重なった点が、短い辺として戻ってしまうため。
 */
export function restoreDroppedPoints(
  mp: GeoMultiPolygon,
  candidates: readonly WorldCoordinate[],
  options?: RestoreDroppedPointsOptions,
): GeoMultiPolygon {
  const toleranceCells = options?.toleranceCells ?? 0;
  const sameTurn = options?.sameTurn === true || toleranceCells > 0;
  const wrap = (lon: number): number => ((lon % TURN_CELLS) + TURN_CELLS) % TURN_CELLS;
  // 連続した経度の枠のまま比べるときは、+180 と -180 を同じキーにしない。
  const keyOf = (lon: number, lat: number): string =>
    sameTurn ? `${String(lon)},${String(lat)}` : `${String(wrap(lon))},${String(lat)}`;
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
  // 点があるかは、輪ごとに調べる。ある輪に残っていても、別の輪の辺の上では消えていることがある。
  const seen = new Set<string>();
  const points: CellPoint[] = [];
  for (const c of candidates) {
    const lat = toCell(c.lat);
    const stored = toCell(c.lon);
    const key = keyOf(stored, lat);
    if (seen.has(key)) continue; // 同じ座標を 2 度数えない（+180 と -180 も同じ点として扱う）。
    seen.add(key);
    if (sameTurn) {
      // 結果の経度の範囲から許容値より外にある候補は、どの辺にも当たらないため除外する。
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
    // この輪にある点。同じ点を 2 回入れないため。
    let own: Set<string> | undefined;
    const ringHas = (p: CellPoint): boolean => {
      own ??= new Set(ring.map((c) => keyOf(toCell(c.lon), toCell(c.lat))));
      return own.has(keyOf(p.lon, p.lat));
    };
    // 辺の上にある候補を集める。並べて入れるのは `insertBoundaryVertices`。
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
        // ここだけは度のまま比べる。格子の整数だと、距離の 2 乗に丸め誤差が出る。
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
        // 最大でも約 5.4e9 なので、数値にしても誤差は無い。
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
 * 1 回の集合演算の全部の結果に、{@link restoreDroppedPoints} で `keepPoints` を戻す。
 *
 * 集合演算は、操作と関係の無い所でも、一直線の途中の頂点を消す。戻さないと、次のことが起きる。
 * - 隣の面がその頂点を使っていると、隣にだけ残り、後で動かしたときに隙間ができる。
 * - 南極点の行で世界を一周する面では、辺が長くなって保存できない。
 *
 * 全部の結果に同じ点を渡す。分けた 2 つの面は辺を共有するので、片方にだけ戻すと、頂点の並びが
 * 食い違う。`keepPoints` には、計算に渡した面の頂点を全部（分断線などの点も）、格子の上の値で
 * 渡す。元の番号は、確定の側が座標で当てる（`piece-vertices.ts`）。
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
