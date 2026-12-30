// 作り直した境界の点が、既存の頂点と同じ所にあれば、その頂点を使う。
//
// 集合演算の結果は座標だけなので、全部を採番すると、ほかの地物と接する所で共有が切れる。共有は、
// 同じ id を使うことだけで表す。
//
// 同じ点かは、経度を折り返し、目盛りに丸めて比べる。保存された頂点が目盛りの上に無いことがあり、
// 連続した経度の計算では -170 度の頂点が 190 度になることがあるためである。
//
// {@link buildWeldIndex} に渡す候補は、その年の頂点から取る。同じ id が違う座標を持つ壊れた
// ファイルは、`persistence/consistency.ts` の `checkConsistency` が見つける。

import type { WorldCoordinate } from './coordinate';
import type { Shape } from './ring';
import { toCell } from './geometry/quantize';
import { LONGITUDE_PERIOD, ringLonExtentCenter, unwrapRingAnchored, unwrapRingClosed, samePointKey, storedCoordinate } from './geo/seam';
import type { GeoMultiPolygon } from './geometry/types';
import type { RingId, VertexId } from './ids';
import { createVertex, type Vertex } from './vertex';

/**
 * 同じ点かを決めるキー（{@link samePointKey}）。有限でない座標には `RangeError` を投げる。
 * 0 とみなして、無関係な境界をつながないため。
 */
export function vertexCoordKey(coord: WorldCoordinate): string {
  return samePointKey(coord);
}

/**
 * 多角形 `mp` のどれかの輪が、同じ点を 2 回通るか。別々の輪が 1 点で接する形は当たらない。
 *
 * 結合で、球の上で和を取り直す目印にする。経度の幅では決めない。幅が 360 度に届いても、
 * 両端の緯度が違えば、保存して読み直せる。
 */
export function ringRevisitsCoordinate(mp: GeoMultiPolygon): boolean {
  for (const polygon of mp) {
    for (const ring of polygon) {
      const seen = new Set<string>();
      for (const c of ring) {
        const key = vertexCoordKey(c);
        if (seen.has(key)) return true;
        seen.add(key);
      }
    }
  }
  return false;
}

/** 経度 1 周の目盛りの数。 */
const TURN_CELLS = toCell(LONGITUDE_PERIOD);

interface OriginalRing {
  readonly id: RingId;
  readonly center: number;
  /** 輪が覆う経度の、西端と東端の目盛り。 */
  readonly west: number;
  readonly east: number;
  /** 保存上の同じ位置にある頂点を、輪に沿った経度の目盛りで区別する。 */
  readonly byPoint: ReadonlyMap<string, ReadonlyMap<number, Vertex>>;
}

/** 両端の頂点から、元の輪を引けるようにする。両端とも -180 度で記録されていることがある。 */
export function endsOf(shape: Shape, store: ReadonlyMap<VertexId, Vertex>): RingEnds {
  const ends = new Map<VertexId, OriginalRing>();
  shape.rings.forEach((ring) => {
    if (ring.circlingSide !== undefined) return;
    const vertices = ring.vertexIds.flatMap((id) => store.get(id) ?? []);
    if (vertices.length !== ring.vertexIds.length ||
        new Set(vertices.map((v) => vertexCoordKey(v.coordinate))).size === vertices.length) return;
    const points = unwrapRingClosed(vertices.map((v) => v.coordinate));
    const byPoint = new Map<string, Map<number, Vertex>>();
    points.forEach((point, j) => {
      const key = vertexCoordKey(point);
      const group = byPoint.get(key) ?? new Map<number, Vertex>();
      group.set(toCell(point.lon), vertices[j]!);
      byPoint.set(key, group);
    });
    const lons = points.map((point) => point.lon);
    const original = { id: ring.id, center: ringLonExtentCenter(points), west: toCell(lons.reduce((a, b) => Math.min(a, b))), east: toCell(lons.reduce((a, b) => Math.max(a, b))), byPoint };
    for (const byLon of byPoint.values()) {
      if (byLon.size > 1) for (const v of byLon.values()) ends.set(v.id, original);
    }
  });
  return ends;
}

/**
 * 削った輪の経度を、元の輪の経度に合わせて読む。途中の頂点が残ればそこで合わせ、無ければ輪の
 * 中央で合わせる。元の輪が 1 周離れた所でも通る頂点は、どちらの側か決まらないので使わない。
 */
function longitudesInOriginal(coords: readonly WorldCoordinate[], original: OriginalRing): number[] {
  const points = unwrapRingAnchored(coords, original.center);
  const cells = points.map((point) => toCell(point.lon));
  for (const [i, point] of points.entries()) {
    const group = original.byPoint.get(vertexCoordKey(point));
    if (group?.size !== 1) continue;
    const lon = group.keys().next().value!;
    if (lon - TURN_CELLS >= original.west || lon + TURN_CELLS <= original.east) continue;
    const shift = lon - cells[i]!;
    return cells.map((cell) => cell + shift);
  }
  return cells;
}

export type RingEnds = ReadonlyMap<VertexId, OriginalRing>;

/** 組み直す輪ごとに元の輪と周を合わせ、同じ座標の候補から東西の端を選ぶ。 */
export function selectRingEnd(coords: readonly WorldCoordinate[], ends: RingEnds) {
  const aligned = new Map<OriginalRing, number[]>();
  return (candidate: Vertex, position: number): Vertex => {
    const original = ends.get(candidate.id);
    if (original === undefined) return candidate;
    const cells = aligned.get(original) ?? longitudesInOriginal(coords, original);
    aligned.set(original, cells);
    return original.byPoint.get(vertexCoordKey(candidate.coordinate))?.get(cells[position]!) ?? candidate;
  };
}

/** 座標のキーから既存の頂点を引く表。 */
export interface WeldIndex {
  readonly byKey: ReadonlyMap<string, Vertex>;
}

/** 候補の無い表。すべての点を採番する。 */
export const EMPTY_WELD_INDEX: WeldIndex = { byKey: new Map<string, Vertex>() };

/**
 * 候補の頂点の組から、{@link WeldIndex} を作る。同じキーなら、前の組、組の中では前の頂点を
 * 優先する。
 *
 * 候補は、その操作に関わる地物だけにする。全部の地物を渡すと、触れているだけの隣とも
 * 共有ができる。
 */
export function buildWeldIndex(groups: readonly (readonly Vertex[])[]): WeldIndex {
  const byKey = new Map<string, Vertex>();
  for (const group of groups) {
    for (const vertex of group) {
      const key = vertexCoordKey(vertex.coordinate);
      if (!byKey.has(key)) byKey.set(key, vertex);
    }
  }
  return { byKey };
}

/** `coord` と同じ点の、既存の頂点。無ければ `undefined`。 */
export function resolveWeld(index: WeldIndex, coord: WorldCoordinate): Vertex | undefined {
  return index.byKey.get(vertexCoordKey(coord));
}

/**
 * 作り直した輪 1 つの頂点を作る。入力と同じ数、同じ順で返す。呼び出し側は、返された頂点も
 * 保存すること。
 *
 * - 既存の頂点の座標は、丸め直さずに返す。丸めると、同じ id が 2 つの座標を持つ。
 * - 1 つの輪は、同じ頂点を 2 度使えない。同じ点に 2 度目に来たら、採番する。
 * - 同じ点に東の端と西の端の候補があれば、{@link selectRingEnd} で、輪の中の位置に合うほうを
 *   選ぶ。
 */
export function weldRingVertices(
  coords: readonly WorldCoordinate[],
  index: WeldIndex,
  mintVertexId: () => VertexId,
  ends?: RingEnds,
): Vertex[] {
  const out: Vertex[] = [];
  const select = ends && ends.size > 0 ? selectRingEnd(coords, ends) : undefined;
  const weldedInThisRing = new Set<VertexId>();
  for (const coord of coords) {
    const candidate = resolveWeld(index, coord);
    const existing = candidate === undefined ? undefined : select?.(candidate, out.length) ?? candidate;
    if (existing !== undefined && !weldedInThisRing.has(existing.id)) {
      weldedInThisRing.add(existing.id);
      out.push(existing);
      continue;
    }
    // 連続した経度の計算では 190 度のような値が出るので、保存する形に直す。
    out.push(createVertex(mintVertexId(), storedCoordinate(coord)));
  }
  return out;
}
