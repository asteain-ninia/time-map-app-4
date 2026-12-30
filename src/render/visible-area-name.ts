// B907: 地物の名前が画面の端から出るときだけ、見えている土地に置き直す。
// 名前の計算・キャッシュと、カメラによる一時的な位置を分ける。土地を書き換えず、重い集合演算も行わない。
import { LONGITUDE_PERIOD } from '../domain/geo/seam';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from '../domain/geometry/types';
import { operandArea, type WorldArea } from '../domain/world-ring/world-ring';
import type { WorldRect } from './visible-extent';
import type { WorldPoint } from './vtransform';

/** 名前の中心から、実際に書く字と縁取りの端までの距離 (CSS px)。下向きが正。 */
export interface NameBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface Interval { readonly lo: number; readonly hi: number }

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** 画面の中に完全に入る周の複製があるか。 */
export function nameFitsView(at: WorldPoint, box: NameBox, view: WorldRect, zoom: number): boolean {
  if (!(zoom > 0) || !Number.isFinite(zoom)) return true;
  if (at.lat - box.bottom / zoom < view.minLat || at.lat - box.top / zoom > view.maxLat) return false;
  return Math.ceil((view.minLon - at.lon - box.left / zoom) / LONGITUDE_PERIOD) <=
    Math.floor((view.maxLon - at.lon - box.right / zoom) / LONGITUDE_PERIOD);
}

const ringBounds = new WeakMap<GeoRing, WorldRect>();
function boundsOf(ring: GeoRing): WorldRect {
  const known = ringBounds.get(ring);
  if (known !== undefined) return known;
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const { lon, lat } of ring) {
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  const result = { minLon, maxLon, minLat, maxLat };
  ringBounds.set(ring, result);
  return result;
}

/** 外周の外接矩形すら画面に掛からなければ、名前を置く土地も無い。
 * 面名が画面に届く余白を含めて地物を選ぶため、実際には土地が画面外の候補も来る。
 * この場合は名前を元の位置に描く経路だけ残し、土地の探索は行わない。
 */
export function mayHaveVisibleNameLand(shape: GeoMultiPolygon, view: WorldRect): boolean {
  return shape.some(piece => {
    const outer = piece[0];
    if (outer === undefined || outer.length < 3) return false;
    const b = boundsOf(outer);
    return b.minLat < view.maxLat && b.maxLat > view.minLat &&
      Math.ceil((view.minLon - b.maxLon) / LONGITUDE_PERIOD) <= Math.floor((view.maxLon - b.minLon) / LONGITUDE_PERIOD);
  });
}

/** カメラ付近の緯度帯に掛かる辺だけを、輪ごとに 1 組覚える。
 * 文字の大きさを変えて同じ画面で何度も探索しても、帯の外へ出ている大きな海岸線を走査し直さない。
 * すべての経度の辺を残す（緯線と輪の交点の偶奇判定に必要）。少し広めに取るので小さいパンでも使える。
 * 輪を変更すると参照が変わる。WeakMap は各辺の両端の参照をたかだか 1 組ずつ持つだけで、
 * 過去のカメラ位置の分は持たない。
 */
interface EdgeBand {
  readonly south: number;
  readonly north: number;
  readonly ends: readonly WorldPoint[];
}
const edgeBands = new WeakMap<GeoRing, EdgeBand>();
function bandEdges(ring: GeoRing, bottom: number, top: number): readonly WorldPoint[] {
  const known = edgeBands.get(ring);
  if (known !== undefined && known.south <= bottom && known.north >= top) return known.ends;
  const margin = Math.min(10, (top - bottom) / 4);
  const south = bottom - margin;
  const north = top + margin;
  const ends: WorldPoint[] = [];
  let a = ring.at(-1);
  if (a !== undefined) {
    for (const b of ring) {
      if (Math.max(a.lat, b.lat) >= south && Math.min(a.lat, b.lat) <= north) ends.push(a, b);
      a = b;
    }
  }
  edgeBands.set(ring, { south, north, ends });
  return ends;
}

/** 一周の輪の展開も、同じ画面で字の大きさを試すたびに作り直さない。経度は既に正規化済み。
 * 1 つの世界面に 1 組だけ。形の参照と展開の範囲の両方で有効性を確かめる。
 */
const expandedWorlds = new WeakMap<WorldArea, { readonly west: number; readonly east: number; readonly shape: GeoMultiPolygon }>();
function ringsForView(world: WorldArea, west: number, east: number): GeoMultiPolygon {
  const known = expandedWorlds.get(world);
  if (known !== undefined && known.west <= west && known.east >= east) return known.shape;
  // 画面の端が展開を閉じる経線と一致しないよう、両側を少し広く頼む。小さいパンの分も含める。
  const margin = Math.max(1, Math.min(10, (east - west) / 4));
  const from = west - margin;
  const to = east + margin;
  const shape = operandArea(world, from, to);
  expandedWorlds.set(world, { west: from, east: to, shape });
  return shape;
}

/** 1 本の緯線での輪の内側、および字の高さの帯に掛かる辺の経度範囲を求める。
 * 辺が名前の長方形を横切る範囲を先に除くので、四隅だけの検査では見落とす凹みや穴も除かれる。
 */
function scanRing(
  ring: GeoRing, y: number, box: NameBox, forbidden: Interval[], south: number, north: number,
): Interval[] {
  const bottom = y - box.bottom;
  const top = y - box.top;
  const crosses: number[] = [];
  const ends = bandEdges(ring, south, north);
  for (let i = 0; i < ends.length; i += 2) {
    const a = ends[i]!;
    const b = ends[i + 1]!;
    const low = Math.min(a.lat, b.lat);
    const high = Math.max(a.lat, b.lat);
    if (high < bottom || low > top) continue;
    if (a.lat === b.lat) {
      forbidden.push({ lo: Math.min(a.lon, b.lon) - box.right, hi: Math.max(a.lon, b.lon) - box.left });
      continue;
    }
    const xAt = (lat: number): number => a.lon + (b.lon - a.lon) * ((lat - a.lat) / (b.lat - a.lat));
    if (a.lat > y !== b.lat > y) crosses.push(xAt(y));
    const x1 = xAt(Math.max(low, bottom));
    const x2 = xAt(Math.min(high, top));
    forbidden.push({ lo: Math.min(x1, x2) - box.right, hi: Math.max(x1, x2) - box.left });
  }
  crosses.sort((p, q) => p - q);
  const ranges: Interval[] = [];
  for (let i = 1; i < crosses.length; i += 2) ranges.push({ lo: crosses[i - 1]!, hi: crosses[i]! });
  return ranges;
}

/** 帯の高さ全体で土地に収まる名前の中心のうち、元の位置に最も近い経度。 */
function closestLon(
  piece: GeoPolygon, y: number, box: NameBox, allowed: Interval, preferred: number, south: number, north: number,
): number | undefined {
  const forbidden: Interval[] = [];
  const usable = scanRing(piece[0]!, y, box, forbidden, south, north);
  for (const hole of piece.slice(1)) {
    for (const range of scanRing(hole, y, box, forbidden, south, north)) forbidden.push(range);
  }
  forbidden.sort((a, b) => a.lo - b.lo);
  // 重なる禁止範囲をまとめ、土地の範囲も左から順に見る。細かい海岸線で二重の全探索をしない。
  const blocks: Interval[] = [];
  for (const range of forbidden) {
    const last = blocks.at(-1);
    if (last !== undefined && range.lo <= last.hi) blocks[blocks.length - 1] = { lo: last.lo, hi: Math.max(last.hi, range.hi) };
    else blocks.push(range);
  }
  let best: number | undefined;
  const offer = (lo: number, hi: number): void => {
    if (lo > hi) return;
    const x = clamp(preferred, lo, hi);
    if (best === undefined || Math.abs(x - preferred) < Math.abs(best - preferred)) best = x;
  };
  let from = 0;
  for (const range of usable) {
    let lo = Math.max(range.lo, allowed.lo);
    const hi = Math.min(range.hi, allowed.hi);
    while (from < blocks.length && blocks[from]!.hi < lo) from += 1;
    for (let i = from; i < blocks.length; i += 1) {
      const blocked = blocks[i]!;
      if (blocked.lo > hi) break;
      offer(lo, Math.min(hi, blocked.lo));
      lo = Math.max(lo, blocked.hi);
      if (lo > hi) break;
    }
    offer(lo, hi);
  }
  return best;
}

/**
 * 画面内で名前の長方形を収める。まず元の位置から画面の端へ押し込んだ点を試す。この点が使える広い土地では
 * パンに対して連続に動く。穴や凹みがあるときだけ、見える土地の範囲の緯線を追加で調べる。
 * 探索する緯線は有限なので、細い入り江などで置ける点を全部列挙するものではない。土地の外へは置かない。
 *
 * 通常の片は座標をコピーせず、画面のほうを周の数だけずらす。一周する片は既存の展開を使い、
 * ふさぐ経線を画面の外に置く。穴も同じ周へ展開する（集合の差は取らない）。
 */
export function visibleNameSeat(
  preferred: WorldPoint,
  pixelBox: NameBox,
  view: WorldRect,
  zoom: number,
  shape: GeoMultiPolygon,
  world?: WorldArea,
): WorldPoint | undefined {
  if (!(zoom > 0) || !Number.isFinite(zoom)) return undefined;
  const box: NameBox = {
    left: pixelBox.left / zoom, right: pixelBox.right / zoom,
    top: pixelBox.top / zoom, bottom: pixelBox.bottom / zoom,
  };
  if (![view.minLon, view.maxLon, view.minLat, view.maxLat,
    ...Object.values(box), preferred.lon, preferred.lat].every(Number.isFinite)) return undefined;
  const middle = (view.minLon + view.maxLon) / 2;
  const turn = Math.round((middle - preferred.lon) / LONGITUDE_PERIOD);
  const viewTurn = Math.round(middle / LONGITUDE_PERIOD);
  if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(viewTurn)) return undefined;
  // 一周する輪の展開を巨大な経度の周に頼まない。描画時にだけ元の周に戻す。
  const shift = viewTurn * LONGITUDE_PERIOD;
  const screen = { ...view, minLon: view.minLon - shift, maxLon: view.maxLon - shift };
  const original = { lon: preferred.lon + turn * LONGITUDE_PERIOD - shift, lat: preferred.lat };
  // 基準点が画面を出たばかりなら、その端にとどめる。さらに離れていくと少しずつ画面の中央へ寄せる。
  // とくに経度が基準点の真裏を通るときも、最も近い周が変わるだけで画面の反対側へ飛ばない。
  const towardMiddle = (x: number, lo: number, hi: number): number => {
    if (lo >= hi) return (lo + hi) / 2;
    const edge = clamp(x, lo, hi);
    const t = Math.min(1, 2 * Math.abs(x - edge) / (hi - lo));
    return edge + ((lo + hi) / 2 - edge) * t * t;
  };
  const ref = {
    lon: towardMiddle(original.lon, screen.minLon - box.left, screen.maxLon - box.right),
    lat: towardMiddle(original.lat, view.minLat + box.bottom, view.maxLat + box.top),
  };
  // 画面が世界より広くても、最寄りの一周だけを探せば同じ土地がある。
  const wide = screen.maxLon - screen.minLon > LONGITUDE_PERIOD;
  const west = wide ? clamp(ref.lon - LONGITUDE_PERIOD / 2, screen.minLon, screen.maxLon - LONGITUDE_PERIOD) : screen.minLon;
  const east = wide ? west + LONGITUDE_PERIOD : screen.maxLon;
  const south = Math.max(-90, view.minLat);
  const north = Math.min(90, view.maxLat);
  if (!(east - west >= box.right - box.left && north - south >= box.bottom - box.top)) return undefined;
  let best: WorldPoint | undefined;
  let distance = Infinity;
  const tryPiece = (piece: GeoPolygon, delta: number): void => {
    if ((piece[0]?.length ?? 0) < 3) return;
    const bounds = boundsOf(piece[0]!);
    const minX = Math.max(west - delta, bounds.minLon) - box.left;
    const maxX = Math.min(east - delta, bounds.maxLon) - box.right;
    const minY = Math.max(south, bounds.minLat) + box.bottom;
    const maxY = Math.min(north, bounds.maxLat) + box.top;
    if (minX > maxX || minY > maxY) return;
    const desiredX = ref.lon - delta;
    const desiredY = ref.lat;
    const x = clamp(desiredX, minX, maxX);
    const y = clamp(desiredY, minY, maxY);
    const lowerBound = (x - desiredX) ** 2 + (y - desiredY) ** 2;
    if (lowerBound >= distance) return;
    // 最も近い緯線で収まれば、同じ土地でほかの候補を調べる必要はない。
    const tryLat = (lat: number): void => {
      if ((lat - desiredY) ** 2 >= distance) return;
      const lon = closestLon(piece, lat, box, { lo: minX, hi: maxX }, desiredX, south, north);
      if (lon === undefined) return;
      const d = (lon - desiredX) ** 2 + (lat - desiredY) ** 2;
      if (d < distance) { distance = d; best = { lon: lon + delta, lat }; }
    };
    tryLat(y);
    if (distance <= lowerBound) return;
    // 画面と土地の交差の高さに合わせる。両端も調べ、細い横長の片を落としにくくする。
    for (let i = 0; i <= 8; i += 1) {
      const lat = minY + (maxY - minY) * i / 8;
      if (lat !== y) tryLat(lat);
    }
  };
  if (world !== undefined) {
    for (const piece of ringsForView(world, west, east)) tryPiece(piece, 0);
  } else {
    for (const piece of shape) {
      if ((piece[0]?.length ?? 0) < 3) continue;
      const bounds = boundsOf(piece[0]!);
      const first = Math.ceil((west - bounds.maxLon) / LONGITUDE_PERIOD);
      const last = Math.floor((east - bounds.minLon) / LONGITUDE_PERIOD);
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last - first > 8) continue;
      for (let k = first; k <= last; k += 1) tryPiece(piece, k * LONGITUDE_PERIOD);
    }
  }
  return best === undefined ? undefined : { lon: best.lon + shift, lat: best.lat };
}

/** 1 字を囲む長方形（回転後の外接箱）を土地の中に置く。 */
export interface GlyphSeat {
  readonly x: number;
  readonly y: number;
  readonly box: NameBox;
}

/** 全体の矩形が収まらないとき、元の大きさの字を個別に検査して置ける点を試す。
 * 各字の回転後の箱が土地に収まることを調べるので、字と字の間の空白が穴に掛かってもよい。
 * 収まることが証明できない場合は通常の矩形探索に任せる。
 */
export function visibleGlyphSeat(
  preferred: WorldPoint, extent: NameBox, glyphs: readonly GlyphSeat[], view: WorldRect,
  zoom: number, shape: GeoMultiPolygon, world?: WorldArea,
): WorldPoint | undefined {
  if (!(zoom > 0) || glyphs.length === 0 || glyphs.length > 64) return undefined;
  const viewMid = (view.minLon + view.maxLon) / 2;
  const shift = LONGITUDE_PERIOD * Math.round(viewMid / LONGITUDE_PERIOD);
  const west = Math.max(view.minLon, viewMid - LONGITUDE_PERIOD / 2) - shift;
  const east = Math.min(view.maxLon, viewMid + LONGITUDE_PERIOD / 2) - shift;
  const left = west - extent.left / zoom, right = east - extent.right / zoom;
  const bottom = Math.max(-90, view.minLat) + extent.bottom / zoom;
  const top = Math.min(90, view.maxLat) + extent.top / zoom;
  if (left > right || bottom > top) return undefined;
  const mid = (left + right) / 2;
  const baseLon = preferred.lon - shift;
  const lon = baseLon + LONGITUDE_PERIOD * Math.round((mid - baseLon) / LONGITUDE_PERIOD);
  const pushed = { lon: clamp(lon, left, right), lat: clamp(preferred.lat, bottom, top) };
  const centre = { lon: mid, lat: (bottom + top) / 2 };
  for (const at of [pushed, centre]) {
    const shifted = { lon: at.lon + shift, lat: at.lat };
    if (glyphSeatFitsAt(shifted, extent, glyphs, view, zoom, shape, world)) return shifted;
  }
  return undefined;
}

/** 直前の配置が、今の倍率でも画面内の同じ土地に収まるか。探索せず、その場所の各字箱だけを調べる。 */
export function glyphSeatFitsAt(
  at: WorldPoint, extent: NameBox, glyphs: readonly GlyphSeat[], view: WorldRect,
  zoom: number, shape: GeoMultiPolygon, world?: WorldArea,
): boolean {
  if (!(zoom > 0) || glyphs.length === 0 || glyphs.length > 64 || !nameFitsView(at, extent, view, zoom)) return false;
  const middle = (view.minLon + view.maxLon) / 2;
  const turn = LONGITUDE_PERIOD * Math.round(middle / LONGITUDE_PERIOD);
  const west = Math.max(view.minLon, middle - LONGITUDE_PERIOD / 2) - turn;
  const east = Math.min(view.maxLon, middle + LONGITUDE_PERIOD / 2) - turn;
  const normalized = { lon: at.lon + LONGITUDE_PERIOD * Math.round((middle - at.lon) / LONGITUDE_PERIOD) - turn, lat: at.lat };
  const visiblePieces = world === undefined ? shape : ringsForView(world, west, east);
  const inPiece = (piece: GeoPolygon, at: WorldPoint): boolean => {
    if ((piece[0]?.length ?? 0) < 3) return false;
    const bounds = boundsOf(piece[0]!);
    const d = world === undefined
      ? LONGITUDE_PERIOD * Math.round((at.lon - (bounds.minLon + bounds.maxLon) / 2) / LONGITUDE_PERIOD) : 0;
    return glyphs.every(g => {
      const x = at.lon + g.x / zoom - d, y = at.lat - g.y / zoom;
      const box = { left: g.box.left / zoom, right: g.box.right / zoom, top: g.box.top / zoom, bottom: g.box.bottom / zoom };
      if (x + box.left < bounds.minLon || x + box.right > bounds.maxLon ||
        y - box.bottom < bounds.minLat || y - box.top > bounds.maxLat) return false;
      return closestLon(piece, y, box, { lo: x, hi: x }, x, view.minLat, view.maxLat) !== undefined;
    });
  };
  return visiblePieces.some(piece => inPiece(piece, normalized));
}
