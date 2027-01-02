// 地物の形を組み直すときに、輪に元の輪の id を残す。
//
// 頂点の削除は、同じ地物の、より新しい年の、同じ id の輪にも反映する
// （`editing/vertex-delete-carry.ts`）。組み直すたびに新しい id を付けると、反映されなくなる。
//
// - 形の変わらない輪は、元の id のまま。
// - 形の変わった輪は、種類（領土・穴）が同じ元の輪のうち、頂点を一番多く引き継いだものの
//   id を持つ。1 つの id は 1 つの輪だけが持つ。同じ元の輪を複数の輪が引き継いだら、
//   引き継いだ頂点の多いほう、同数なら面積の大きいほうが持つ。
// - 頂点を 1 つも引き継がない輪は、新しい id のまま。
// - 世界の全部を囲む外周は頂点を持たないので、元も同じ外周のときだけ、変わらない輪と数える。
//
// 頂点は id ではなく座標（`vertexCoordKey`）で数える。組み直すと、同じ点の頂点の
// id が変わることがある。
//
// 同じ地物がほかの年に持つ輪も渡す（{@link ringsInOrder}）。ただし、囲む所が重なる輪からだけ
// 引き継ぐ。角を共有するだけの、別の土地を囲む輪の id を引き継ぐと、触っていない年から頂点が
// 消える。
//
// ほかの地物の輪の id を引き継ぐのは、1 枚の面が集約地物と直轄領に分かれるときと、その逆だけ。輪の
// id は地物ごとに引くので、2 つの地物が同じ id の輪を持ってよい。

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

/** 世界の全部を囲む外周を、頂点の代わりに見分けるキー。座標のキーとは重ならない。 */
const WHOLE_WORLD_KEY = 'whole-world';

/** 組み直す前の輪 1 つ。 */
export interface PriorRing {
  readonly id: RingId;
  readonly isOuter: boolean;
  /** 使っている頂点の座標のキー。世界の全部を囲む外周なら {@link WHOLE_WORLD_KEY} だけ。 */
  readonly keys: ReadonlySet<string>;
  /**
   * ほかの年の輪なら、その輪が囲む範囲（読めなければ undefined）。囲む範囲が重なる輪だけが、id を
   * 引き継ぐ。
   */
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

/**
 * 記録の輪 `ring` が囲む範囲。穴なら、その中。一周の輪は、内側の極までを含む。読めなければ
 * undefined。
 */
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
 * 地物自身の記録 `records` の輪を、`at` に近い年から並べる。`at` 以前の記録を新しい順に、次に `at`
 * より新しい記録を古い順に並べる。始まりが同じなら、並びで後ろのものを優先する。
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
 * 組み直す前の輪の候補 `groups` を、前の組から順に当てる 1 つの並びにする。同じ id の輪が 2 つ
 * 以上あれば（同じ輪の別の年の形）、最初の 1 つだけを使う。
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
 * 組み直した輪が、ほかの年の輪が囲む範囲 `other` と重なるか。`other` を読めなければ、
 * 重ならないとみなす。
 */
const enclosesSameLand = (ring: RawRing, other: Land | undefined): boolean =>
  other !== undefined && landsShareLand(insideOf(ring), other);

/**
 * 組み直した輪 `raws` に、組み直す前の輪 `prior` の id を引き継ぐ。親子関係を組む前に呼ぶ。並び順は
 * 変えない。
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
      // 同じ頂点の普通の輪は、囲む所も同じとみなす。一周の輪は、同じ頂点でも反対の極を
      // 囲むことがある。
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
