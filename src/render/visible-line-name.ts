// 線情報の名前が画面の端で切れるときに、見えている線のそばへ置き直す。
import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import { nameFitsView, seatSearch, type NameBox } from './visible-area-name';
import { spanInside, type WorldRect } from './visible-extent';
import { MAX_WRAP_REPLICAS, type WorldPoint } from './vtransform';

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** 折れ線のどれかの周のうち、`rect` に入っている部分で `to` に最も近い点。`bounds` は `points` の範囲。 */
function nearestInside(
  points: readonly WorldPoint[], bounds: WorldRect, rect: WorldRect, to: WorldPoint,
): WorldPoint | undefined {
  const first = Math.ceil((rect.minLon - bounds.maxLon) / LONGITUDE_PERIOD);
  const last = Math.floor((rect.maxLon - bounds.minLon) / LONGITUDE_PERIOD);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last - first >= MAX_WRAP_REPLICAS) return undefined;
  let best: WorldPoint | undefined;
  let distance = Infinity;
  for (let k = first; k <= last; k += 1) {
    // 線の頂点を写さずに済むよう、範囲のほうを周の数だけずらす。
    const shift = k * LONGITUDE_PERIOD;
    const turned = { ...rect, minLon: rect.minLon - shift, maxLon: rect.maxLon - shift };
    const lon = to.lon - shift;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const span = spanInside(a, b, turned);
      if (span === undefined) continue;
      const dLon = b.lon - a.lon;
      const dLat = b.lat - a.lat;
      const length2 = dLon * dLon + dLat * dLat;
      const t = length2 === 0 ? 0 : clamp(((lon - a.lon) * dLon + (to.lat - a.lat) * dLat) / length2, span.from, span.to);
      const x = a.lon + dLon * t;
      const y = a.lat + dLat * t;
      const d = (x - lon) ** 2 + (y - to.lat) ** 2;
      if (d < distance) { distance = d; best = { lon: x + shift, lat: y }; }
    }
  }
  return best;
}

/**
 * 見えている線の上で、元の位置に近い所に名前を置く。そこで名前の端が画面から出るなら、全体が
 * 入るまで画面の内側へ寄せる。寄せても、名前は線に掛かったままになる。
 */
export function visibleLineNameSeat(
  preferred: WorldPoint, pixelBox: NameBox, view: WorldRect, zoom: number, points: readonly WorldPoint[], bounds: WorldRect,
): WorldPoint | undefined {
  const search = seatSearch(preferred, pixelBox, view, zoom);
  if (search === undefined) return undefined;
  const { shift, box, screen, window, ref } = search;
  const near = nearestInside(points, bounds, window, ref);
  return near && {
    lon: clamp(near.lon, screen.minLon - box.left, screen.maxLon - box.right) + shift,
    lat: clamp(near.lat, screen.minLat + box.bottom, screen.maxLat + box.top),
  };
}

/** 直前に動かした所で、今も名前の全体が画面に入り、線に掛かっているか。 */
export function lineNameSeatFitsAt(
  at: WorldPoint, box: NameBox, view: WorldRect, zoom: number, points: readonly WorldPoint[], bounds: WorldRect,
): boolean {
  if (!(zoom > 0) || !nameFitsView(at, box, view, zoom)) return false;
  const covered: WorldRect = {
    minLon: at.lon + box.left / zoom, maxLon: at.lon + box.right / zoom,
    minLat: at.lat - box.bottom / zoom, maxLat: at.lat - box.top / zoom,
  };
  return nearestInside(points, bounds, covered, at) !== undefined;
}
