// 日付変更線で切れた土地をつなぐ。描画と当たり判定だけに使い、記録は変えない。
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { LONGITUDE_PERIOD } from '../geo/seam';
import { normalizedWorldArea } from './world-area-ops';
import { sameWorldLand, worldAreaOfPlanar } from './world-land';
import { circlingCoast, developedRing, isReadableRing, WORLD_RING_KIND, type WorldArea, type WorldPiece, type WorldRing } from './world-ring';

interface SeamSide {
  readonly south: number;
  readonly north: number;
  readonly piece: number;
}

// まだ経度を丸めていない頂点を日付変更線とみなさない。
const onSeam = (lon: number): boolean =>
  lon === 180 + Math.round((lon - 180) / LONGITUDE_PERIOD) * LONGITUDE_PERIOD;

// 展開する前に使える必要条件だけ。点で接するだけの輪も、この辺がなければつながない。
const hasSeamEdge = (ring: GeoRing): boolean =>
  ring.some((a, i) => onSeam(a.lon) && onSeam(ring[(i + 1) % ring.length]!.lon));

/** 正の長さを持つ経線の辺。その両側のうち、土地がある方で分ける。穴では向きを逆に読む。 */
function seamSides(area: WorldArea): readonly [SeamSide[], SeamSide[]] {
  const sides: [SeamSide[], SeamSide[]] = [[], []];
  area.forEach(({ outer, holes }, p) => [outer, ...holes].forEach((world, r) => {
    // ほとんどの輪は日付変更線の上に辺を持たないので、展開して回る向きを求める必要がない。
    const ring = world.points;
    if (!hasSeamEdge(ring)) return;
    if (!isReadableRing(world)) return;
    const hole = r !== 0;
    if (world.kind === WORLD_RING_KIND.Circling) {
      // 一周の海岸線は西から東へ進み、極側で土地の側が決まる。帯をふさぐ仮の経線は調べない。
      append(circlingCoast(world, { first: 0, last: 0 }), (world.poleSide === 'north') !== hole, false, p, sides);
    } else {
      const points = developedRing(world);
      const signed = planarRingSignedAreaX2(points);
      if (signed !== 0) append(points, (signed > 0) !== hole, true, p, sides);
    }
  }));
  return sides;
}

function append(ring: GeoRing, landOnLeft: boolean, closed: boolean, piece: number, sides: readonly [SeamSide[], SeamSide[]]): void {
  const edges = closed ? ring.length : ring.length - 1;
  for (let i = 0; i < edges; i += 1) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    if (a.lat === b.lat || a.lon !== b.lon || !onSeam(a.lon)) continue;
    const side = (b.lat > a.lat) === landOnLeft ? 0 : 1;
    sides[side].push({ south: Math.min(a.lat, b.lat), north: Math.max(a.lat, b.lat), piece });
  }
}

/**
 * 東西の端が長さを持って接する面を、1 つにつなぐ。離れた飛び地は変更しない。読み取れないか、同じ
 * 領域になると確認できなければ、そのままにする。
 */
export function joinDisplaySeams(area: GeoMultiPolygon): WorldArea | undefined {
  // ほとんどの地物は、日付変更線に辺を持たない。
  if (!area.some((piece) => piece.some(hasSeamEdge))) return undefined;
  return joinWorldDisplaySeams(worldAreaOfPlanar(area));
}

/** 一周の輪を持つ面の普通の飛び地にも同じ決まりを使う。 */
export function joinWorldDisplaySeams(original: WorldArea): WorldArea | undefined {
  const sides = seamSides(original);
  for (const list of sides) {
    list.sort((a, b) => a.south - b.south || a.north - b.north);
    // 同じ側に重なる土地がある壊れた形は、表示だけで都合よく合成しない。
    if (list.some((a, i) => i > 0 && a.south < list[i - 1]!.north)) return undefined;
  }
  if (sides.some((list) => list.length === 0)) return undefined;
  const parent = original.map((_, i) => i);
  const leader = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  };
  const touched = new Set<number>();
  let i = 0, j = 0;
  while (i < sides[0].length && j < sides[1].length) {
    const a = sides[0][i]!, b = sides[1][j]!;
    if (Math.max(a.south, b.south) < Math.min(a.north, b.north)) {
      parent[leader(b.piece)] = leader(a.piece);
      touched.add(a.piece);
      touched.add(b.piece);
    }
    if (a.north <= b.north) i += 1;
    if (b.north <= a.north) j += 1;
  }
  if (touched.size === 0) return undefined;
  const groups = new Map<number, WorldPiece[]>();
  for (const [p, piece] of original.entries()) {
    const lead = leader(p);
    const list = groups.get(lead);
    if (list === undefined) groups.set(lead, [piece]);
    else list.push(piece);
  }
  const joined: WorldArea[] = [];
  let changed = false;
  for (const [p, group] of groups) {
    if (!touched.has(p)) {
      joined.push(group);
      continue;
    }
    const sum = normalizedWorldArea(group);
    if (!sum.ok || sum.area.some(({ outer }) => widerThanTurn(outer)) || !sameWorldLand(group, sum.area)) {
      joined.push(group);
      continue;
    }
    joined.push(sum.area);
    changed = true;
  }
  return changed ? joined.flat() : undefined;
}

/** 1 周より長く巻く輪では、穴が別の周へ移ることがあるので、つながない。 */
function widerThanTurn(ring: WorldRing): boolean {
  if (ring.kind === WORLD_RING_KIND.Circling) return false;
  if (!isReadableRing(ring)) return true;
  let west = Infinity, east = -Infinity;
  for (const { lon } of developedRing(ring)) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return east - west > LONGITUDE_PERIOD;
}
