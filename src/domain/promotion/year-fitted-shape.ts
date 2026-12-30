// 前の年（または後の年）の記録の形を、別の年の記録に書くときに、その年の頂点へ合わせる。
//
// 上位領域を 1 枚の面に戻す処理（`return-land.ts`）は、前の年の 1 枚の面の形を使う。土地が同じでも、その間に境の頂点は
// 変わっている。
//   - 隣との境に頂点が足されていれば、直轄領と隣の両方が引いている。前の形をそのまま書くと、上位領域の側にだけその頂点が
//     無くなる（T 字の継ぎ目。隣の頂点を動かすと隙間ができる。境が斜めなら、目盛りの分だけ隣と重なる）。
//   - 隣の角が動いていれば、前の形は同じ id を古い位置で持つ（頂点の位置の食い違いで編集が断られる）。
//   - 境から頂点が消されていれば、前の形だけがその頂点を持つ。
//
// 頂点は、その年に残る記録（直轄領・隣・ほかの下位領域）が引いているものに合わせる。居なくなる下位領域だけが引く頂点は、
// 下位領域と一緒に無くなるので入れない。純粋。

import type { WorldCoordinate } from '../coordinate';
import { anchorLonToRef, samePointAcrossSeam } from '../geo/seam';
import { splitsAroundAdded } from '../editing/edge-way';
import type { VertexId } from '../ids';
import { liesMidEdge } from '../knife/split-geometry';
import { createShape, withRingVertexIds, type Ring, type Shape } from '../ring';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { endsOf, vertexCoordKey } from '../vertex-weld';

import { LAT_MARGIN_DEG, midEdgeIndexOnRing } from './mid-edge-contact';

/** 末端地物の記録 1 つの形と、その頂点の表。 */
export interface RecordedShape {
  readonly shape: Shape;
  readonly store: VertexStore;
}

/** 形が引く頂点の体（表に無い id は飛ばす。同じ id は 1 度だけ）。 */
export function verticesOfShape({ shape, store }: RecordedShape): Vertex[] {
  const ids = new Set<VertexId>(shape.rings.flatMap((ring) => ring.vertexIds));
  return [...ids].flatMap((id) => getVertex(store, id) ?? []);
}

/** いくつかの記録が引く頂点を、id と位置の両方で引けるようにしたもの（先の記録を優先する）。 */
export interface CitedVertices {
  readonly records: readonly RecordedShape[];
  readonly byId: ReadonlyMap<VertexId, Vertex>;
  readonly byPlace: ReadonlyMap<string, Vertex>;
}

export function citedVertices(records: readonly RecordedShape[]): CitedVertices {
  const byId = new Map<VertexId, Vertex>();
  const byPlace = new Map<string, Vertex>();
  for (const record of records) {
    for (const v of verticesOfShape(record)) {
      if (!byId.has(v.id)) byId.set(v.id, v);
      const place = vertexCoordKey(v.coordinate);
      if (!byPlace.has(place)) byPlace.set(place, v);
    }
  }
  return { records, byId, byPlace };
}

/** `cited` の記録が `v` の id を、`v` と違う位置で引いているか。 */
export function citedElsewhere(cited: CitedVertices, v: Vertex): boolean {
  const there = cited.byId.get(v.id);
  return there !== undefined && !samePointAcrossSeam(there.coordinate, v.coordinate);
}

/** `p` が、どれかの記録の辺の途中（その記録の頂点の無い所）に乗っているか。 */
export function liesMidEdgeOfAny(p: WorldCoordinate, records: readonly RecordedShape[]): boolean {
  return records.some(({ shape, store }) => shape.rings.some((ring) => midEdgeIndexOnRing(p, ring, store) >= 0));
}

/** 1 つの年に効いている、上位領域のまわりの記録。 */
export interface YearRecords {
  /** その年の直轄領。 */
  readonly directDomain: CitedVertices;
  /** その年に残る、境の頂点を引くほかの面（隣・ほかの下位領域）。 */
  readonly neighbours: CitedVertices;
  /** その年に居なくなる面（編集の前の記録）。 */
  readonly leaving: CitedVertices;
}

/**
 * 直轄領か残る面が参照する頂点 `v` を、上位領域の外周にも入れるか。直轄領となくなる面の 2 つだけが参照する頂点は、
 * その 2 つの境の端なので入れない。隣だけが参照する頂点は、編集の前から共有していない（T 字のままだった）ので
 * 入れない。
 */
export function belongsOnOutline(v: Vertex, year: YearRecords): boolean {
  const inDirectDomain = year.directDomain.byId.has(v.id);
  const inLeaving = year.leaving.byId.has(v.id);
  return year.neighbours.byId.has(v.id) ? inDirectDomain || inLeaving : inDirectDomain && !inLeaving;
}

/** {@link fitShapeToYear} の結果。`created` は、位置の合う頂点が無くて `vertexAt` から取った頂点の id。 */
export interface FittedShape extends RecordedShape {
  readonly created: ReadonlySet<VertexId>;
}

/**
 * 別の年の記録の形 `recorded` を、`year` の年の頂点に合わせる（先頭の注記）。変えるものが無ければ `recorded` の形を
 * そのまま（同じ参照で）返す。`vertexAt` は、その位置に使える頂点が無いときに新しい頂点を返す。
 */
export function fitShapeToYear(
  recorded: RecordedShape,
  year: YearRecords,
  vertexAt: (place: WorldCoordinate, end?: VertexId) => Vertex,
): FittedShape {
  const ends = endsOf(recorded.shape, recorded.store.byId);
  const present = [year.directDomain, year.neighbours];
  const presentRecords = present.flatMap((c) => c.records);
  const used = new Map<VertexId, Vertex>();
  const places = new Set<string>();
  const created = new Set<VertexId>();
  let changed = false;

  const rings = recorded.shape.rings.map((ring): VertexId[] => {
    const bodies = ring.vertexIds.map((id) => getVertex(recorded.store, id));
    // 一周の直轄領では片端しか残らない。まだ訪れていない側も含め、元の輪の別の頂点は借りない。
    const reserved = new Set(ring.vertexIds);
    const out: VertexId[] = [];
    bodies.forEach((v, i) => {
      if (v === undefined) return;
      const place = vertexCoordKey(v.coordinate);
      const keep = (w: Vertex): void => {
        out.push(w.id);
        reserved.add(w.id);
        used.set(w.id, w);
        places.add(place);
        if (w.id !== v.id) changed = true;
      };
      const citedHere = present.some((c) => c.byId.has(v.id) && !citedElsewhere(c, v));
      const movedAway = [...present, year.leaving].some((c) => citedElsewhere(c, v));
      if (citedHere && !movedAway) return keep(v);
      const samePlace = present.map((c) => c.byPlace.get(place)).find((w) => w !== undefined && !reserved.has(w.id));
      if (samePlace !== undefined) return keep(samePlace);
      // その年に残る面の辺がここを通るのに頂点が無い（境から消された）なら、まっすぐな所の頂点は外す。
      const before = bodies[(i + bodies.length - 1) % bodies.length];
      const after = bodies[(i + 1) % bodies.length];
      if (
        before !== undefined &&
        after !== undefined &&
        liesMidEdge(v.coordinate, before.coordinate, after.coordinate) &&
        liesMidEdgeOfAny(v.coordinate, presentRecords)
      ) {
        changed = true;
        return;
      }
      if (movedAway) {
        const left = year.leaving.byPlace.get(place);
        if (left !== undefined && !reserved.has(left.id) && !present.some((c) => citedElsewhere(c, left))) return keep(left);
        const fresh = vertexAt(v.coordinate, ends.has(v.id) ? v.id : undefined);
        created.add(fresh.id);
        return keep(fresh);
      }
      keep(v);
    });
    return out;
  });

  const added = new Map<VertexId, Vertex>();
  for (const cited of present) {
    for (const v of cited.byId.values()) {
      if (used.has(v.id) || places.has(vertexCoordKey(v.coordinate)) || !belongsOnOutline(v, year)) continue;
      added.set(v.id, v);
    }
  }
  if (added.size > 0) {
    rings.forEach((ids, i) => {
      if (insertMidEdge(recorded.shape.rings[i]!, ids, used, [...added.values()], vertexAt)) changed = true;
    });
  }
  if (!changed) return { ...recorded, created };
  return {
    shape: createShape(recorded.shape.rings.map((ring, i) => withRingVertexIds(ring, rings[i]!))),
    store: createVertexStore([...used.values()]),
    created,
  };
}

/**
 * 組み直した形に、残る面 `neighbours` が参照する頂点のうち、この形の辺の途中に乗るものを入れる。`directDomain` の辺の
 * 途中に前から乗っていたもの（編集の前からの T 字）は入れない。返した土地の縁はなくなった面の縁で、隣の頂点を
 * 持たないことがある。
 */
export function shareNeighbourVertices(
  built: RecordedShape,
  neighbours: CitedVertices,
  directDomain: RecordedShape,
  vertexAt: (place: WorldCoordinate) => Vertex,
): RecordedShape {
  const bodies = new Map(verticesOfShape(built).map((v) => [v.id, v]));
  const places = new Set([...bodies.values()].map((v) => vertexCoordKey(v.coordinate)));
  const candidates = [...neighbours.byId.values()].filter((v) => !bodies.has(v.id) && !places.has(vertexCoordKey(v.coordinate)));
  const rings = built.shape.rings.map((ring) => [...ring.vertexIds]);
  const onEdge = candidates.filter((v) => liesMidEdgeOfAny(v.coordinate, [built]) && !liesMidEdgeOfAny(v.coordinate, [directDomain]));
  if (onEdge.length === 0) return built;
  rings.forEach((ids, i) => insertMidEdge(built.shape.rings[i]!, ids, bodies, onEdge, vertexAt));
  return {
    shape: createShape(built.shape.rings.map((ring, i) => withRingVertexIds(ring, rings[i]!))),
    store: createVertexStore([...bodies.values()]),
  };
}

/**
 * 輪 `ring`（頂点の並び `ids`）の辺の途中に乗る `candidates` を、その辺へ入れる（`bodies` にも足す）。1 つでも
 * 入れたら真。`vertexAt` は、1〜2 点で世界を一周する輪に残った半周以上の辺を割る点の頂点を返す。
 */
function insertMidEdge(
  ring: Ring,
  ids: VertexId[],
  bodies: Map<VertexId, Vertex>,
  candidates: readonly Vertex[],
  vertexAt: (place: WorldCoordinate) => Vertex,
): boolean {
  if (ring.circlingSide !== undefined && ids.length < 3) return insertOnShortRing(ring, ids, bodies, candidates, vertexAt);
  const byLat = [...candidates].sort((a, b) => a.coordinate.lat - b.coordinate.lat);
  const firstAtOrAbove = (lat: number): number => {
    let lo = 0;
    let hi = byLat.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byLat[mid]!.coordinate.lat < lat) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const out: VertexId[] = [];
  const own = new Set(ids);
  ids.forEach((id, i) => {
    out.push(id);
    const a = bodies.get(id)!.coordinate;
    const b = bodies.get(ids[(i + 1) % ids.length]!)!.coordinate;
    const north = Math.max(a.lat, b.lat) + LAT_MARGIN_DEG;
    const onEdge: Vertex[] = [];
    for (let k = firstAtOrAbove(Math.min(a.lat, b.lat) - LAT_MARGIN_DEG); k < byLat.length; k += 1) {
      const v = byLat[k]!;
      if (v.coordinate.lat > north) break;
      if (!own.has(v.id) && liesMidEdge(v.coordinate, a, b)) onEdge.push(v);
    }
    onEdge.sort((v, w) => alongEdge(v.coordinate, a, b) - alongEdge(w.coordinate, a, b));
    for (const v of onEdge) {
      out.push(v.id);
      own.add(v.id);
      bodies.set(v.id, v);
    }
  });
  if (out.length === ids.length) return false;
  ids.splice(0, ids.length, ...out);
  return true;
}

/**
 * {@link insertMidEdge} の、1〜2 点で世界を一周する輪の分。1 つずつ入れ、残った半周以上の辺をそのつど割る
 * （{@link splitsAroundAdded}）。割る点と同じ所に `candidates` の頂点があれば、それを使う。
 */
function insertOnShortRing(
  ring: Ring,
  ids: VertexId[],
  bodies: Map<VertexId, Vertex>,
  candidates: readonly Vertex[],
  vertexAt: (place: WorldCoordinate) => Vertex,
): boolean {
  const before = ids.length;
  for (const v of candidates) {
    if (ids.includes(v.id)) continue;
    const i = midEdgeIndexOnRing(v.coordinate, withRingVertexIds(ring, ids), createVertexStore([...bodies.values()]));
    if (i < 0) continue;
    ids.splice(i + 1, 0, v.id);
    bodies.set(v.id, v);
    const splits = splitsAroundAdded(ids, i + 1, true, createVertexStore([...bodies.values()]));
    for (const split of [...splits].sort((p, q) => q.index - p.index)) {
      const own = split.points.map((point) =>
        candidates.find((w) => !ids.includes(w.id) && samePointAcrossSeam(w.coordinate, point)) ?? vertexAt(point));
      for (const w of own) bodies.set(w.id, w);
      ids.splice(split.index + 1, 0, ...own.map((w) => w.id));
    }
  }
  return ids.length > before;
}

/** 辺 a→b に沿った位置（経度は a の周へ寄せる）。 */
function alongEdge(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): number {
  const east = (lon: number): number => anchorLonToRef(lon, a.lon) - a.lon;
  return east(p.lon) * east(b.lon) + (p.lat - a.lat) * (b.lat - a.lat);
}
