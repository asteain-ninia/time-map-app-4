// B227: 整合性検査の集合演算に入る前に、境界だけから重なりが無いと分かる組を除外する。true は
// 証明できた場合だけ返す。座標・頂点列・片には手を加えない。判定できない組は旧 U06 へ戻す。
import type { WorldCoordinate } from '../coordinate';
import { orientationSign, pointInCells, POINT_LOCATION } from '../geometry/predicates';
import { quantizeScalar, QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { cellBoxesTouch, cellRingStrictlyContains, ringContainment, RING_CONTAINMENT, type CellRing } from '../geometry/ring-relation';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from '../geometry/types';

interface Point {
  readonly raw: WorldCoordinate;
  readonly cell: WorldCoordinate;
}
interface Edge {
  readonly a: Point;
  readonly b: Point;
  readonly i: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}
interface Ring {
  readonly points: readonly Point[];
  readonly cells: GeoRing;
  readonly relationRing: CellRing;
  readonly landLeft: boolean;
  readonly edges: readonly Edge[];
  readonly width: number;
}
interface Incident {
  readonly ring: Ring;
  readonly i: number;
}
interface Polygon {
  readonly rings: readonly Ring[];
  readonly cells: GeoPolygon;
  readonly box: Box;
  /** 同じ片の複数の輪に属する座標だけ。単独の輪には表を作らない。 */
  readonly contacts: ReadonlyMap<string, readonly Incident[]>;
}
interface Box {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}
const GAP = 8; // U06 格子の数目盛り。除外できる範囲を狭めるだけで、U06 の許容値は変えない。
const MAX_VERTICES = 250_000;
const MAX_RINGS = 64;
const MAX_SCAN = 500_000;

function equal(a: Point, b: Point): boolean {
  return a.cell.lon === b.cell.lon && a.cell.lat === b.cell.lat;
}
function robustSide(a: Point, b: Point, c: Point, space: 'raw' | 'cell'): number {
  return orientationSign(a[space], b[space], c[space]);
}
function sameSide(a: Point, b: Point, c: Point): number | undefined {
  const sign = robustSide(a, b, c, 'cell');
  return sign === robustSide(a, b, c, 'raw') ? sign : undefined;
}
function boxOf(points: readonly Point[]): Box {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const { cell: p } of points) {
    minX = Math.min(minX, p.lon); maxX = Math.max(maxX, p.lon);
    minY = Math.min(minY, p.lat); maxY = Math.max(maxY, p.lat);
  }
  return { minX, maxX, minY, maxY };
}
function boxesFar(a: Box, b: Box): boolean {
  return a.maxX + GAP < b.minX || b.maxX + GAP < a.minX ||
    a.maxY + GAP < b.minY || b.maxY + GAP < a.minY;
}
function pointOf(raw: WorldCoordinate): Point | undefined {
  if (!Number.isFinite(raw.lon) || !Number.isFinite(raw.lat) ||
    Math.abs(raw.lon) > 720 || Math.abs(raw.lat) > 90 ||
    quantizeScalar(raw.lon) !== raw.lon || quantizeScalar(raw.lat) !== raw.lat) return undefined;
  return { raw, cell: { lon: toCell(raw.lon), lat: toCell(raw.lat) } };
}
function squaredLength(a: WorldCoordinate, b: WorldCoordinate): number {
  return (a.lon - b.lon) ** 2 + (a.lat - b.lat) ** 2;
}
function dot(o: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): number {
  return (a.lon - o.lon) * (b.lon - o.lon) + (a.lat - o.lat) * (b.lat - o.lat);
}
/** 2つの点が同じ側で、格子数目盛りより離れた支持線を探す。丸めが微妙なものは証明しない。 */
function farFromLine(a: Point, b: Point, c: Point, space: 'raw' | 'cell'): boolean {
  const p = a[space], q = b[space], r = c[space];
  const dx = q.lon - p.lon, dy = q.lat - p.lat;
  const det = dx * (r.lat - p.lat) - dy * (r.lon - p.lon);
  const gap = space === 'cell' ? GAP + 1 : (GAP + 1) / QUANTIZE_SCALE;
  // 余裕の1目盛りはこの有界の入力での積・差の丸めより十分大きい。
  return Math.abs(det) > gap * Math.hypot(dx, dy);
}
function strictlySeparated(a: Edge, b: Edge): boolean {
  if (boxesFar(a, b)) return true;
  const byLine = (e: Edge, f: Edge): boolean => {
    const side = sameSide(e.a, e.b, f.a);
    if (side === undefined || side === 0 || sameSide(e.a, e.b, f.b) !== side) return false;
    return farFromLine(e.a, e.b, f.a, 'cell') && farFromLine(e.a, e.b, f.b, 'cell') &&
      farFromLine(e.a, e.b, f.a, 'raw') && farFromLine(e.a, e.b, f.b, 'raw');
  };
  return byLine(a, b) || byLine(b, a);
}

/** 経度順の辺だけを走査する。全走査が病的な場合は従来の計算へ戻す。 */
function scan(
  a: Ring, b: Ring, visit: (e: Edge, f: Edge) => boolean, budget: { left: number; }, self = false,
): boolean {
  let lo = 0;
  for (const e of a.edges) {
    while (lo < b.edges.length && b.edges[lo]!.minX < e.minX - b.width - GAP) {
      lo += 1;
    }
    for (let j = lo; j < b.edges.length && b.edges[j]!.minX <= e.maxX + GAP; j += 1) {
      if (--budget.left < 0) return false;
      const f = b.edges[j]!;
      if (self && f.i <= e.i) continue;
      if (boxesFar(e, f)) continue;
      if (!visit(e, f)) return false;
    }
  }
  return true;
}
function makeRing(ring: GeoRing, hole: boolean, budget: { left: number; }): Ring | undefined {
  if (ring.length < 3 || ring.length > MAX_VERTICES) return undefined;
  const points: Point[] = [];
  let extreme = 0;
  for (const raw of ring) {
    const p = pointOf(raw);
    if (p === undefined) return undefined;
    const q = points[extreme]?.cell;
    if (q === undefined || p.cell.lon < q.lon || (p.cell.lon === q.lon && p.cell.lat < q.lat)) extreme = points.length;
    points.push(p);
  }
  const n = points.length;
  // 単純輪の辞書順最小点は凸。ここから向きを読む。穴では土地の側が逆になる。
  const side = sameSide(points[(extreme + n - 1) % n]!, points[extreme]!, points[(extreme + 1) % n]!);
  if (side === undefined || side === 0) return undefined;
  const edges: Edge[] = [];
  let width = 0;
  for (let i = 0; i < n; ++i) {
    const a = points[i]!, b = points[(i + 1) % n]!, c = points[(i + 2) % n]!;
    if (equal(a, b)) return undefined;
    // 折り返しは許さない。ほぼ一直線の隣接辺は、反対向きに延びる限り正常。
    if (dot(b.raw, a.raw, c.raw) > 0 && robustSide(a, b, c, 'raw') === 0) return undefined;
    if (dot(b.cell, a.cell, c.cell) > 0 && robustSide(a, b, c, 'cell') === 0) return undefined;
    const bounds = {
      minX: Math.min(a.cell.lon, b.cell.lon), maxX: Math.max(a.cell.lon, b.cell.lon),
      minY: Math.min(a.cell.lat, b.cell.lat), maxY: Math.max(a.cell.lat, b.cell.lat)
    };
    edges.push({ ...bounds, a, b, i });
    width = Math.max(width, bounds.maxX - bounds.minX);
  }
  edges.sort((a, b) => a.minX - b.minX);
  const cells = points.map(p => p.cell);
  const box = boxOf(points);
  const relationRing: CellRing = { cells, box: { west: box.minX, east: box.maxX, south: box.minY, north: box.maxY } };
  const result: Ring = { points, cells, relationRing, landLeft: (side < 0) !== hole, edges, width };
  if (!scan(result, result, (a, b) =>
    Math.abs(a.i - b.i) === 1 || Math.abs(a.i - b.i) === n - 1 || strictlySeparated(a, b), budget, true)) return undefined;
  return result;
}
function pointKey(p: Point): string {
  return p.cell.lon + "," + p.cell.lat;
}

/**
 * 同じ片の輪どうしは、共通端点が 1 つだけなら許容する。外周の外側および穴の内側（非土地側）が
 * 重ならないことを確認する。辺の重なり・T 字・交差・複数接点・近接がある場合は退避する。
 */
function internalContact(a: Ring, b: Ring, budget: { left: number }): readonly [number, number] | null | undefined {
  let contact: readonly [number, number] | null = null;
  const ok = scan(a, b, (e, f) => {
    const ee = equal(e.a, f.a), ef = equal(e.a, f.b), fe = equal(e.b, f.a), ff = equal(e.b, f.b);
    if ((ee && ff) || (ef && fe)) return false;
    const check = (i: number, j: number, p: Point, q: Point, u: Point): boolean => {
      if (!safeRays(p, q, u)) return false;
      if (contact !== null) return contact[0] === i && contact[1] === j;
      if (!sectorDisjoint(a, i, b, j, 'cell', true) || !sectorDisjoint(a, i, b, j, 'raw', true)) return false;
      contact = [i, j];
      return true;
    };
    const ei = (e.i + 1) % a.points.length, fi = (f.i + 1) % b.points.length;
    if (ee) return check(e.i, f.i, e.a, e.b, f.b);
    if (ef) return check(e.i, fi, e.a, e.b, f.a);
    if (fe) return check(ei, f.i, e.b, e.a, f.b);
    if (ff) return check(ei, fi, e.b, e.a, f.a);
    return strictlySeparated(e, f);
  }, budget);
  return ok ? contact : undefined;
}

function ringsAreOutside(a: Ring, b: Ring): boolean {
  const x = a.relationRing, y = b.relationRing;
  if (x.box === undefined || y.box === undefined) return false;
  return !cellBoxesTouch(x.box, y.box) || (
    ringContainment(x, y) === RING_CONTAINMENT.Outside &&
    ringContainment(y, x) === RING_CONTAINMENT.Outside);
}
function makePolygon(poly: GeoPolygon, budget: { left: number }): Polygon | undefined {
  if (poly.length === 0 || poly.length > MAX_RINGS) return undefined;
  const rings: Ring[] = [];
  const contacts = new Map<string, Incident[]>();
  for (let i = 0; i < poly.length; ++i) {
    const ring = makeRing(poly[i]!, i !== 0, budget);
    if (ring === undefined) return undefined;
    for (let j = 0; j < rings.length; ++j) {
      const prev = rings[j]!;
      const touch = internalContact(prev, ring, budget);
      if (touch === undefined) return undefined;
      // 接点で途切れる区間も共通の輪の関係判定（§5.44）で確かめる。
      if (j === 0) {
        if (!cellRingStrictlyContains(prev.relationRing, ring.relationRing)) return undefined;
      } else if (!ringsAreOutside(prev, ring)) return undefined;
      if (touch !== null) {
        const key = pointKey(ring.points[touch[1]]!);
        const entries = contacts.get(key) ?? [];
        if (!entries.some(v => v.ring === prev)) entries.push({ ring: prev, i: touch[0] });
        if (!entries.some(v => v.ring === ring)) entries.push({ ring, i: touch[1] });
        contacts.set(key, entries);
      }
    }
    rings.push(ring);
  }
  return { rings, cells: rings.map(r => r.cells), box: boxOf(rings[0]!.points), contacts };
}

// 共有頂点の周りで、各輪の土地を向く扇形が重ならないか調べる。
// 辺の向きの角度順は三角関数で近似せず、厳密な幾何述語で並べる。
function half(o: WorldCoordinate, p: WorldCoordinate): number {
  return p.lat > o.lat || (p.lat === o.lat && p.lon > o.lon) ? 0 : 1;
}
function sectorDisjoint(a: Ring, ai: number, b: Ring, bi: number, space: 'raw' | 'cell', complement = false): boolean {
  const o = a.points[ai]![space];
  const next = (r: Ring, i: number): Point => r.points[(i + 1) % r.points.length]!;
  const prev = (r: Ring, i: number): Point => r.points[(i + r.points.length - 1) % r.points.length]!;
  const rays = [next(a, ai), prev(a, ai), next(b, bi), prev(b, bi)];
  const compare = (i: number, j: number): number => {
    const p = rays[i]![space], q = rays[j]![space];
    const h = half(o, p) - half(o, q);
    return h !== 0 ? h : orientationSign(o, p, q);
  };
  const order = [0, 1, 2, 3].sort(compare), group: number[] = [];
  let n = 0;
  for (let k = 0; k < 4; k++) {
    if (k > 0 && compare(order[k - 1]!, order[k]!) !== 0) n++;
    group[order[k]!] = n;
  }
  n++;
  const covered = (r: Ring, i: number, k: number): boolean => {
    const left = r.landLeft !== complement;
    const start = group[i + (left ? 0 : 1)]!, end = group[i + (left ? 1 : 0)]!;
    if (start === end) return true;
    return (k - start + n) % n < (end - start + n) % n;
  };
  for (let k = 0; k < n; k++) if (covered(a, 0, k) && covered(b, 2, k)) return false;
  return true;
}
/** 同一端点以外が近づきすぎる2本は、計算ライブラリに任せる。 */
function safeRays(o: Point, a: Point, b: Point): boolean {
  for (const s of ['raw', 'cell'] as const) {
    const gap = s === 'cell' ? GAP : GAP / QUANTIZE_SCALE;
    if (squaredLength(o[s], a[s]) <= gap * gap || squaredLength(o[s], b[s]) <= gap * gap) return false;
    if (dot(o[s], a[s], b[s]) <= 0) continue; // 反対方向に離れていく辺
    if (!farFromLine(o, a, b, s) || !farFromLine(o, b, a, s)) return false;
  }
  return true;
}

/** 両方の隣の辺が同一なら、扇形は同じか互いの補集合。海岸線の途中で多い形。 */
function contactDisjoint(a: Ring, ai: number, b: Ring, bi: number): boolean {
  const ap = a.points[(ai + a.points.length - 1) % a.points.length]!;
  const an = a.points[(ai + 1) % a.points.length]!;
  const bp = b.points[(bi + b.points.length - 1) % b.points.length]!;
  const bn = b.points[(bi + 1) % b.points.length]!;
  if (equal(ap, bp) && equal(an, bn)) return a.landLeft !== b.landLeft;
  if (equal(ap, bn) && equal(an, bp)) return a.landLeft === b.landLeft;
  return sectorDisjoint(a, ai, b, bi, 'cell') && sectorDisjoint(a, ai, b, bi, 'raw');
}

/** 複数の輪の集まる点で、各片の土地は全ての輪の土地側扇形の共通部分。
 * 外周の内側から穴の内側を引くため、輪ごとに単独で他方の輪と比べるのでは不十分。
 * 全方向を厳密な角度順に並べ、隣接方向の間の開いた扇形を一つずつ比べる。 */
function incidentSectorsDisjoint(a: readonly Incident[], b: readonly Incident[], space: 'raw' | 'cell'): boolean {
  const incident = [...a, ...b];
  const o = a[0]!.ring.points[a[0]!.i]![space];
  const rays = incident.flatMap(({ ring, i }) => [
    ring.points[(i + 1) % ring.points.length]![space],
    ring.points[(i + ring.points.length - 1) % ring.points.length]![space],
  ]);
  const compare = (i: number, j: number): number =>
    half(o, rays[i]!) - half(o, rays[j]!) || orientationSign(o, rays[i]!, rays[j]!);
  const order = rays.map((_, i) => i).sort(compare), group: number[] = [];
  let n = 0;
  for (let k = 0; k < order.length; ++k) {
    if (k > 0 && compare(order[k - 1]!, order[k]!) !== 0) n++;
    group[order[k]!] = n;
  }
  n++;
  const covered = (v: Incident, i: number, k: number): boolean => {
    const start = group[2 * i + (v.ring.landLeft ? 0 : 1)]!;
    const end = group[2 * i + (v.ring.landLeft ? 1 : 0)]!;
    return start === end || (k - start + n) % n < (end - start + n) % n;
  };
  for (let k = 0; k < n; ++k) {
    if (a.every((v, i) => covered(v, i, k)) && b.every((v, i) => covered(v, a.length + i, k))) return false;
  }
  return true;
}

function disjointPolygons(a: Polygon, b: Polygon, budget: { left: number; }): boolean {
  if (boxesFar(a.box, b.box)) return true;
  const sharedA = new Set<Point>(), sharedB = new Set<Point>();
  const sharedEdgesA = new Set<Edge>(), sharedEdgesB = new Set<Edge>();
  // 一点に集まる輪を先に全て用意している。片の土地側の共通部分を照合する。
  const hasInternalContact = a.contacts.size > 0 || b.contacts.size > 0;
  const checked = hasInternalContact ? new Set<string>() : undefined;
  for (const r of a.rings) for (const s of b.rings) {
    const contact = (p: Point, q: Point, i: number, t: Point, u: Point, j: number, sharedEdge: boolean): boolean => {
      if (!sharedEdge && !safeRays(p, q, u)) return false;
      if (checked === undefined) {
        if (!sharedA.has(p) && !contactDisjoint(r, i, s, j)) return false;
      } else {
        const key = pointKey(p);
        if (!checked.has(key)) {
          const ar = a.contacts.get(key), br = b.contacts.get(key);
          if (ar === undefined && br === undefined) {
            if (!contactDisjoint(r, i, s, j)) return false;
          } else {
            const aa = ar ?? [{ ring: r, i }], bb = br ?? [{ ring: s, i: j }];
            if (!incidentSectorsDisjoint(aa, bb, 'cell') || !incidentSectorsDisjoint(aa, bb, 'raw')) return false;
          }
          checked.add(key);
        }
      }
      sharedA.add(p); sharedB.add(t);
      return true;
    };
    if (!scan(r, s, (e, f) => {
      const ee = equal(e.a, f.a), ef = equal(e.a, f.b), fe = equal(e.b, f.a), ff = equal(e.b, f.b);
      const ei = (e.i + 1) % r.points.length, fi = (f.i + 1) % s.points.length;
      if ((ee && ff) || (ef && fe)) {
        // 方向を合わせたとき同じ側に土地があれば重なりの候補。
        if (r.landLeft === (ee ? s.landLeft : !s.landLeft)) return false;
        sharedEdgesA.add(e); sharedEdgesB.add(f);
        return ee
          ? contact(e.a, e.b, e.i, f.a, f.b, f.i, true) && contact(e.b, e.a, ei, f.b, f.a, fi, true)
          : contact(e.a, e.b, e.i, f.b, f.a, fi, true) && contact(e.b, e.a, ei, f.a, f.b, f.i, true);
      }
      if (ee) return contact(e.a, e.b, e.i, f.a, f.b, f.i, false);
      if (ef) return contact(e.a, e.b, e.i, f.b, f.a, fi, false);
      if (fe) return contact(e.b, e.a, ei, f.a, f.b, f.i, false);
      if (ff) return contact(e.b, e.a, ei, f.b, f.a, fi, false);
      return strictlySeparated(e, f);
    }, budget)) return false;
  }
  // 境界を横切ることも、接点で内側が重なることもない。非共有点があれば輪ごとに内外を判定する。
  // 全点が共有されていても辺が共有されない（弦になる）場合があるため、その中点を判定する。全辺が
  // 完全に共有され、かつ反対側なら、その輪のすべての境界で土地が接するだけになる。
  const samples = (x: Polygon, y: Polygon, shared: ReadonlySet<Point>, sharedEdges: ReadonlySet<Edge>): boolean => {
    for (const r of x.rings) {
      const p = r.points.find(v => !shared.has(v));
      if (p !== undefined) {
        if (pointInCells(p.cell, y.cells) !== POINT_LOCATION.Outside) return false;
        continue;
      }
      const edge = r.edges.find(e => !sharedEdges.has(e));
      if (edge === undefined) continue;
      const mid = { lon: (edge.a.cell.lon + edge.b.cell.lon) / 2, lat: (edge.a.cell.lat + edge.b.cell.lat) / 2 };
      if (pointInCells(mid, y.cells) !== POINT_LOCATION.Outside) return false;
    }
    return true;
  };
  return samples(a, b, sharedA, sharedEdgesA) && samples(b, a, sharedB, sharedEdgesB);
}

export function createBoundaryDisjointProof(): (a: GeoMultiPolygon, b: GeoMultiPolygon) => boolean {
  const cache = new WeakMap<GeoMultiPolygon, readonly Polygon[] | null>();
  let cachedVertices = 0;
  const prepare = (shape: GeoMultiPolygon): readonly Polygon[] | null => {
    const known = cache.get(shape);
    if (known !== undefined) return known;
    let count = 0;
    for (const poly of shape) for (const ring of poly) count += ring.length;
    if (shape.length === 0 || shape.length > MAX_RINGS || cachedVertices + count > MAX_VERTICES) { cache.set(shape, null); return null; }
    cachedVertices += count;
    const out: Polygon[] = [];
    const budget = { left: MAX_SCAN };
    for (const p of shape) {
      const poly = makePolygon(p, budget);
      // 各片の矩形が十分離れていれば、同一形状の片の有効性も確か。
      if (poly === undefined || out.some(q => !boxesFar(poly.box, q.box))) { cache.set(shape, null); return null; }
      out.push(poly);
    }
    cache.set(shape, out); return out;
  };
  return (a, b) => {
    const x = prepare(a), y = prepare(b);
    const budget = { left: MAX_SCAN };
    return x !== null && y !== null && x.every(p => y.every(q => disjointPolygons(p, q, budget)));
  };
}
