// 日付変更線をまたぐ輪を扱う。連続した経度に直す・元に戻す・周回をそろえる処理は、ここだけに置き、
// ほかで ±360° を足し引きしない。1 つの数の計算は `./longitude` にある。
//
// 緯度は折り返さない。入力は変えない。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { ringStrictlyContains } from '../geometry/ring-relation';
import { quantizeCoordinate, quantizeScalar } from '../geometry/quantize';
import { unwrapClosedLonSequence, unwrapLonSequence, wrapLonDeg } from './longitude';
import { planarRingSignedAreaX2 } from './planar-area';

/** 経度の 1 周分の幅（度）。 */
export const LONGITUDE_PERIOD = 360;

/** 経度を [-180, +180) に収める。緯度はそのまま。 */
export function normalizeCoordinate(coord: WorldCoordinate): WorldCoordinate {
  // NaN などを、後の計算へ流さない。
  if (!Number.isFinite(coord.lon)) {
    throw new RangeError(
      `normalizeCoordinate: longitude must be finite, got ${coord.lon}`,
    );
  }
  return createCoordinate(wrapLonDeg(coord.lon), coord.lat);
}

/**
 * 保存する頂点の座標。経度を [-180, 180) に収め、座標の格子に丸める。新しい頂点は、
 * 必ずここを通す。元の頂点と同じ点に新しい番号で作るときは {@link storedCoordinateOnBranchOf} を
 * 使う。
 *
 * 丸めてから収め、もう一度丸める。先に丸めないと、格子のちょうど中間の経度が隣へ移り、
 * `quantizedEqual` と食い違う。収める計算でも末尾の桁がずれるので、後でも丸める。もう範囲にある
 * 座標は、計算を通さず同じ値を返す。
 *
 * 格子から外れた頂点が混ざると、辺の中点の丸めの向きが面ごとに変わり、隣り合う面の間に
 * 1 目盛りの重なりができる。
 */
export function storedCoordinate(coord: WorldCoordinate): WorldCoordinate {
  const onGrid = quantizeCoordinate(coord);
  const folded = foldedCoordinate(onGrid);
  const snapped = folded === onGrid ? onGrid : quantizeCoordinate(folded);
  if (snapped.lon === 180) return createCoordinate(-180, snapped.lat);
  return snapped.lon === coord.lon && snapped.lat === coord.lat ? coord : snapped;
}

/**
 * 元の頂点と同じ点に、新しい番号で頂点を作るときの座標。{@link storedCoordinate} の後、
 * 経度の書き方（180 か -180 か）を `original` に合わせる。[-180, 180] の外になるなら合わせない。
 *
 * 読み込んだ記録には、経度がちょうど 180 の頂点がある。-180 に直すと、より新しい年に残る元の
 * 頂点と、同じ番号で書き方が食い違う。同じ点かを比べるときは {@link samePointAcrossSeam} を
 * 使う。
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
 * 2 つの座標が同じ点か。経度 180 と -180、190 と -170 は同じ点とみなす。
 *
 * 動いたか・同じ点かを調べるときは、これを使う。`quantizedEqual` は、180 と
 * -180 を違うとみなすので、書き方まで同じかを調べる所にだけ使う。
 */
export function samePointAcrossSeam(a: WorldCoordinate, b: WorldCoordinate): boolean {
  if (a.lon === b.lon && a.lat === b.lat) return true;
  const p = storedCoordinate(a);
  const q = storedCoordinate(b);
  return p.lon === q.lon && p.lat === q.lat;
}

// 同じ頂点を何度も調べるので、結果を覚えておく。座標は書き換えられることがあるので、値も確かめる。
const pointKeys = new WeakMap<WorldCoordinate, { readonly lon: number; readonly lat: number; readonly key: string }>();

/** 同じ点なら同じになる文字列。{@link samePointAcrossSeam} と同じ判定になる。 */
export function samePointKey(coord: WorldCoordinate): string {
  const cached = pointKeys.get(coord);
  if (cached !== undefined && cached.lon === coord.lon && cached.lat === coord.lat) return cached.key;
  const p = storedCoordinate(coord);
  const key = `${String(p.lon)},${String(p.lat)}`;
  pointKeys.set(coord, { lon: coord.lon, lat: coord.lat, key });
  return key;
}

/** 経度を [-180, 180) に収めるだけで、格子には丸めない。すでに範囲内にあれば、同じ値を返す。 */
export function foldedCoordinate(coord: WorldCoordinate): WorldCoordinate {
  return coord.lon >= -180 && coord.lon < 180 ? coord : normalizeCoordinate(coord);
}

/** 全部の経度が [-180, +180) にあるか。 */
export function isRepresentativeRing(ring: readonly WorldCoordinate[]): boolean {
  for (const c of ring) {
    if (!(c.lon >= -180 && c.lon < 180)) {
      return false;
    }
  }
  return true;
}

/**
 * 輪の経度を連続した値に直す。隣との差は、どれも 180° 以下になる。先頭の頂点はそのまま。
 *
 * 保存した経度に 360 の倍数を足すだけなので、元の頂点は、自分の輪の上にあると判定できる
 * （`seam.stored-lon.test.ts`）。頂点が 3 つ未満でも同じに扱う。
 */
export function unwrapRing(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  // 最後から先頭へ閉じる辺は扱わない。それも含めて直すのは {@link unwrapRingClosed}。外接矩形や
  // 当たり判定が先頭の頂点は変わらないことを前提としているため、2 つはまとめない。
  const unwrappedLons = unwrapLonSequence(ring.map((c) => c.lon));
  return ring.map((c, i) => createCoordinate(unwrappedLons[i]!, c.lat));
}

/**
 * 閉じる辺も含めて、連続した値に直す。面積や集合演算に渡すときは、
 * {@link unwrapRing} ではなくこちらを使う。始まりの頂点の位置によって、閉じる辺に約
 * 360° の飛びが出るのを防ぐ。極を囲む輪の、1 周分のずれは残る。先頭の頂点は、ふつうの直し方と
 * 同じ周回に置く。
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
 * 経度の列の全体を、`turns` 周ずらす。
 *
 * ずらした後の値に足さず、保存した経度から計算し直す。足すと丸めがもう一度入り、同じ頂点から
 * 求めた `lon ± 360` と合わなくなる（`seam.stored-lon.test.ts`）。
 *
 * ほぼ 180 度離れた辺は、180° をわずかに超えることがある。閉じた輪を使う側では問題にならない。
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

/** {@link unwrapRing} の逆。経度を [-180, +180) に収める。直して戻せば、元と同じになる。 */
export function rewrapRing(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  return ring.map((c) => normalizeCoordinate(c));
}

/** 隣との経度差の最大。先頭と末尾の間は見ない。テストで使う。頂点が 2 つ未満なら 0。 */
export function maxAdjacentLonGap(ring: readonly WorldCoordinate[]): number {
  let max = 0;
  for (let i = 1; i < ring.length; i++) {
    // 添字は範囲の中だが、型の上では undefined がありうる。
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

/** 輪を 360° の倍数だけずらした写し。`turns` が 0 なら元の位置。 */
export interface WrapReplica {
  /** この複製の全経度に加えた 360° 単位の周回数（±360° の整数倍）。 */
  readonly turns: number;
  /** 各経度に `turns * 360` を加えたリング。 */
  readonly ring: readonly WorldCoordinate[];
}

/** リングの全経度を `turns * 360` だけずらす。緯度は変更しない。 */
function shiftRing(ring: readonly WorldCoordinate[], turns: number): WorldCoordinate[] {
  if (turns === 0) {
    return ring.map((c) => createCoordinate(c.lon, c.lat));
  }
  const delta = turns * LONGITUDE_PERIOD;
  return ring.map((c) => createCoordinate(c.lon + delta, c.lat));
}

/**
 * 輪を ±360° ずらした写しを作る。日付変更線をまたいで重なる輪どうしを、同じ経度の範囲で
 * 計算するため。呼び出し側は、すべての写しの結果を残すこと。
 */
export function worldWrapReplicas(
  ring: readonly WorldCoordinate[],
  turns: readonly number[] = [-1, 0, 1],
): WrapReplica[] {
  return turns.map((t) => ({ turns: t, ring: shiftRing(ring, t) }));
}

// 2 つの輪を比べる前に、下の関数で周回をそろえる。1 つずつ連続した値に直しただけでは、
// 同じ場所の輪が約 360° 離れることがある。

/** `lon` を 360° の倍数だけずらし、`ref` にいちばん近い値にする。範囲は (ref-180, ref+180]。 */
export function anchorLonToRef(lon: number, ref: number): number {
  if (!Number.isFinite(lon) || !Number.isFinite(ref)) return lon;
  const turns = Math.round((ref - lon) / LONGITUDE_PERIOD);
  return lon + turns * LONGITUDE_PERIOD;
}

/**
 * 経度の範囲 [`lonMin`, `lonMax`] を何周ずらせば、[`spanMin`, `spanMax`] に重なるか。
 * 端が接するだけでも重なるとする。画面は何周でも動かせるので、周数は決め打ちしない。0 に近い順に
 * 返す。重ならないか、有限でなければ空。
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
 * 連続した経度の輪の、範囲の中央。周回をそろえる基準に使う。空の輪なら 0。
 *
 * 先頭の頂点や、頂点の平均は使わない。幅の広い輪では、内側の穴や飛び地が 180° 以上離れて、
 * 別の周回へ移る。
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
 * 1 つの輪を {@link unwrapRingClosed} で直し、範囲の中央が `ref` に近い周回へずらす。
 * 穴のある形には {@link alignMultiPolygon} を使う。基準に中央を使う理由は
 * {@link ringLonExtentCenter} を見る。
 */
export function unwrapRingAnchored(
  ring: readonly WorldCoordinate[],
  ref: number,
): WorldCoordinate[] {
  // 使う側は輪を閉じたものとして扱うので、閉じる辺も連続させる。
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

/** 形の全体をそろえる基準の経度。最初の面の外周の、範囲の中央。空なら 0。 */
export function referenceLonForMultiPolygon(
  mp: readonly (readonly (readonly WorldCoordinate[])[])[],
): number {
  const outer = mp[0]?.[0];
  if (outer === undefined || outer.length === 0) return 0;
  return ringLonExtentCenter(unwrapRingClosed(outer));
}

/** 2 つの形を同じ周回にそろえる基準。`a` の基準を使い、`a` が空なら `b` を使う。 */
export function referenceLonForPair(
  a: readonly (readonly (readonly WorldCoordinate[])[])[],
  b: readonly (readonly (readonly WorldCoordinate[])[])[],
): number {
  return a.length > 0 ? referenceLonForMultiPolygon(a) : referenceLonForMultiPolygon(b);
}

/**
 * 外周と穴を、同じ周回にそろえる。周回は外周だけで決め、穴は外周の中央に寄せる。
 *
 * 輪を 1 つずつ `ref` に寄せてはいけない。`ref` から 180° くらい離れた面では、外周と穴が別の
 * 周回に分かれ、穴が黙って消える。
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
 * 穴の中の飛び地を、その穴と同じ周回に置き直す。
 *
 * 飛び地は別の面なので、1 つずつ基準に寄せると、幅の広い面の穴から 1 周離れることがある。
 * そうなると入れ子が作れず、土地が重なったまま確定する。
 *
 * 動かすのは、動かした後の外周が穴の中に入るときだけ。経度の範囲だけで決めると、
 * 面の南北の外にある飛び地まで動く。大きい面から順に決めるので、何段の入れ子でもよい。
 *
 * 比べる前に格子へ丸める。計算のずれで、穴の縁に接する飛び地が外とされるのを防ぐ。
 */
function placeEnclavesInsideHoles(pieces: WorldCoordinate[][][], ref: number): WorldCoordinate[][][] {
  const exits = pieces.some(
    (piece) =>
      piece.length > 1 && (piece[0] ?? []).some((c) => c.lon < ref - 180 || c.lon > ref + 180),
  );
  if (!exits) return pieces;

  const out = [...pieces];
  // 外周の大きい順。穴の中の面は、必ず外の面より小さい。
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
 * 形の全体を、`ref`（省けば自分の中央）の周回にそろえる。穴は外周に（{@link alignPiece}）、
 * 穴の中の飛び地は穴に（{@link placeEnclavesInsideHoles}）合わせる。輪は消さず、つながない。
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
 * 引く側の形の、±360° ずらした写しを作る。`subject` が基準の ±180° の外まで広がっていると、
 * そこでは 1 周ずれて重ならないため。`subject` の範囲にかからない写しは作らない。
 * 省けば全部作る。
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
 * たくさんの面を 1 つの経度の枠に載せるための基準（{@link commonLonFrame}）。
 * - `wraps` が偽: どの面も覆わない経度がある。`ref` にそろえれば、全部が `ref` ±180° に収まる。
 * - `wraps` が真: 全体で世界を一周している。収まらないので、±360° の写し
 *   （{@link replicateAcrossSeam}）も並べる。
 */
export interface LonFrame {
  readonly ref: number;
  readonly wraps: boolean;
}

/**
 * 面の集まりの基準を、並び順によらず 1 つに決める。
 *
 * 計算のたびに片方の面に合わせると、和が大きくなるにつれて基準が動き、足す順で結果が変わる。
 *
 * どの面も覆わない、いちばん広い経度の区間を探し、その中央の真裏を基準にする。その区間をまたぐ
 * 面は無いので、全部が基準 ±180° に収まる。同じ幅なら、経度の小さいほうを選ぶ。覆わない区間が
 * 無ければ、一周しているとして基準を 0 にする。空でも 0。
 *
 * 範囲は、頂点の経度ではなく面ごとに取る。頂点の少ない広い面の内側を、覆っていないと
 * 間違えないため。端は格子に丸めて比べる。丸めないと、接する面の間に、計算のずれで隙間ができる。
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
      // 両端をそれぞれ丸めてから、幅を求める。始まりと幅を別々に丸めると、接する面の端が
      // 1 目盛りずれることがある。
      const qMin = quantizeScalar(min);
      const width = quantizeScalar(quantizeScalar(max) - qMin);
      if (width >= LONGITUDE_PERIOD) return { ref: 0, wraps: true };
      const start = quantizeScalar(wrapLonDeg(qMin));
      intervals.push({ start, end: quantizeScalar(start + width) });
    }
  }
  return frameFromIntervals(intervals, quantizeScalar);
}

/**
 * 既に連続した経度の区間から、覆われていない最も広い空白の反対側を選ぶ。視点合わせは集合演算とは
 * 違い、座標を目盛りへ丸めず、点（幅0）と開いた線の範囲も扱う。区間の中身は覆われているので、区間の
 * 両端だけを点として扱ってはならない。
 */
export function commonLonFrameForSpans(
  spans: readonly { readonly minLon: number; readonly maxLon: number }[],
): LonFrame {
  const intervals: { start: number; end: number }[] = [];
  for (const span of spans) {
    const width = span.maxLon - span.minLon;
    if (width >= LONGITUDE_PERIOD) return { ref: 0, wraps: true };
    const start = wrapLonDeg(span.minLon);
    intervals.push({ start, end: start + width });
  }
  return frameFromIntervals(intervals, (value) => value);
}

/** 同じ円周上の区間の走査。集合演算の格子丸めとカメラの座標そのものを混ぜない。 */
function frameFromIntervals(
  intervals: { start: number; end: number }[],
  round: (value: number) => number,
): LonFrame {
  if (intervals.length === 0) return { ref: 0, wraps: false };
  intervals.sort((a, b) => a.start - b.start || a.end - b.end);

  // 3 周分を並べて走査し、2 周目に始まる隙間だけを拾う。1 周目は、日付変更線をまたいで次の周の
  // 先頭を覆う区間を、先に数えるため。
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
        const width = round(start - reach);
        const at = round(wrapLonDeg(reach));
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
 * 面の集まりを {@link commonLonFrame} の枠に載せる。一周する枠では、±360° の写しも並べる。
 * 順は入力と同じ。載せた後は、計算のたびにそろえ直さない。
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
