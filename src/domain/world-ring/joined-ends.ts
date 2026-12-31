// 地図の左右の端まで描いて、東西の端がつながる面を、一周の輪に書き直す（技術方針 §6.27）。
//
// 地図の左右の端は同じ場所なので、そのまま記録すると、同じ位置に違う番号の頂点が 2 つずつでき、
// 地図の端に境が残る。集合演算に 1 度通すと、端の辺が消えて海岸線だけになる。極に届かない面は、
// 一周の外周と一周の穴になる。一周の線が残らない面（世界の全部と、海が普通の穴だけの面）は、
// 点が 0 個の外周になる。土地は変わらない。
//
// 直すのは、両端が長さを持って重なる形だけ。端の手前で止めた面と、1 点で触れる面はそのまま。
// 面の追加と、穴・飛び地の追加が使い、開いたファイルは直さない。

import type { WorldCoordinate } from '../coordinate';
import { LONGITUDE_PERIOD, samePointKey } from '../geo/seam';
import { cellRingSignedAreaX2 } from '../geo/planar-area';
import { orientationSign } from '../geometry/predicates';
import { quantizeScalar, toCellCoordinates } from '../geometry/quantize';
import type { PoleSide } from '../ring';
import { oppositeSide } from './circling-draft';
import { normalizedWorldArea } from './world-area-ops';
import { sameWorldLand } from './world-land';
import { isPole } from './pole-corner';
import { developedRing, hasRepeatedPoint, ordinaryRing, pointsOf, WORLD_RING_KIND, type WorldArea, type WorldRing } from './world-ring';

/** 書き直した輪 1 つ。`circlingSide` が無ければ普通の輪。 */
export interface JoinedRing<P> {
  readonly vertices: readonly P[];
  readonly circlingSide?: PoleSide;
}

/** 書き直した輪郭。外周は、必ず一周の輪郭。一周の線が残らない面では、点が 0 個になる。 */
export interface JoinedOutline<P> {
  readonly outer: JoinedRing<P> & { readonly circlingSide: PoleSide };
  readonly holes: readonly JoinedRing<P>[];
}

/**
 * 連続した経度の輪 `ring` の東西の端が重なるなら、一周の輪に書き直した形を返す。重ならなければ
 * null。`vertices` は描いた点。同じ場所に 2 つあれば、`prefers` が真のほうを使う。`added` は、
 * 追加する点を作成する関数。両極を結ぶ面で広い側にしたときには、計算前後の土地の一致も確かめる。
 */
export function joinedOutline<P extends { readonly coordinate: WorldCoordinate }>(
  ring: readonly WorldCoordinate[],
  vertices: readonly P[],
  prefers: (vertex: P) => boolean,
  added: (coordinate: WorldCoordinate) => P,
  verifyLand = false,
): JoinedOutline<P> | null {
  const lons = ring.map(({ lon }) => lon);
  if (quantizeScalar(Math.max(...lons) - Math.min(...lons)) < LONGITUDE_PERIOD) return null;
  const original = [{ outer: ordinaryRing(ring), holes: [] }];
  const joined = normalizedWorldArea(original);
  if (!joined.ok) return null;
  const [piece, ...others] = joined.area;
  if (piece === undefined || others.length > 0) return null;
  const { outer, holes } = piece;
  if (outer.kind !== WORLD_RING_KIND.Circling || hasRepeatedPoint(piece)) return null;
  // 両極の反対側へ広げて記録する場合は、つなぐ前の土地との一致をもう一度確かめる。
  if (verifyLand && (
    exactCellAreaX2(original) !== exactCellAreaX2(joined.area) ||
    !keepsBendingPoints(ring, joined.area) ||
    !sameWorldLand(original, joined.area)
  )) return null;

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

// 目盛り程度の海も実在する。丸めを許す土地の比較だけでは、細い部分が失われることがある。
function exactCellAreaX2(area: WorldArea): bigint {
  const absArea = (ring: WorldRing): bigint => {
    const signed = cellRingSignedAreaX2(toCellCoordinates(developedRing(ring)));
    return signed < 0n ? -signed : signed;
  };
  return area.reduce((total, { outer, holes }) =>
    total + absArea(outer) - holes.reduce((sum, hole) => sum + absArea(hole), 0n), 0n);
}

// 極の線は仮のもの。極以外の曲がる角が消えるなら、同じ土地とみなさず元の輪を残す。
function keepsBendingPoints(ring: readonly WorldCoordinate[], area: WorldArea): boolean {
  const cells = toCellCoordinates(ring);
  const retained = new Set(pointsOf(area).map(samePointKey));
  return ring.every((p, i) => isPole(p) ||
    orientationSign(cells[(i + cells.length - 1) % cells.length]!, cells[i]!, cells[(i + 1) % cells.length]!) === 0 ||
    retained.has(samePointKey(p)));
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
