// 地物の名前が画面の端から出るときだけ、見えている土地に置き直す。名前の計算・キャッシュと、
// カメラによる一時的な位置を分ける。土地を書き換えず、重い集合演算も行わない。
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
export function boundsOf(ring: GeoRing): WorldRect {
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

/**
 * 外周の範囲も画面に掛からなければ、名前を置く土地は無い。地物は、名前が届く分だけ広く選ぶので、
 * 画面の外の土地も来る。そのときは探さず、元の位置に描く。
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

/**
 * カメラの近くの緯度の帯に掛かる辺を、輪ごとに 1 組だけ覚える。字の大きさを変えて何度も
 * 探しても、大きな海岸線を調べ直さない。帯は少し広く取るので、少し動かしても使える。
 *
 * 緯線との交点を数えて内外を決めるので、経度では絞らない。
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

/** 一周する輪を広げた形も、面ごとに 1 組だけ保持する。形の参照と、広げた範囲が同じなら再利用できる。 */
const expandedWorlds = new WeakMap<WorldArea, { readonly west: number; readonly east: number; readonly shape: GeoMultiPolygon }>();
export function ringsForView(world: WorldArea, west: number, east: number): GeoMultiPolygon {
  const known = expandedWorlds.get(world);
  if (known !== undefined && known.west <= west && known.east >= east) return known.shape;
  // 画面の端が展開を閉じる経線と一致しないよう、両側を少し広く要求する。小さいパンの分も含める。
  const margin = Math.max(1, Math.min(10, (east - west) / 4));
  const from = west - margin;
  const to = east + margin;
  const shape = operandArea(world, from, to);
  expandedWorlds.set(world, { west: from, east: to, shape });
  return shape;
}

/**
 * 1 本の緯線の上で輪の内側になる経度の範囲と、字の高さの帯に掛かる辺の経度の範囲を求める。
 * 辺が名前の長方形を横切る所を除くので、四隅だけを調べると見落とす凹みや穴も避けられる。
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

/** 名前を動かす先を探す範囲。経度は、画面の中央に近い周へ `shift` だけずらしてある。 */
export interface SeatSearch {
  readonly shift: number;
  /** 名前の広がり（度）。 */
  readonly box: NameBox;
  /** 画面の範囲。 */
  readonly screen: WorldRect;
  /** 画面のうち、同じ土地が 2 度出ないよう一周までに絞った範囲。緯度は世界の中に収める。 */
  readonly window: WorldRect;
  /** 名前を置きたい所。画面の中に名前の全体が入る。 */
  readonly ref: WorldPoint;
}

/** 名前を動かす先を探す準備をする。名前が画面より大きければ `undefined`。 */
export function seatSearch(preferred: WorldPoint, pixelBox: NameBox, view: WorldRect, zoom: number): SeatSearch | undefined {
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
  // 一周する輪の展開を巨大な経度の周に依存させない。描画時にだけ元の周に戻す。
  const shift = viewTurn * LONGITUDE_PERIOD;
  const screen = { ...view, minLon: view.minLon - shift, maxLon: view.maxLon - shift };
  const original = { lon: preferred.lon + turn * LONGITUDE_PERIOD - shift, lat: preferred.lat };
  // 基準の点が画面を出たばかりなら、その端に置く。離れるほど、画面の中央へ寄せる。経度が基準の点の
  // 真裏を通っても、画面の反対側へ飛ばない。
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
  return { shift, box, screen, window: { minLon: west, maxLon: east, minLat: south, maxLat: north }, ref };
}

/**
 * 画面の中で、名前の長方形が土地に収まる所を探す。まず、元の位置から画面の端へ寄せた所を試す。
 * 広い土地では、地図を動かしても滑らかに動く。収まらなければ、見えている緯線をいくつか調べる。
 * 見つからなければ、名前が入る余地のある帯だけをさらに分ける。
 *
 * ふつうの片は、画面のほうを周の数だけずらして比べる。一周する片は、広げた形を使う。
 */
export function visibleNameSeat(
  preferred: WorldPoint,
  pixelBox: NameBox,
  view: WorldRect,
  zoom: number,
  shape: GeoMultiPolygon,
  world?: WorldArea,
): WorldPoint | undefined {
  const search = seatSearch(preferred, pixelBox, view, zoom);
  if (search === undefined) return undefined;
  const { shift, box, ref, window: { minLon: west, maxLon: east, minLat: south, maxLat: north } } = search;
  let best: WorldPoint | undefined;
  let distance = Infinity;
  const gaps: Array<() => void> = [];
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
    // 画面と土地が重なる高さに合わせる。両端も調べ、細い横長の断片を見落としにくくする。
    for (let i = 0; i <= 8; i += 1) {
      const lat = minY + (maxY - minY) * i / 8;
      if (lat !== y) tryLat(lat);
    }
    if (best !== undefined || minY === maxY) return;
    // ほかの片や別の周に置けるなら、従来の位置を保つ。
    gaps.push(() => {
      const height = box.bottom - box.top;
      if (!(height > 0)) return;
      const count = Math.min(1024, Math.max(8, Math.ceil(2 * (maxY - minY) / height)));
      const bands = Array.from({ length: count }, (_, i) => ({
        lo: minY + (maxY - minY) * i / count,
        hi: minY + (maxY - minY) * (i + 1) / count,
      }));
      bands.sort((a, b) => Math.abs(a.lo + a.hi - 2 * y) - Math.abs(b.lo + b.hi - 2 * y));
      // 斜めの細い土地が名前とほぼ同じ幅で続くときも、描画中の探索量を制限する。
      for (let i = 0; i < bands.length && i < count + 256 && best === undefined; i += 1) {
        const { lo, hi } = bands[i]!;
        const mid = (lo + hi) / 2;
        if (mid <= lo || mid >= hi) continue;
        // どの緯度に置いても文字が覆う部分さえ入らない場合、この帯は丸ごと除外できる。
        const bottom = hi - box.bottom;
        const top = lo - box.top;
        if (bottom < top) {
          const center = (bottom + top) / 2;
          const common = { ...box, bottom: center - bottom, top: center - top };
          if (closestLon(piece, center, common, { lo: minX, hi: maxX }, desiredX, south, north) === undefined) continue;
        }
        tryLat(mid);
        const low = { lo, hi: mid }, high = { lo: mid, hi };
        if (desiredY <= mid) bands.push(low, high);
        else bands.push(high, low);
      }
    });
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
  for (const searchGap of gaps) {
    if (best !== undefined) break;
    searchGap();
  }
  return best === undefined ? undefined : { lon: best.lon + shift, lat: best.lat };
}

/** 1 字を囲む長方形（回転後の外接箱）を土地の中に置く。 */
export interface GlyphSeat {
  readonly x: number;
  readonly y: number;
  readonly box: NameBox;
}

/** 直前の置き方が、今の倍率でも画面の中の同じ土地に収まるか。字ごとの箱だけを調べ、探し直さない。 */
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
