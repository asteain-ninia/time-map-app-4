// 集合演算の結果から同じ地物の形を組み直すとき、輪に元の輪の id を残す（B682）。
//
// 頂点の削除は、同じ地物のより新しい年の歴史の錨の、同じ id の輪に反映する（`editing/vertex-delete-carry.ts`）。
// 組み直すたびに全部の輪へ新しい id を付けると、組み直した年にだけ反映されず、操作の順で地図が変わる。
//
// 決まり:
//   - 形の変わらない輪は、元の id のまま。
//   - 形の変わった輪は、種類（領土・穴）が同じ元の輪のうち、頂点を一番多く引き継いだものの id を持つ。1 つの id は
//     1 つの輪だけが持つ。同じ元の輪を 2 つ以上の輪が引き継いだら、頂点を多く引き継いだほう、同数なら面積の大きいほうが
//     持ち、残りは新しい id のまま。
//   - 元の輪の頂点を 1 つも引き継がない輪は、新しい id のまま。
//   - 世界の全部を囲む外周は頂点を持たないので、元もその外周のときだけ、変わらない輪と数える。
//
// 頂点は id でなく座標の鍵（`vertexCoordKey`）で数える。組み直しでは、同じ点の頂点が別の地物の頂点に置き換わったり
// （溶接）、新しい番号になったり（分割・穴あけ）するので、id で数えると引き継いだ頂点を見落とす。
//
// 地物が新しくできるとき（分割の新しい片など）には使わない。純粋。

import type { WorldCoordinate } from '../coordinate';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import type { RingId, VertexId } from '../ids';
import { isWholeWorldOutline, RING_KIND, type Shape } from '../ring';
import { vertexCoordKey } from '../vertex-weld';
import { developedRing } from '../world-ring/world-ring';
import type { RawRing } from './direct-domain';

/** 輪の内側の広さ（地図の平面の値の 2 倍）。一周の輪は、極の線までを内側に数える。 */
export const ringSizeX2 = ({ coords, circling }: RawRing): number =>
  Math.abs(planarRingSignedAreaX2(circling === undefined ? coords : developedRing(circling)));

/** 世界の全部を囲む外周を、頂点の代わりに見分ける鍵。座標の鍵とは重ならない。 */
const WHOLE_WORLD_KEY = 'whole-world';

/** 組み直す前の輪 1 つ。 */
export interface PriorRing {
  readonly id: RingId;
  readonly isOuter: boolean;
  /** 引いている頂点の座標の鍵。世界の全部を囲む外周なら {@link WHOLE_WORLD_KEY} だけ。 */
  readonly keys: ReadonlySet<string>;
}

/** 組み直す前の形 `shape` の輪。`coordinateOf` で座標の引けない頂点は数えない。 */
export function priorRingsOf(
  shape: Shape,
  coordinateOf: (id: VertexId) => WorldCoordinate | undefined,
): readonly PriorRing[] {
  return shape.rings.map((ring) => {
    const keys = new Set<string>(isWholeWorldOutline(ring) ? [WHOLE_WORLD_KEY] : []);
    for (const id of ring.vertexIds) {
      const at = coordinateOf(id);
      if (at !== undefined) keys.add(vertexCoordKey(at));
    }
    return { id: ring.id, isOuter: ring.kind === RING_KIND.Territory, keys };
  });
}

/**
 * 組み直した輪 `raws`（どれも新しい id を持つ）に、組み直す前の輪 `prior` の id を残す（このモジュールの頭の決まり）。
 * 入れ子に組む前に掛けるので、親の輪の参照は付いてくる。並びは変えない。
 */
export function keepRingIds(raws: readonly RawRing[], prior: readonly PriorRing[]): readonly RawRing[] {
  const ringsAt = new Map<string, number[]>();
  prior.forEach(({ keys }, i) => {
    for (const key of keys) {
      const list = ringsAt.get(key);
      if (list === undefined) ringsAt.set(key, [i]);
      else list.push(i);
    }
  });
  const links: { raw: number; prior: number; same: boolean; shared: number; area: number; place: string }[] = [];
  raws.forEach((ring, raw) => {
    const keys = new Set(ring.circling !== undefined && ring.coords.length === 0 ? [WHOLE_WORLD_KEY] : ring.coords.map(vertexCoordKey));
    const shared = new Map<number, number>();
    for (const key of keys) {
      for (const i of ringsAt.get(key) ?? []) if (prior[i]!.isOuter === ring.isOuter) shared.set(i, (shared.get(i) ?? 0) + 1);
    }
    if (shared.size === 0) return;
    const area = ringSizeX2(ring);
    // 頂点の数も面積も同じときに、集合演算の出力の並びで決まらないようにする。
    let place = '';
    for (const key of keys) if (place === '' || key < place) place = key;
    for (const [i, count] of shared) {
      const size = prior[i]!.keys.size;
      links.push({ raw, prior: i, same: count === size && count === keys.size, shared: count, area, place });
    }
  });
  links.sort((a, b) =>
    Number(b.same) - Number(a.same) || b.shared - a.shared || b.area - a.area ||
    (a.place < b.place ? -1 : a.place > b.place ? 1 : a.prior - b.prior));
  const kept = new Map<number, RingId>();
  const taken = new Set<RingId>();
  for (const link of links) {
    const { id } = prior[link.prior]!;
    if (kept.has(link.raw) || taken.has(id)) continue;
    kept.set(link.raw, id);
    taken.add(id);
  }
  return raws.map((ring, i) => {
    const id = kept.get(i);
    return id === undefined ? ring : { ...ring, id };
  });
}
