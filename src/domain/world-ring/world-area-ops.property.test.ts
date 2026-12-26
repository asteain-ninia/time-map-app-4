// 世界を一周する輪郭の計算を、種を固定した乱数の形で確かめる。
// 点の内外は、計算の側と別の数え方（極まで上る経線が海岸線を横切る回数）を正解にする。
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createGeoParams } from '../geo/geo-params';
import { locatePointInMultiPolygon, POINT_LOCATION } from '../geometry/predicates';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import { vertexCoordKey } from '../vertex-weld';
import {
  combineWorldAreas,
  divideWorldArea,
  normalizedWorldArea,
  WORLD_AREA_FAILURE,
  type DividingLine,
} from './world-area-ops';
import {
  circlingRing,
  isReadableRing,
  locateInWorldArea,
  ordinaryRing,
  worldAreaDeg2,
  worldAreaKm2,
  developedArea,
  worldRingContainment,
  worldRingsOverlap,
  type WorldArea,
  type WorldRing,
} from './world-ring';

type Random = () => number;
function seeded(seed: number): Random {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (random: Random, low: number, high: number): number => low + (high - low) * random();
const fold = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
const at = (lon: number, lat: number): WorldCoordinate =>
  createCoordinate(Math.round(fold(lon) * 1000) / 1000, Math.round(lat * 1000) / 1000);

// --- 乱数の形 ----------------------------------------------------------------

/** 海岸線。階段のような線を、緯度に比例して経度の向きへずらすので、途中で経度が戻る所ができる。自分とは交わらない。 */
function coast(random: Random, middle: number, swing: number, shear: number): WorldCoordinate[] {
  const count = 6 + Math.floor(random() * 8);
  const origin = between(random, -180, 180);
  return Array.from({ length: count }, (_, i) => {
    const lat = middle + between(random, -swing, swing);
    return at(origin + ((i + between(random, 0.05, 0.95)) * 360) / count + shear * (lat - middle), lat);
  });
}

/** 中心から見て星形の普通の輪。東西の端をまたぐこともある。 */
function blob(random: Random, lon: number, lat: number, size: number): WorldCoordinate[] {
  const count = 4 + Math.floor(random() * 6);
  return Array.from({ length: count }, (_, i) => {
    const angle = ((i + between(random, 0.1, 0.9)) * 2 * Math.PI) / count;
    const reach = size * between(random, 0.35, 1);
    return at(lon + 1.6 * reach * Math.cos(angle), lat + reach * Math.sin(angle));
  });
}

function shape(random: Random): WorldArea {
  const pick = random();
  const side = random() < 0.5 ? 'north' : 'south';
  const sign = side === 'north' ? 1 : -1;
  const shear = between(random, -4, 4);
  const middle = between(random, -20, 45) * sign;
  const lon = between(random, -180, 180);
  if (pick < 0.3) return [{ outer: circlingRing(coast(random, middle, 12, shear), side), holes: [] }];
  if (pick < 0.45) {
    const hole = circlingRing(coast(random, middle + 30 * sign, 10, shear), side);
    return [{ outer: circlingRing(coast(random, middle, 12, shear), side), holes: [hole] }];
  }
  if (pick < 0.6) {
    const hole = ordinaryRing(blob(random, lon, middle + 27 * sign, 12));
    return [{ outer: circlingRing(coast(random, middle, 12, shear), side), holes: [hole] }];
  }
  if (pick < 0.75) {
    // 極に角を持つ普通の輪。
    const width = between(random, 40, 300);
    const list = Array.from({ length: 4 }, (_, i) => at(lon + (width * i) / 3, between(random, 20, 60) * sign));
    return [{ outer: ordinaryRing([...list, createCoordinate(0, 90 * sign)]), holes: [] }];
  }
  const area: WorldArea = [{ outer: ordinaryRing(blob(random, lon, between(random, -45, 45), 40)), holes: [] }];
  return pick < 0.85
    ? [...area, { outer: ordinaryRing(blob(random, lon + 180, between(random, -45, 45), 40)), holes: [] }]
    : area;
}

// --- 正解の数え方 --------------------------------------------------------------

/**
 * 点から北極まで上る経線が、輪を横切る回数の偶奇で内外を決める。辺は短いほうでつなぐ。極に 2 度以上触れる輪は、極の線に
 * 沿う辺も 1 本の辺と数え、地図の平面の多角形として読む。1 度だけ触れる輪は、極の点の経度を使わずに読む。
 */
function insideRing(point: WorldCoordinate, given: WorldRing): boolean {
  const before = (i: number): WorldCoordinate => given.points[(i + given.points.length - 1) % given.points.length]!;
  const cornerStarts = given.points.filter((p, i) => Math.abs(p.lat) === 90 && before(i).lat !== p.lat);
  const planar = cornerStarts.length > 1;
  const ring = planar ? given : { ...given, points: given.points.filter((p) => Math.abs(p.lat) !== 90 || cornerStarts.includes(p)) };
  let crossings = 0;
  ring.points.forEach((a, i) => {
    const b = ring.points[(i + 1) % ring.points.length]!;
    // 極の角へ入る辺は経線なので、上る経線とは横切らない。
    if (!planar && (Math.abs(a.lat) === 90 || Math.abs(b.lat) === 90)) return;
    const from = fold(a.lon - point.lon);
    const step = fold(b.lon - a.lon);
    for (const turn of [-360, 0, 360]) {
      const start = from + turn;
      const end = start + step;
      if (start > 0 === end > 0) continue;
      if (a.lat + ((b.lat - a.lat) * -start) / step > point.lat) crossings += 1;
    }
  });
  const odd = crossings % 2 === 1;
  if (ring.kind === 'circling') return ring.poleSide === 'north' ? !odd : odd;
  const corner = ring.points.findIndex((p) => Math.abs(p.lat) === 90);
  if (planar || corner < 0 || ring.points[corner]!.lat < 0) return odd;
  // 北極に角があるとき、経線の上の端が内側かどうかは、角の次の頂点から前の頂点まで進む経度の間にあるかで決まる。
  const n = ring.points.length;
  let advance = 0;
  for (let k = 1; k < n - 1; k += 1) {
    advance += fold(ring.points[(corner + k + 1) % n]!.lon - ring.points[(corner + k) % n]!.lon);
  }
  const start = ring.points[(corner + 1) % n]!.lon + Math.min(0, advance);
  const inWidth = (((point.lon - start) % 360) + 360) % 360 < Math.abs(advance);
  return inWidth !== odd;
}
const inside = (point: WorldCoordinate, area: WorldArea): boolean =>
  area.some(({ outer, holes }) => insideRing(point, outer) && !holes.some((hole) => insideRing(point, hole)));

const rings = (area: WorldArea): WorldRing[] => area.flatMap(({ outer, holes }) => [outer, ...holes]);
const vertices = (area: WorldArea): WorldCoordinate[] => rings(area).flatMap((ring) => [...ring.points]);
const samples = (random: Random, count: number): WorldCoordinate[] =>
  Array.from({ length: count }, () => createCoordinate(between(random, -180, 180), between(random, -89.5, 89.5)));

/** 交点と頂点の丸めで動きうる面積の上限（度の 2 乗）。1 点は 1 目盛り動き、辺の長さは合わせて数周に収まる。 */
const ROUNDING_DEG2 = 5000 / 1e7;
const { Inside } = POINT_LOCATION;

describe('種を固定した乱数の形', () => {
  it('和・差・積: 点の内外が論理の答えと一致し、面積の和が合い、増える頂点は交点だけ（6 点以上の海岸線）', () => {
    const planet = createGeoParams(40000, 0.003);
    const seen = { union: 0, difference: 0, intersection: 0, circling: 0, ordinary: 0, noOuter: 0 };
    for (let seed = 1; seed <= 400; seed += 1) {
      const random = seeded(seed);
      const a = shape(random);
      const b = shape(random);
      const probes = samples(random, 60);
      for (const p of probes) {
        for (const area of [a, b]) expect(locateInWorldArea(p, area) === Inside, `seed ${String(seed)}`).toBe(inside(p, area));
      }
      const originals = new Map(vertices([...a, ...b]).map((p) => [vertexCoordKey(p), p]));
      const area: Record<string, number> = {};
      const km2: Record<string, number> = {};
      for (const op of ['union', 'difference', 'intersection'] as const) {
        const result = combineWorldAreas(op, a, b);
        if (!result.ok) {
          expect(result.reason, `seed ${String(seed)} ${op}`).toBe(WORLD_AREA_FAILURE.NoOuterRing);
          seen.noOuter += 1;
          continue;
        }
        seen[op] += 1;
        area[op] = worldAreaDeg2(result.area);
        km2[op] = worldAreaKm2(result.area, planet);
        for (const ring of rings(result.area)) seen[ring.kind] += 1;
        for (const p of probes) {
          const expected = op === 'union' ? inside(p, a) || inside(p, b)
            : op === 'difference' ? inside(p, a) && !inside(p, b) : inside(p, a) && inside(p, b);
          expect(inside(p, result.area), `seed ${String(seed)} ${op}`).toBe(expected);
          expect(locateInWorldArea(p, result.area) === Inside, `seed ${String(seed)} ${op}`).toBe(expected);
        }
        for (const p of vertices(result.area)) {
          const original = originals.get(vertexCoordKey(p));
          if (Math.abs(p.lat) === 90) continue;
          // 元の頂点は座標の実体のまま。新しい頂点は、両方の海岸線の交点だけ。
          if (original !== undefined) expect(p).toBe(original);
          else for (const own of [a, b]) expect(nearCoast(p, own), `seed ${String(seed)} ${op} (${String(p.lon)}, ${String(p.lat)})`).toBe(true);
        }
      }
      const [whole, other] = [worldAreaDeg2(a), worldAreaDeg2(b)];
      if (area.difference !== undefined && area.intersection !== undefined) {
        expect(Math.abs(area.difference + area.intersection - whole), `seed ${String(seed)}`).toBeLessThan(ROUNDING_DEG2);
        expect(Math.abs(km2.difference! + km2.intersection! - worldAreaKm2(a, planet)), `seed ${String(seed)}`).toBeLessThan(ROUNDING_DEG2 * 12400);
      }
      if (area.union !== undefined && area.intersection !== undefined) {
        expect(Math.abs(area.union + area.intersection - whole - other), `seed ${String(seed)}`).toBeLessThan(ROUNDING_DEG2);
      }
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify(seen));
    expect(seen.circling).toBeGreaterThan(300);
    expect(seen.ordinary).toBeGreaterThan(300);
  }, 60_000);

  it('両方の極に触れる、幅 20〜340 度の土地: 和・差・積の内外が論理の答えと一致し、面積の和が合う', () => {
    const seen = { union: 0, difference: 0, intersection: 0, wide: 0 };
    for (let seed = 9001; seed <= 9300; seed += 1) {
      const random = seeded(seed);
      const width = between(random, 20, 340);
      const west = between(random, -180, 180);
      const side = (lon: number): WorldCoordinate[] => [-50, 0, 50].map((lat) => at(lon + between(random, -9, 9), lat));
      const [left, right] = [side(west), side(west + width)];
      // 極の線の上の点は、縦の辺の真上でなくてよい。進む向きだけを伝える。
      const along = (lat: number): WorldCoordinate[] => [0.2, 0.5, 0.8].map((share) => createCoordinate(fold(west + width * share), lat));
      const lune: WorldArea = [{ outer: ordinaryRing([...along(-90), ...right, ...along(90).reverse(), ...[...left].reverse()]), holes: [] }];
      const other = shape(random);
      const areas: Record<string, number> = {};
      if (width > 180) seen.wide += 1;
      for (const op of ['union', 'difference', 'intersection'] as const) {
        const result = combineWorldAreas(op, lune, other);
        const note = `seed ${String(seed)} ${op}`;
        if (!result.ok) {
          expect(result.reason, note).toBe(WORLD_AREA_FAILURE.NoOuterRing);
          continue;
        }
        seen[op] += 1;
        areas[op] = worldAreaDeg2(result.area);
        for (const p of samples(random, 40)) {
          const coast = (list: readonly WorldCoordinate[]): number => {
            const k = list.findIndex(({ lat }) => lat > p.lat);
            if (k <= 0) return fold(list[k < 0 ? 2 : 0]!.lon - p.lon);
            const [a, b] = [list[k - 1]!, list[k]!];
            return fold(a.lon + (fold(b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) - p.lon);
          };
          // 同じ緯度の左の海岸から東へ進んで、右の海岸より先に着けば土地の中。
          const eastward = (deg: number): number => ((deg % 360) + 360) % 360;
          const inLune = eastward(-coast(left)) < eastward(coast(right) - coast(left));
          const expected = op === 'union' ? inLune || inside(p, other) : op === 'difference' ? inLune && !inside(p, other) : inLune && inside(p, other);
          expect(locateInWorldArea(p, result.area) === Inside, note).toBe(expected);
        }
      }
      if (areas.difference !== undefined && areas.intersection !== undefined) {
        expect(Math.abs(areas.difference + areas.intersection - worldAreaDeg2(lune)), `seed ${String(seed)}`).toBeLessThan(ROUNDING_DEG2);
      }
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify(seen));
    expect(Math.min(seen.union, seen.wide)).toBeGreaterThan(50);
  }, 60_000);

  it('1〜2 点の一周の輪郭: 点を足しても土地が変わらず、相手の順・点の並びの向きと始点を変えても同じ点になる', () => {
    let filled = 0;
    for (let seed = 7001; seed <= 7300; seed += 1) {
      const random = seeded(seed);
      const note = `seed ${String(seed)}`;
      const lon = between(random, -180, 180);
      const few = [at(lon, between(random, 20, 60)), at(lon + between(random, 20, 340), between(random, 20, 60))];
      const coastline = random() < 0.4 ? few.slice(0, 1) : few;
      const a: WorldArea = [{ outer: circlingRing(coastline, 'north'), holes: [] }];
      // 正解の数え方: 点の経度での海岸線の緯度より北か。2 点は、短いほうの辺と、残りを回る辺の 2 本でつながる。
      const inA = (p: WorldCoordinate): boolean => {
        const [first, second] = [coastline[0]!, coastline[coastline.length - 1]!];
        const step = fold(second.lon - first.lon);
        const [west, east] = step >= 0 ? [first, second] : [second, first];
        const width = Math.abs(step);
        const from = (((p.lon - west.lon) % 360) + 360) % 360;
        const share = from < width ? from / width : (360 - from) / (360 - width);
        return p.lat > west.lat + (east.lat - west.lat) * share;
      };
      const list = blob(random, between(random, -180, 180), 40, 25);
      const turned = [...list.slice(2), ...list.slice(0, 2)].reverse();
      const b = (points: readonly WorldCoordinate[]): WorldArea => [{ outer: ordinaryRing(points), holes: [] }];
      const inputs = new Set(vertices([...a, ...b(list)]).map(vertexCoordKey));
      const keysOf = (result: ReturnType<typeof combineWorldAreas>): string[] => {
        if (!result.ok) throw new Error(`${note} ${result.reason}`);
        for (const ring of rings(result.area)) {
          expect(isReadableRing(ring), note).toBe(true);
          expect(new Set(ring.points.map(vertexCoordKey)).size, note).toBe(ring.points.length);
        }
        return vertices(result.area).map(vertexCoordKey).sort();
      };
      for (const op of ['union', 'difference', 'intersection'] as const) {
        const result = combineWorldAreas(op, a, b(list));
        const keys = keysOf(result);
        expect(keysOf(combineWorldAreas(op, a, b(turned))), note).toEqual(keys);
        if (op !== 'difference') expect(keysOf(combineWorldAreas(op, b(turned), a)), note).toEqual(keys);
        if (!result.ok) continue;
        for (const p of samples(random, 30)) {
          const inB = inside(p, b(list));
          const expected = op === 'union' ? inA(p) || inB : op === 'difference' ? inA(p) && !inB : inA(p) && inB;
          expect(locateInWorldArea(p, result.area) === Inside, note).toBe(expected);
        }
        // 元の頂点でも交点でもない点が、足した点。1 周の海岸線に多くて 2 点。
        const added = vertices(result.area).filter((p) => !inputs.has(vertexCoordKey(p)) && !nearCoast(p, b(list)));
        expect(added.length, note).toBeLessThanOrEqual(2);
        if (added.length > 0) filled += 1;
      }
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify({ filled }));
    expect(filled).toBeGreaterThan(50);
  }, 60_000);

  it('収まり・重なり・塗りの形が、集合演算と内外の答えに一致する', () => {
    const seen = { within: 0, overlap: 0, apart: 0 };
    for (let seed = 1001; seed <= 1300; seed += 1) {
      const random = seeded(seed);
      const a = shape(random)[0]!.outer;
      const b = shape(random)[0]!.outer;
      const land = (ring: WorldRing): WorldArea => [{ outer: ring, holes: [] }];
      const outside = combineWorldAreas('difference', land(b), land(a));
      const common = combineWorldAreas('intersection', land(a), land(b));
      if (outside.ok) {
        const within = worldRingContainment(a, b) === RING_CONTAINMENT.Within;
        expect(within, `seed ${String(seed)}`).toBe(outside.area.length === 0);
        if (within) seen.within += 1;
      }
      if (common.ok) {
        const overlap = worldRingsOverlap(a, b);
        expect(overlap, `seed ${String(seed)}`).toBe(common.area.length > 0);
        expect(worldRingsOverlap(b, a)).toBe(overlap);
        seen[overlap ? 'overlap' : 'apart'] += 1;
      }
      const drawn = shape(random);
      const fill = developedArea(drawn, -180, 180);
      for (const p of samples(random, 40)) {
        expect(locatePointInMultiPolygon(p, fill) === Inside, `seed ${String(seed)}`).toBe(inside(p, drawn));
      }
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify(seen));
    expect(Math.min(seen.within, seen.overlap, seen.apart)).toBeGreaterThan(10);
  }, 60_000);

  it('分割: どの点もちょうど 1 つの片に入り、面積の和が合い、元の頂点が残り、片を足すと同じ土地と輪の種類へ戻る', () => {
    const seen = { divided: 0, notDivided: 0, crossed: 0 };
    for (let seed = 2001; seed <= 2400; seed += 1) {
      const random = seeded(seed);
      const land = shape(random);
      const line = divider(random);
      const result = divideWorldArea(land, line);
      if (!result.ok) {
        expect(result.reason, `seed ${String(seed)}`).toBe(WORLD_AREA_FAILURE.NotDivided);
        seen.notDivided += 1;
        // 穴の無い 1 片を、外から入って外へ抜ける線は、必ず分ける。
        if (land.length === 1 && land[0]!.holes.length === 0) {
          expect(passesThrough(line, land), `seed ${String(seed)}`).toBe(false);
        }
        continue;
      }
      if (passesThrough(line, land)) seen.crossed += 1;
      seen.divided += 1;
      expect(result.area.length, `seed ${String(seed)}`).toBeGreaterThan(land.length);
      const total = result.area.reduce((sum, piece) => sum + worldAreaDeg2([piece]), 0);
      expect(Math.abs(total - worldAreaDeg2(land)), `seed ${String(seed)}`).toBeLessThan(ROUNDING_DEG2);
      for (const p of samples(random, 60)) {
        const count = result.area.filter((piece) => locateInWorldArea(p, [piece]) === Inside).length;
        expect(count, `seed ${String(seed)}`).toBe(inside(p, land) ? 1 : 0);
      }
      const kept = new Set(vertices(result.area));
      for (const p of vertices(land)) if (Math.abs(p.lat) !== 90) expect(kept.has(p), `seed ${String(seed)}`).toBe(true);
      const [first, ...others] = result.area;
      let joined: WorldArea = [first!];
      for (const piece of others) {
        const next = combineWorldAreas('union', joined, [piece]);
        if (!next.ok) throw new Error(`seed ${String(seed)} ${next.reason}`);
        joined = next.area;
      }
      expect(Math.abs(worldAreaDeg2(joined) - worldAreaDeg2(land)), `seed ${String(seed)}`).toBeLessThan(ROUNDING_DEG2);
      expect(rings(joined).map((ring) => ring.kind).sort(), `seed ${String(seed)}`).toEqual(
        rings(land).map((ring) => ring.kind).sort());
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify(seen));
    expect(seen.divided).toBeGreaterThan(100);
  }, 60_000);

  it('何もしない演算は、どの頂点の実体も変えない', () => {
    for (let seed = 3001; seed <= 3200; seed += 1) {
      const land = shape(seeded(seed));
      const result = normalizedWorldArea(land);
      if (!result.ok) throw new Error(`seed ${String(seed)} ${result.reason}`);
      const solid = (area: WorldArea): WorldCoordinate[] => vertices(area).filter((p) => Math.abs(p.lat) !== 90);
      if (land.length > 1) continue; // 2 片は重なりうるので、頂点が変わる。
      expect(new Set(solid(result.area)), `seed ${String(seed)}`).toEqual(new Set(solid(land)));
      for (const p of solid(result.area)) expect(solid(land).includes(p), `seed ${String(seed)}`).toBe(true);
    }
  }, 60_000);
});

// --- 海岸を使い回して続ける演算 --------------------------------------------------

interface Partner {
  readonly kind: 'circle' | 'neighbour' | 'same' | 'blob';
  readonly area: WorldArea;
  readonly has: (point: WorldCoordinate) => boolean;
}

/** 辺の真ん中（目盛りへ丸めた点）を、ところどころに足す。 */
const withMiddles = (random: Random, points: readonly WorldCoordinate[]): WorldCoordinate[] =>
  points.flatMap((a, i) => {
    if (random() < 0.5) return [a];
    const b = points[(i + 1) % points.length]!;
    const lon = fold(a.lon + fold(b.lon - a.lon) / 2);
    return [a, createCoordinate(Math.round(lon * 1e7) / 1e7, Math.round(((a.lat + b.lat) / 2) * 1e7) / 1e7)];
  });

/** `area` の頂点に 1 点で接する緯度の円、海岸の一部を共有する隣、同じ輪、一直線の点を持つ普通の輪のどれか。 */
function partnerOf(random: Random, area: WorldArea): Partner {
  const pick = random();
  const own = rings(area);
  const ring = own[Math.floor(random() * own.length)]!;
  const start = Math.floor(random() * ring.points.length);
  const from = ring.points[start]!;
  const side = random() < 0.5 ? 'north' : 'south';
  const partner = (kind: Partner['kind'], outer: WorldRing): Partner => {
    const shared: WorldArea = [{ outer, holes: [] }];
    return { kind, area: shared, has: (p) => inside(p, shared) };
  };
  if (pick < 0.3) {
    const list = random() < 0.5 ? [from] : [from, at(from.lon + 120, 0), at(from.lon - 120, 0)].map((p) => createCoordinate(p.lon, from.lat));
    return {
      kind: 'circle',
      area: [{ outer: circlingRing(list, side), holes: [] }],
      has: ({ lat }) => (side === 'north' ? lat > from.lat : lat < from.lat),
    };
  }
  if (ring.points.length > 2 && ring.kind === 'circling') {
    if (pick < 0.45) return partner('same', circlingRing(ring.points, side));
    const chain = [0, 1, 2, 3].map((k) => ring.points[(start + k) % ring.points.length]!);
    const steps = chain.slice(1).map((p, i) => fold(p.lon - chain[i]!.lon));
    if (pick < 0.75 && ring.points.length > 3 && steps.every((step) => step > 0 === steps[0]! > 0)) {
      const top = side === 'north' ? 80 : -80;
      const width = steps.reduce((sum, step) => sum + step, 0);
      const back = [1, 2 / 3, 1 / 3, 0].map((share) => at(from.lon + width * share, top));
      return partner('neighbour', ordinaryRing([...chain, ...back]));
    }
  }
  return partner('blob', ordinaryRing(withMiddles(random, blob(random, from.lon, Math.max(-60, Math.min(60, from.lat)), 25))));
}

describe('海岸を使い回して続ける演算', () => {
  it('接する円・海岸を共有する隣・同じ輪・一直線の点を持つ輪で続けて演算し、分割しても、断らずに論理の答えと一致する', () => {
    const seen = { circle: 0, neighbour: 0, same: 0, blob: 0, divided: 0 };
    for (let seed = 9001; seed <= 9600; seed += 1) {
      const random = seeded(seed);
      const side = random() < 0.5 ? 'north' : 'south';
      const first = circlingRing(withMiddles(random, coast(random, between(random, -20, 20), 15, between(random, -3, 3))), side);
      let area: WorldArea = [{ outer: first, holes: [] }];
      const probes = samples(random, 40);
      let expected = probes.map((p) => inside(p, area));
      for (let step = 0; step < 5; step += 1) {
        const other = partnerOf(random, area);
        const op = (['union', 'difference', 'difference', 'intersection'] as const)[Math.floor(random() * 4)]!;
        const note = `seed ${String(seed)} 段${String(step)} ${op} ${other.kind}`;
        const result = combineWorldAreas(op, area, other.area);
        if (!result.ok) {
          expect(result.reason, note).toBe(WORLD_AREA_FAILURE.NoOuterRing);
          break;
        }
        expected = probes.map((p, i) => {
          const second = other.has(p);
          return op === 'union' ? expected[i]! || second : op === 'difference' ? expected[i]! && !second : expected[i]! && second;
        });
        expect(probes.map((p) => locateInWorldArea(p, result.area) === Inside), note).toEqual(expected);
        seen[other.kind] += 1;
        if (result.area.length === 0) break;
        area = result.area;
        const touching = vertices(area)[Math.floor(random() * vertices(area).length)]!;
        const pieces = divideWorldArea(area, circlingRing([touching], 'north'));
        if (!pieces.ok) {
          expect(pieces.reason, note).toBe(WORLD_AREA_FAILURE.NotDivided);
          continue;
        }
        seen.divided += 1;
        expect(probes.map((p) => pieces.area.filter((piece) => locateInWorldArea(p, [piece]) === Inside).length), note)
          .toEqual(expected.map(Number));
      }
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify(seen));
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(40);
  }, 60_000);
});

// --- 升目にそろえた形（辺や角を共有する形が多く出る） ----------------------------

const COLUMNS = 12;
const ROWS = 6;
const CELL = 30;
/** 升目の土地。`cells[行][列]`。行は南から、列は経度 -180 度から。 */
type Cells = readonly (readonly boolean[])[];
const lonAt = (column: number): number => fold(-180 + column * CELL);
const latAt = (row: number): number => -90 + row * CELL;

/** 升目の長方形か、緯度の円で区切った極の側。辺の途中にも頂点を置く（隣と頂点の並びが食い違う形も作る）。 */
function gridShape(random: Random): { readonly area: WorldArea; readonly cells: Cells } {
  const mark = (test: (row: number, column: number) => boolean): Cells =>
    Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLUMNS }, (_unused, c) => test(r, c)));
  const row = 1 + Math.floor(random() * (ROWS - 1));
  if (random() < 0.35) {
    const north = random() < 0.5;
    const columns = Array.from({ length: COLUMNS }, (_, c) => c).filter(() => random() < 0.4);
    const list = columns.length > 2 && columns.every((c, i) => (columns[(i + 1) % columns.length]! - c + COLUMNS) % COLUMNS < COLUMNS / 2)
      ? columns
      : [Math.floor(random() * COLUMNS)];
    return {
      area: [{ outer: circlingRing(list.map((c) => createCoordinate(lonAt(c), latAt(row))), north ? 'north' : 'south'), holes: [] }],
      cells: mark((r) => (north ? r >= row : r < row)),
    };
  }
  const west = Math.floor(random() * COLUMNS);
  const width = 1 + Math.floor(random() * 8);
  const south = 1 + Math.floor(random() * (ROWS - 2));
  const height = 1 + Math.floor(random() * (ROWS - 1 - south));
  const edge = (from: number, to: number, lat: number): WorldCoordinate[] => {
    const step = Math.sign(to - from);
    const out: WorldCoordinate[] = [];
    for (let c = from; c !== to; c += step) {
      if (c === from || width > 5 || random() < 0.3) out.push(createCoordinate(lonAt(c), lat));
    }
    return out;
  };
  return {
    area: [{
      outer: ordinaryRing([
        ...edge(west, west + width, latAt(south)), createCoordinate(lonAt(west + width), latAt(south)),
        ...edge(west + width, west, latAt(south + height)), createCoordinate(lonAt(west), latAt(south + height)),
      ].filter((p, i, list) => i === 0 || vertexCoordKey(p) !== vertexCoordKey(list[i - 1]!))),
      holes: [],
    }],
    cells: mark((r, c) => r >= south && r < south + height && (c - west + COLUMNS) % COLUMNS < width),
  };
}

/** 辺を共有する升目のつながり。`wall` が真の経線・緯線の辺は通れない。つながりごとの升目の番号を返す。 */
function connected(cells: Cells, wall: (row: number, column: number, way: 'east' | 'north') => boolean): number[][] {
  const seen = new Set<number>();
  const groups: number[][] = [];
  const id = (r: number, c: number): number => r * COLUMNS + ((c + COLUMNS) % COLUMNS);
  for (let r0 = 0; r0 < ROWS; r0 += 1) {
    for (let c0 = 0; c0 < COLUMNS; c0 += 1) {
      if (!cells[r0]![c0]! || seen.has(id(r0, c0))) continue;
      const group = [id(r0, c0)];
      seen.add(group[0]!);
      for (const n of group) {
        const r = Math.floor(n / COLUMNS);
        const c = n % COLUMNS;
        const west = (c + COLUMNS - 1) % COLUMNS;
        const next: (readonly [number, number, boolean])[] = [
          [r, (c + 1) % COLUMNS, wall(r, c, 'east')], [r, west, wall(r, west, 'east')],
          [r + 1, c, wall(r, c, 'north')], [r - 1, c, r > 0 && wall(r - 1, c, 'north')],
        ];
        for (const [nr, nc, blocked] of next) {
          if (blocked || nr < 0 || nr >= ROWS || !cells[nr]![nc]! || seen.has(id(nr, nc))) continue;
          seen.add(id(nr, nc));
          group.push(id(nr, nc));
        }
      }
      groups.push(group);
    }
  }
  return groups;
}

/** 北極と南極の両方を中に含むつながりがあるか。その土地には、外から囲む輪郭が無い。 */
const holdsBothPoles = (groups: readonly number[][]): boolean =>
  groups.some((group) => {
    const own = new Set(group);
    return Array.from({ length: COLUMNS }, (_, c) => c).every((c) => own.has(c) && own.has((ROWS - 1) * COLUMNS + c));
  });

function expectCells(area: WorldArea, cells: Cells, note: string): void {
  cells.forEach((row, r) =>
    row.forEach((filled, c) => {
      const middle = createCoordinate(lonAt(c) + CELL / 2, latAt(r) + CELL / 2);
      expect(locateInWorldArea(middle, area) === Inside, `${note} 行${String(r)} 列${String(c)}`).toBe(filled);
    }));
  expect(worldAreaDeg2(area), note).toBeCloseTo(cells.flat().filter(Boolean).length * CELL * CELL, 5);
}

describe('升目にそろえた乱数の形', () => {
  it('和・差・積を続けても、土地とつながりの数が升目の答えに一致する', () => {
    const seen = { steps: 0, circling: 0, bothPoles: 0 };
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = seeded(seed);
      let { area, cells } = gridShape(random);
      for (let step = 0; step < 6; step += 1) {
        const other = gridShape(random);
        const op = (['union', 'union', 'difference', 'difference', 'intersection'] as const)[Math.floor(random() * 5)]!;
        const next = cells.map((row, r) => row.map((filled, c) => {
          const second = other.cells[r]![c]!;
          return op === 'union' ? filled || second : op === 'difference' ? filled && !second : filled && second;
        }));
        const note = `seed ${String(seed)} 段${String(step)} ${op}`;
        const groups = connected(next, () => false);
        const result = combineWorldAreas(op, area, other.area);
        if (!result.ok) {
          expect([result.reason, holdsBothPoles(groups)], note).toEqual([WORLD_AREA_FAILURE.NoOuterRing, true]);
          seen.bothPoles += 1;
          break;
        }
        expect(holdsBothPoles(groups), note).toBe(false);
        expect(result.area, note).toHaveLength(groups.length);
        expectCells(result.area, next, note);
        for (const ring of rings(result.area)) if (ring.kind === 'circling') seen.circling += 1;
        ({ area, cells } = { area: result.area, cells: next });
        seen.steps += 1;
      }
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify(seen));
    expect(seen.circling).toBeGreaterThan(200);
  }, 60_000);

  it('升目の線での分割は、線を通らずに行けるつながりごとの片になる', () => {
    const seen = { divided: 0, notDivided: 0 };
    for (let seed = 5001; seed <= 5400; seed += 1) {
      const random = seeded(seed);
      const first = gridShape(random);
      const second = gridShape(random);
      const both = combineWorldAreas('union', first.area, second.area);
      if (!both.ok) {
        expect(both.reason, `seed ${String(seed)}`).toBe(WORLD_AREA_FAILURE.NoOuterRing);
        continue;
      }
      const cells = first.cells.map((row, r) => row.map((filled, c) => filled || second.cells[r]![c]!));
      // 升目の辺を伝う線。極に着いたら、別の経線を下りる。
      const walls = new Set<string>();
      let column = Math.floor(random() * COLUMNS);
      let row = Math.floor(random() * 3);
      const points = [createCoordinate(row === 0 ? 0 : lonAt(column), latAt(row))];
      for (let k = 0; k < 14; k += 1) {
        const pole = row === 0 || row === ROWS;
        if (pole && k > 0 && random() < 0.3) break;
        if (pole) column = Math.floor(random() * COLUMNS);
        const way = pole ? (row === 0 ? 'up' : 'down') : (['up', 'up', 'down', 'east', 'west'] as const)[Math.floor(random() * 5)]!;
        if (way === 'up') { walls.add(`${String(row)},${String((column + COLUMNS - 1) % COLUMNS)},east`); row += 1; }
        if (way === 'down') { row -= 1; walls.add(`${String(row)},${String((column + COLUMNS - 1) % COLUMNS)},east`); }
        if (way === 'east') { walls.add(`${String(row - 1)},${String(column)},north`); column = (column + 1) % COLUMNS; }
        if (way === 'west') { column = (column + COLUMNS - 1) % COLUMNS; walls.add(`${String(row - 1)},${String(column)},north`); }
        points.push(createCoordinate(row === 0 || row === ROWS ? 0 : lonAt(column), latAt(row)));
      }
      const groups = connected(cells, (r, c, way) => walls.has(`${String(r)},${String(c)},${way}`));
      const before = connected(cells, () => false);
      const note = `seed ${String(seed)}`;
      const result = divideWorldArea(both.area, { points, closed: false });
      if (!result.ok) {
        expect([result.reason, groups.length], note).toEqual([WORLD_AREA_FAILURE.NotDivided, before.length]);
        seen.notDivided += 1;
        continue;
      }
      seen.divided += 1;
      expect(result.area, note).toHaveLength(groups.length);
      expectCells(result.area, cells, note);
      for (const group of groups) {
        const own = result.area.filter((piece) => group.some((n) => locateInWorldArea(
          createCoordinate(lonAt(n % COLUMNS) + CELL / 2, latAt(Math.floor(n / COLUMNS)) + CELL / 2), [piece]) === Inside));
        expect(own, note).toHaveLength(1);
      }
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify(seen));
    expect(seen.divided).toBeGreaterThan(60);
  }, 60_000);
});

/** 点が、面のどれかの辺から 2 目盛りの中にあるか。 */
function nearCoast(point: WorldCoordinate, area: WorldArea): boolean {
  return rings(area).some((ring) =>
    ring.points.some((a, i) => {
      const b = ring.points[(i + 1) % ring.points.length]!;
      const step = Math.abs(a.lat) === 90 || Math.abs(b.lat) === 90 ? 0 : fold(b.lon - a.lon);
      const base = Math.abs(a.lat) === 90 ? b.lon : a.lon;
      const px = fold(point.lon - base - step / 2) + step / 2;
      const py = point.lat - a.lat;
      const dy = b.lat - a.lat;
      const t = Math.min(1, Math.max(0, (px * step + py * dy) / (step * step + dy * dy)));
      return Math.hypot(px - t * step, py - t * dy) <= 2e-7;
    }),
  );
}

/** 線の上を細かく見て、両端が外（閉じた線・一周する線では全体の一部が外）で、途中が中にあるか。 */
function passesThrough(line: DividingLine, land: WorldArea): boolean {
  const closed = !('closed' in line) || line.closed;
  const states: boolean[] = [];
  line.points.forEach((a, i) => {
    const b = line.points[(i + 1) % line.points.length]!;
    if (!closed && i === line.points.length - 1) return;
    const lon = Math.abs(a.lat) === 90 ? b.lon : a.lon;
    const step = Math.abs(a.lat) === 90 || Math.abs(b.lat) === 90 ? 0 : fold(b.lon - a.lon);
    for (let k = 1; k < 100; k += 1) {
      states.push(inside(createCoordinate(lon + (step * k) / 100, a.lat + ((b.lat - a.lat) * k) / 100), land));
    }
  });
  return states.includes(true) && (closed || (!states[0] && !states[states.length - 1]));
}

function divider(random: Random): DividingLine {
  const pick = random();
  const lon = between(random, -180, 180);
  if (pick < 0.25) return circlingRing(coast(random, between(random, -40, 60), 12, between(random, -4, 4)), 'north');
  if (pick < 0.45) return { points: blob(random, lon, between(random, -40, 40), 40), closed: true };
  if (pick < 0.7) {
    const pole = random() < 0.5 ? 90 : -90;
    return {
      points: [at(lon, -pole * 0.9), createCoordinate(0, pole), at(lon + between(random, 30, 330), -pole * 0.9)],
      closed: false,
    };
  }
  const list = [at(lon, -85)];
  for (let i = 1; i < 4; i += 1) list.push(at(lon + between(random, -60, 60), -85 + 45 * i + between(random, -10, 10)));
  return { points: [...list, at(lon + 120, -80)], closed: false };
}
