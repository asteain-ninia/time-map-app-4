// 地図の左右の端まで描いて、東の端と西の端がつながる面の輪郭を、一周の輪郭に書き直す（B665。技術方針 §6.27）。
//
// 地図の左右の端は同じ場所なので、両端が重なる面は世界を一周している。そのまま記録すると、同じ座標に番号の違う頂点が
// 2 つずつある普通の輪になり、地図の端に境が残る。集合演算に 1 度通すと、重なった端の辺と極の線が消え、海岸線だけの一周の
// 輪郭になる。極に届かない面は、一周の外周と、一周の穴になる。土地の範囲は変わらない。
//
// 直すのは、両端が目盛りの上で同じ位置に、長さを持って重なる形だけ。端の手前で止めた面と、1 点だけで触れる面は、
// 描いたままにする。面情報の追加と、穴・飛び地の追加が使い、開いたファイルの輪は直さない。
//
// 純粋（I/O・時計・乱数なし）。

import type { WorldCoordinate } from '../coordinate';
import { LONGITUDE_PERIOD, samePointKey } from '../geo/seam';
import { quantizeScalar } from '../geometry/quantize';
import type { PoleSide } from '../ring';
import { oppositeSide } from './circling-draft';
import { normalizedWorldArea } from './world-area-ops';
import { ordinaryRing, WORLD_RING_KIND, type WorldRing } from './world-ring';

/** 書き直した輪 1 つ。`circlingSide` が無ければ普通の輪。 */
export interface JoinedRing<P> {
  readonly vertices: readonly P[];
  readonly circlingSide?: PoleSide;
}

/** 書き直した輪郭。外周は、必ず一周の輪郭。 */
export interface JoinedOutline<P> {
  readonly outer: JoinedRing<P> & { readonly circlingSide: PoleSide };
  readonly holes: readonly JoinedRing<P>[];
}

/**
 * 連続した経度で並べた普通の輪 `ring` の、東西の端が重なるなら、一周の輪郭に書き直した形。重ならなければ null。
 * `vertices` は、描いた点（座標と、吸着先などの付属の情報）。同じ場所に 2 つあれば `prefers` が真のほうを使う。
 * `added` は、追加する点を作る関数。
 */
export function joinedOutline<P extends { readonly coordinate: WorldCoordinate }>(
  ring: readonly WorldCoordinate[],
  vertices: readonly P[],
  prefers: (vertex: P) => boolean,
  added: (coordinate: WorldCoordinate) => P,
): JoinedOutline<P> | null {
  const lons = ring.map(({ lon }) => lon);
  if (quantizeScalar(Math.max(...lons) - Math.min(...lons)) < LONGITUDE_PERIOD) return null;
  const joined = normalizedWorldArea([{ outer: ordinaryRing(ring), holes: [] }]);
  const [piece, ...others] = joined.ok ? joined.area : [];
  if (piece === undefined || others.length > 0) return null;
  const { outer, holes } = piece;
  if (outer.kind !== WORLD_RING_KIND.Circling || outer.points.length === 0) return null;
  const keys = [outer, ...holes].flatMap(({ points }) => points.map(samePointKey));
  if (new Set(keys).size < keys.length) return null;

  const drawn = new Map<string, P>();
  for (const vertex of vertices) {
    const key = samePointKey(vertex.coordinate);
    const before = drawn.get(key);
    if (before === undefined || (!prefers(before) && prefers(vertex))) drawn.set(key, vertex);
  }
  const verticesOf = ({ points }: WorldRing): readonly P[] => points.map((p) => drawn.get(samePointKey(p)) ?? added(p));
  return {
    outer: { vertices: verticesOf(outer), circlingSide: outer.poleSide },
    holes: holes.map((hole) => ({
      vertices: verticesOf(hole),
      ...(hole.kind === WORLD_RING_KIND.Circling ? { circlingSide: hole.poleSide } : {}),
    })),
  };
}

/**
 * 帯の形の外周と一周の穴を、外周が `side` の極の側へ広がる並びにした形。土地は変わらない。一周の輪の中に入れる帯は、入れる先と
 * 同じ側でなければ収まらない。極まで届く形は、側が 1 つに決まるのでそのまま返す。
 */
export function outlineToward<P>(outline: JoinedOutline<P>, side: PoleSide): JoinedOutline<P> {
  const far = outline.holes.find((hole) => hole.circlingSide !== undefined);
  if (outline.outer.circlingSide === side || far === undefined) return outline;
  const near: JoinedRing<P> = { vertices: outline.outer.vertices, circlingSide: oppositeSide(outline.outer.circlingSide) };
  return {
    outer: { vertices: far.vertices, circlingSide: side },
    holes: outline.holes.map((hole) => (hole === far ? near : hole)),
  };
}
