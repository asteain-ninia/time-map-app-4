// B537: 予告と確定で同じ座標の和を別々に求めない。覚えるのは採番前の計算だけ。
import type { WorldCoordinate } from '../coordinate';
import { countValues, type GeoMultiPolygon } from '../geometry/types';
import type { PeriodicUnion } from '../promotion/periodic-union';

type ComputeRecordUnion = (areas: readonly GeoMultiPolygon[], keepPoints: readonly WorldCoordinate[]) => PeriodicUnion;

// 4,499 頂点の面 2 つ・10 歴上点の予告と確定の往復で保持できる程度に限る。入力スカラーと出力の
// 座標・配列の要素の合計に上限を設ける。小さい形状は照合のコストを掛けない。
const MAX_ENTRIES = 16;
const MAX_VALUES = 640_000;
const MIN_POINTS = 1024;

interface Entry {
  readonly key: Float64Array;
  readonly result: Extract<PeriodicUnion, { readonly kind: 'ok' }>;
  readonly cost: number;
}

/**
 * 片・輪・点の順序と区切りを含む正確な入力。格子に丸めた値や面積・外接矩形で同一とはみなさない。
 * 元の座標への参照ではなく数値をコピーする。戻す候補点も順序を含めて全件コピーする。
 */
function keyOf(areas: readonly GeoMultiPolygon[], keepPoints: readonly WorldCoordinate[]): Float64Array | undefined {
  const length = 2 + 2 * keepPoints.length + areas.reduce((n, area) => n + countValues(area), 0);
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
 * 同じ順序・同じ内容の入力に限り、成功した和の計算結果をキャッシュして使い回す。失敗した結果は
 * キャッシュしない。古いキャッシュは、件数と入出力の値の合計の両方を基準に破棄する。記録や
 * 採番された地物は保持しない。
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
    const cost = key.length + countValues(result.area);
    if (cost > MAX_VALUES) return result;
    while (entries.length >= MAX_ENTRIES || total + cost > MAX_VALUES) {
      total -= entries.shift()!.cost;
    }
    entries.push({ key, result, cost });
    total += cost;
    return result;
  };
}
