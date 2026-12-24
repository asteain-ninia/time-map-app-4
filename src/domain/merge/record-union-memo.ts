// B537: 予告と確定で同じ座標の和を別々に求めない。覚えるのは採番前の計算だけ。
import type { WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon } from '../geometry/types';
import type { PeriodicUnion } from '../promotion/periodic-union';

type ComputeRecordUnion = (areas: readonly GeoMultiPolygon[], keepPoints: readonly WorldCoordinate[]) => PeriodicUnion;

// 4,499 頂点の面2つ・10歴上点の予告と確定の往復を保てる程度に限る。
// 入力スカラーと出力の座標・配列の要素の合計に上限を設ける。小さい形は照合の費用を掛けない。
const MAX_ENTRIES = 16;
const MAX_VALUES = 640_000;
const MIN_POINTS = 1024;

interface Entry {
  readonly key: Float64Array;
  readonly result: Extract<PeriodicUnion, { readonly kind: 'ok' }>;
  readonly cost: number;
}

function areaValues(area: GeoMultiPolygon): number {
  let count = 1;
  for (const polygon of area) {
    count += 1;
    for (const ring of polygon) count += 1 + 2 * ring.length;
  }
  return count;
}

/**
 * 片・輪・点の順と区切りを含む正確な入力。格子に丸めた値や面積・外接矩形で同じとはみなさない。
 * 元の座標の参照ではなく数を写す。戻す候補点も順序込みで全件を写す。
 */
function keyOf(areas: readonly GeoMultiPolygon[], keepPoints: readonly WorldCoordinate[]): Float64Array | undefined {
  const length = 2 + 2 * keepPoints.length + areas.reduce((n, area) => n + areaValues(area), 0);
  if (length < 2 * MIN_POINTS || length > MAX_VALUES) return undefined;
  const key = new Float64Array(length);
  let i = 0;
  const point = (c: WorldCoordinate): void => {
    key[i++] = c.lon;
    key[i++] = c.lat;
  };
  key[i++] = areas.length;
  for (const area of areas) {
    key[i++] = area.length;
    for (const polygon of area) {
      key[i++] = polygon.length;
      for (const ring of polygon) {
        key[i++] = ring.length;
        for (const c of ring) point(c);
      }
    }
  }
  key[i++] = keepPoints.length;
  for (const c of keepPoints) point(c);
  return key;
}

function sameKey(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/**
 * 同じ順序・同じ体の入力に限り、成功した和を使い回す。計算の断りは覚えない。
 * 古い覚えは件数と入力・出力の値の合計の両方で落とす。記録や採番された地物は持たない。
 */
export function memoizeRecordUnion(compute: ComputeRecordUnion): ComputeRecordUnion {
  const entries: Entry[] = [];
  let total = 0;
  return (areas, keepPoints) => {
    const key = keyOf(areas, keepPoints);
    if (key === undefined) return compute(areas, keepPoints);
    const index = entries.findIndex((entry) => sameKey(entry.key, key));
    if (index >= 0) {
      const entry = entries.splice(index, 1)[0]!;
      entries.push(entry);
      return entry.result;
    }
    const result = compute(areas, keepPoints);
    if (result.kind !== 'ok') return result;
    const cost = key.length + areaValues(result.area);
    if (cost > MAX_VALUES) return result;
    while (entries.length >= MAX_ENTRIES || total + cost > MAX_VALUES) {
      total -= entries.shift()!.cost;
    }
    entries.push({ key, result, cost });
    total += cost;
    return result;
  };
}
