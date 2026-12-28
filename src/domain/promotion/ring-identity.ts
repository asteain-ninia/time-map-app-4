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
// 1 回の編集で同じ地物の年ごとの記録を組むときは、その地物がほかの年に持つ輪も渡す（{@link ringsInOrder}。B683）。
// 削除は同じ地物の記録の間だけで反映するので、年ごとに別の id を付けると、同じ土地の輪が続いていても反映されない。
// ほかの年の輪は、角を共有するだけで別の土地を囲むことがある（下位領域が移って、直轄領が南半分から北半分へ替わる形）。
// その id を引き継ぐと、触っていない年の別の土地から頂点が消えるので、囲む所が重なる輪からだけ引き継ぐ。世界を一周する輪は、
// 内側の極までを囲む所とする。
//
// ほかの地物の輪の id を引き継ぐのは、1 枚の面が集約地物と直轄領に分かれるときと、その逆だけ。地物が新しくできるほかの
// とき（分割の新しい片など）には使わない。輪の id は、どこでも地物ごとに引くので、2 つの地物が同じ id の輪を持ってよい。
// 純粋。

import type { AnchorEntry } from '../anchor-series';
import { FEATURE_KIND } from '../feature';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import type { FeatureId, RingId, VertexId } from '../ids';
import { createShape, createTerritoryRing, isWholeWorldOutline, RING_KIND, type Ring, type Shape } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { Vertex } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { developedRing } from '../world-ring/world-ring';
import type { RawRing } from './direct-domain';
import { landOfShape, landsShareLand, type Land } from './land';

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
  /** ほかの年の輪なら、その輪が囲む所（読めなければ undefined）。囲む所が重なる輪だけが id を引き継ぐ。 */
  readonly otherYear?: { readonly circling: boolean; readonly inside: () => Land | undefined };
  /** 先に当てる順（小さいほうが先。無ければ 0）。{@link ringsInOrder} が書く。 */
  readonly order?: number;
}

/** 組み直す前の形 `shape` の輪。`vertices` に無い頂点は数えない。 */
export function priorRingsOf(shape: Shape, vertices: ReadonlyMap<VertexId, Vertex>): readonly PriorRing[] {
  return shape.rings.map((ring) => {
    const keys = new Set<string>(isWholeWorldOutline(ring) ? [WHOLE_WORLD_KEY] : []);
    for (const id of ring.vertexIds) {
      const at = vertices.get(id)?.coordinate;
      if (at !== undefined) keys.add(vertexCoordKey(at));
    }
    return { id: ring.id, isOuter: ring.kind === RING_KIND.Territory, keys };
  });
}

/** 地物の自分の記録 1 つの、始まりと輪。 */
export interface RingsAt {
  readonly start: TimePoint;
  readonly rings: readonly PriorRing[];
}

/** 記録の輪 `ring` が囲む所。穴も、その中を答える。一周の輪は、内側の極までを含む。読めなければ undefined。 */
export const insideOfRing = ({ id, vertexIds, circlingSide }: Ring, vertices: ReadonlyMap<VertexId, Vertex>): Land | undefined =>
  landOfShape(createShape([createTerritoryRing(id, vertexIds, undefined, circlingSide)]), { byId: vertices });

/** `start` に始まる記録の形 `shape` の輪を、ほかの年から見る形で返す。 */
export const ringsAt = (start: TimePoint, shape: Shape, vertices: ReadonlyMap<VertexId, Vertex>): RingsAt => ({
  start,
  rings: priorRingsOf(shape, vertices).map((prior, i) => {
    const ring = shape.rings[i]!;
    return { ...prior, otherYear: { circling: ring.circlingSide !== undefined, inside: () => insideOfRing(ring, vertices) } };
  }),
});

/** 地物 `id` の自分の歴史の錨 `entries` のうち、面の記録の輪。 */
export function ownRingsOf(entries: readonly AnchorEntry[], id: FeatureId): readonly RingsAt[] {
  return entries.flatMap(({ start, anchor: { snapshot } }) => {
    const own = snapshot.features.find((f) => f.id === id);
    return own?.kind === FEATURE_KIND.Leaf ? [ringsAt(start, own.shape, snapshot.vertices.byId)] : [];
  });
}

/**
 * 地物自身の記録 `records` の輪を、`at` に近い年から並べる: `at` 以前の記録を新しい順に、次に `at` より後の記録を古い
 * 順に。始まりが同じ記録（この編集で組み直した記録と、その前の記録）は、並びで後ろのものを優先する。
 */
export function ownRingsAround(records: readonly RingsAt[], at: TimePoint, calendar: Calendar): readonly PriorRing[] {
  const sorted = records
    .map((record, i) => ({ record, i, late: compare(record.start, at, calendar) > 0 }))
    .sort((a, b) => {
      if (a.late !== b.late) return a.late ? 1 : -1;
      const order = compare(a.record.start, b.record.start, calendar);
      return (a.late ? order : -order) || b.i - a.i;
    });
  return sorted.flatMap(({ record }) => record.rings);
}

/**
 * 組み直す前の輪の候補 `groups` を、前の組から順に割り当てる 1 つの並びにする。前の組の輪を引き継いだ輪は、後の組は
 * 参照しない。同じ id の輪が 2 つ以上あれば（同じ輪の別の年の形）、先に出てきた 1 つだけを使う。
 */
export function ringsInOrder(...groups: readonly (readonly PriorRing[])[]): readonly PriorRing[] {
  const seen = new Set<RingId>();
  return groups.flatMap((rings, order) =>
    rings.flatMap((ring) => {
      if (seen.has(ring.id)) return [];
      seen.add(ring.id);
      return [{ ...ring, order }];
    }),
  );
}

/** 組み直した輪が囲む所。一周の輪は、内側の極までを含む。 */
const insideOf = ({ coords, circling }: RawRing): Land =>
  circling === undefined ? { kind: 'planar', shape: [[coords]] } : { kind: 'world', shape: [{ outer: circling, holes: [] }] };

/**
 * 組み直した輪が、ほかの年の輪の領域 `other` と重なる範囲を囲むか。`other` が読めなければ、重ならないものとして
 * 扱う。
 */
const enclosesSameLand = (ring: RawRing, other: Land | undefined): boolean =>
  other !== undefined && landsShareLand(insideOf(ring), other);

/**
 * 組み直した輪 `raws`（どれも新しい id を持つ）に、組み直す前の輪 `prior` の id を引き継ぐ（このモジュールの先頭の
 * 規約）。入れ子に組む前に適用するので、親の輪の参照も保たれる。並び順は変えない。
 */
export function keepRingIds(raws: readonly RawRing[], prior: readonly PriorRing[]): readonly RawRing[] {
  const priorAt = new Map<string, number[]>();
  prior.forEach(({ keys }, i) => {
    for (const key of keys) {
      const list = priorAt.get(key);
      if (list === undefined) priorAt.set(key, [i]);
      else list.push(i);
    }
  });
  const links: { raw: number; prior: number; order: number; same: boolean; shared: number; area: number; place: string }[] = [];
  raws.forEach((ring, raw) => {
    const keys = new Set(ring.circling !== undefined && ring.coords.length === 0 ? [WHOLE_WORLD_KEY] : ring.coords.map(vertexCoordKey));
    const shared = new Map<number, number>();
    for (const key of keys) {
      for (const i of priorAt.get(key) ?? []) if (prior[i]!.isOuter === ring.isOuter) shared.set(i, (shared.get(i) ?? 0) + 1);
    }
    if (shared.size === 0) return;
    const area = ringSizeX2(ring);
    // 頂点の数も面積も同じときに、集合演算の出力の並びで決まらないようにする。
    let place = '';
    for (const key of keys) if (place === '' || key < place) place = key;
    for (const [i, count] of shared) {
      const size = prior[i]!.keys.size;
      links.push({ raw, prior: i, order: prior[i]!.order ?? 0, same: count === size && count === keys.size, shared: count, area, place });
    }
  });
  links.sort((a, b) =>
    a.order - b.order || Number(b.same) - Number(a.same) || b.shared - a.shared || b.area - a.area ||
    (a.place < b.place ? -1 : a.place > b.place ? 1 : a.prior - b.prior));
  const kept = new Map<number, RingId>();
  const taken = new Set<RingId>();
  for (const link of links) {
    const { id, otherYear } = prior[link.prior]!;
    if (kept.has(link.raw) || taken.has(id)) continue;
    if (otherYear !== undefined) {
      const ring = raws[link.raw]!;
      // 頂点の組が同じ通常の輪は、囲む範囲も同じとみなす。一周の輪は、同じ頂点でも囲む極が
      // 反対になることがある。
      const sameLand = link.same && ring.circling === undefined && !otherYear.circling;
      if (!sameLand && !enclosesSameLand(ring, otherYear.inside())) continue;
    }
    kept.set(link.raw, id);
    taken.add(id);
  }
  return raws.map((ring, i) => {
    const id = kept.get(i);
    return id === undefined ? ring : { ...ring, id };
  });
}
