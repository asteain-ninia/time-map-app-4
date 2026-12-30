// 作り直した境界の座標が既存の頂点に重なるとき、その VertexId を使い回す（HB3-10）。
//
// 分割・結合・穴あけ・競合の解決は、U06 の集合演算の結果 `GeoMultiPolygon` から境界を作り直す。全部の座標に新しい頂点を
// 作ると、ほかの地物の境界に沿う所で、同じ位置に別々の頂点が並ぶ。共有は同じ `VertexId` を使うことでだけ表すので
// （技術方針 R6）、辺が共有にならず、片方を動かすと隙間や重なりができる（FR-30 / FR-31）。だから既存の ID と、その頂点の
// 座標をそのまま使う。
//
// 同じ点かどうかは `samePointKey`（geo/seam.ts）で決める。経度を代表値へ折り返し、U06 の格子に丸めて比べる（教訓5.30）。
// 許容値を別に設けない。
//   - 丸めるのは、保存された頂点が格子の上に無いことがあるため。集合演算の結果は必ず格子の上にあり、そのまま比べると
//     一致しない（HB4-2）。
//   - 折り返すのは、連続した経度で計算した結果が、−170° の頂点に対して 190° になることがあるため。
//
// 入力は変更しない。`weldRingVertices` だけが、呼び出し側の ID の発行器を呼ぶ。
//
// {@link buildWeldIndex} に渡す候補は、その年の頂点の表（`live-lookup.verticesAt`）から取る。2 つの歴史が同じ ID に違う座標を
// 持つ壊れたプロジェクトでは、別の歴史の座標が入ることがある。それを見つけるのは `persistence/consistency.ts` の
// `checkConsistency` で、ここでは調べない。

import type { WorldCoordinate } from './coordinate';
import type { Shape } from './ring';
import { toCell } from './geometry/quantize';
import { LONGITUDE_PERIOD, ringLonExtentCenter, unwrapRingAnchored, unwrapRingClosed, samePointKey, storedCoordinate } from './geo/seam';
import type { GeoMultiPolygon } from './geometry/types';
import type { RingId, VertexId } from './ids';
import { createVertex, type Vertex } from './vertex';

/**
 * 座標が同じ点かを決める鍵（{@link samePointKey}）。鍵が等しい座標は、同じ頂点にする。
 *
 * `createCoordinate` が `-0` を `+0` に直すので、`"-0,1"` は出ない。有限でない座標には `RangeError` を投げる。NaN を
 * 0,0 とみなして、無関係な境界をつなげないためである。
 */
export function vertexCoordKey(coord: WorldCoordinate): string {
  return samePointKey(coord);
}

/**
 * 集合演算の結果 `mp` のどれかの輪が、{@link vertexCoordKey} の鍵に畳んだとき、同じ鍵を 2 回持つか。
 *
 * 結合で、球の上で和を取り直す目印にする。
 *
 * 経度の幅では決めない。幅が 360 度に届いても、両端の緯度が違えば鍵は重ならず、保存して読み直せる。輪ごとに見るので、
 * 外周と穴、領土と領土が 1 点で接する形（別々の輪が同じ座標を持つ形）は当たらない。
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

/** 両端とも -180 度で記録されることがある。両端の頂点からだけ、元の輪を引けるようにする。 */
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
 * 元の輪と同じ周で削った輪の経度を読む。途中の頂点が残ればそこで合わせ、無ければ輪の中央で合わせる。1 周離れた所も元の輪が
 * 通る頂点（東西の端の辺の途中に、片側だけにある頂点）は、反対の側の辺にも戻されていることがあるので、目印にしない。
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

/** 座標の鍵から既存の頂点を引く表。{@link buildWeldIndex} で作り、ふつうは {@link weldRingVertices} から使う。 */
export interface WeldIndex {
  readonly byKey: ReadonlyMap<string, Vertex>;
}

/** The index that welds nothing (every coordinate mints a fresh vertex). */
export const EMPTY_WELD_INDEX: WeldIndex = { byKey: new Map<string, Vertex>() };

/**
 * 候補の頂点の組から、{@link WeldIndex} を作る。同じ鍵なら、前の組、組の中では前の頂点を優先する。優先地物の頂点を先に
 * 使うなら `[priorityVertices, adjustVertices]` と渡す。
 *
 * 候補は、その操作に関わる地物だけにする。全部の地物を渡すと、たまたま触れているだけの隣と、頼まれていない共有が
 * できる。
 */
export function buildWeldIndex(groups: readonly (readonly Vertex[])[]): WeldIndex {
  const byKey = new Map<string, Vertex>();
  for (const group of groups) {
    for (const vertex of group) {
      const key = vertexCoordKey(vertex.coordinate);
      // First writer wins: earlier groups (and earlier vertices) take precedence.
      if (!byKey.has(key)) byKey.set(key, vertex);
    }
  }
  return { byKey };
}

/** The existing vertex `coord` should weld to, or `undefined` when there is none. */
export function resolveWeld(index: WeldIndex, coord: WorldCoordinate): Vertex | undefined {
  return index.byKey.get(vertexCoordKey(coord));
}

/**
 * 作り直したリング 1 つの頂点を作る。各座標に、重なる既存の頂点か、格子に丸めた座標の新しい頂点を当てる。入力と同じ数、
 * 同じ順で返す（教訓5.1）。
 *
 * 既存の頂点の座標は、丸め直さずにそのまま返す（HB4-2 / 教訓 5.31）。丸めると、元の持ち主の形がずれ、同じ ID が 2 つの
 * 座標を持つことになる。呼び出し側は、返された頂点をリングと一緒に保存する。保存しないと `pruneVertexStore` が ID を
 * 落とし、地物の形を解決できなくなる。
 *
 * 1 つのリングが同じ VertexId を 2 度使うことはできない（FR-32）。同じ座標へ 2 度目に来たら、新しい頂点を作る。別々の
 * リング（外周と穴、領土と飛び地）は、同じ頂点を使ってよい。
 * 同じ場所に東端と西端の候補があるときは、{@link selectRingEnd} で輪の中の位置に合うほうを選ぶ。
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
    // 新しい頂点は、保存する形（代表の経度・格子の上）に直して作る。集合演算を連続した経度で行うと、190° のような
    // 値が出る。これを防ぐため、頂点を作るすべての処理が `storedCoordinate`（geo/seam.ts）を使う（B148、開発ガイド §
    // 5.44）。
    out.push(createVertex(mintVertexId(), storedCoordinate(coord)));
  }
  return out;
}
