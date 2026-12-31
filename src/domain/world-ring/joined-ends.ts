// 地図の左右の端まで描いて、東西の端がつながる面を、一周の輪に書き直す（技術方針 §6.27）。
//
// 地図の左右の端は同じ場所なので、そのまま記録すると、同じ位置に違う番号の頂点が 2 つずつでき、
// 地図の端に境が残る。集合演算に 1 度通すと、端の辺が消えて海岸線だけになる。極に届かない面は、
// 一周の外周と一周の穴になる。世界の全部を覆う面は、線が残らないので、点が 0 個の外周だけになる。
// 土地は変わらない。
//
// 直すのは、両端が長さを持って重なる形だけ。端の手前で止めた面と、1 点で触れる面はそのまま。
// 面の追加と、穴・飛び地の追加が使い、開いたファイルは直さない。

import type { WorldCoordinate } from '../coordinate';
import { LONGITUDE_PERIOD, samePointKey } from '../geo/seam';
import { quantizeScalar } from '../geometry/quantize';
import type { PoleSide } from '../ring';
import { oppositeSide } from './circling-draft';
import { normalizedWorldArea } from './world-area-ops';
import { hasRepeatedPoint, ordinaryRing, WORLD_RING_KIND, type WorldRing } from './world-ring';

/** 書き直した輪 1 つ。`circlingSide` が無ければ普通の輪。 */
export interface JoinedRing<P> {
  readonly vertices: readonly P[];
  readonly circlingSide?: PoleSide;
}

/** 書き直した輪郭。外周は、必ず一周の輪郭。世界の全部なら、点が 0 個になる。 */
export interface JoinedOutline<P> {
  readonly outer: JoinedRing<P> & { readonly circlingSide: PoleSide };
  readonly holes: readonly JoinedRing<P>[];
}

/**
 * 連続した経度の輪 `ring` の東西の端が重なるなら、一周の輪に書き直した形を返す。重ならなければ
 * null。`vertices` は描いた点。同じ場所に 2 つあれば、`prefers` が真のほうを使う。`added` は、
 * 追加する点を作成する関数。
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
  if (outer.kind !== WORLD_RING_KIND.Circling || (outer.points.length === 0 && holes.length > 0)) return null;
  if (hasRepeatedPoint(piece)) return null;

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
 * 一周の外周と一周の穴の組を、外周が `side` の極の側へ広がるように並べ直す。土地は変わらない。
 * 一周の輪の中に入れるときは、入れる先と側を合わせる。極まで届く形は、側が
 * 1 つに決まるのでそのまま。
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
