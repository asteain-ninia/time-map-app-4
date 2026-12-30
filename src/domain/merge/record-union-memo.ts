// 予告と確定で同じ座標の和を別々に求めない。覚えるのは採番前の計算だけ。
import type { WorldCoordinate } from '../coordinate';
import { countValues, type GeoMultiPolygon } from '../geometry/types';
import type { PeriodicUnion } from '../promotion/periodic-union';

type ComputeRecordUnion = (areas: readonly GeoMultiPolygon[], keepPoints: readonly WorldCoordinate[]) => PeriodicUnion;

// 数千頂点の面 2 つを 10 の歴上点で合体するときの、予告と確定で使い回せる量に限る。件数と、
// 入力と結果の値の合計に上限を設ける。小さい形は、比べる手間のほうが大きいので覚えない。
const MAX_ENTRIES = 16;
const MAX_VALUES = 640_000;
const MIN_POINTS = 1024;

interface Entry {
  readonly key: Float64Array;
  readonly result: Extract<PeriodicUnion, { readonly kind: 'ok' }>;
  readonly cost: number;
}

/** 順序と区切りを含めた、正確な入力。丸めた値・面積・外接矩形では、同じ入力とみなさない。 */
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
 * 順序も内容も同じ入力なら、前回の結果を再利用する。失敗した結果は保持しない。古いものは、件数と
 * 値の合計の上限に従って削除する。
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
