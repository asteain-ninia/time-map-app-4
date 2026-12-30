// 辺がどちら回りに何度進むかと、足した頂点の両側に残った半周以上の辺の割り方。
//
// 輪は隣り合う頂点を短いほうでつなぐので、普通は両端だけで辺が決まる。世界を一周する輪（技術方針 §6.27）は 1 点と
// 2 点のときに半周以上の辺を持ち、2 点の輪では同じ 2 点を結ぶ辺が 2 本ある。どちらの辺かは、輪の並びの番号ではなく
// 東へ進むか西へ進むかで言う。同じ 2 点を逆の並びで持つ隣の輪でも、同じ辺を指せるためである。
//
// 純粋。

import type { WorldCoordinate } from '../coordinate';
import { longEdgeSplitPoints } from '../geo/long-edge';
import { storedCoordinate } from '../geo/seam';
import { QUANTIZE_SCALE, quantizeCoordinate, toCell } from '../geometry/quantize';
import type { VertexId } from '../ids';
import { FEATURE_KIND, withLeafShape, type Feature } from '../feature';
import { createShape, withRingVertexIds, type Ring } from '../ring';
import { createVertex, getVertex, type Vertex, type VertexStore } from '../vertex';
import { edgeLonSteps } from '../world-ring/world-ring';

const TURN_CELLS = 360 * QUANTIZE_SCALE;
const HALF_TURN_CELLS = TURN_CELLS / 2;

/** 両端 a・b の辺が、a から b へどう進むか。 */
export interface EdgeWay {
  readonly eastward: boolean;
  /** 経度の差が 180 度以上か。普通の輪と 3 点以上の一周の輪は、この辺を持たない。 */
  readonly long: boolean;
}

/** 頂点の並び `ids` の座標。引けない頂点があれば undefined。 */
function coordinatesOf(ids: readonly VertexId[], store: VertexStore): WorldCoordinate[] | undefined {
  const out: WorldCoordinate[] = [];
  for (const id of ids) {
    const vertex = getVertex(store, id);
    if (vertex === undefined) return undefined;
    out.push(quantizeCoordinate(vertex.coordinate));
  }
  return out;
}

/**
 * 輪の辺ごとの経度の変化量（目盛りの整数。東方向が正）。解釈できない一周の輪、または取得できない頂点を含む
 * 輪の場合は undefined を返す。
 */
export function ringEdgeSteps(
  ids: readonly VertexId[],
  circling: boolean,
  store: VertexStore,
): readonly number[] | undefined {
  const points = coordinatesOf(ids, store);
  return points === undefined ? undefined : edgeLonSteps(points, circling);
}

export const wayOfStep = (step: number): EdgeWay => ({ eastward: step > 0, long: Math.abs(step) >= HALF_TURN_CELLS });

/**
 * 輪 `ring` の `index` 番目の辺（i → i+1）の進み方を返す。両端だけで決まる辺（通常の輪と 3 点以上の一周の輪）および
 * 解釈できない輪の場合は undefined を返す。undefined の辺は、両端を短いほうでつなぐ。
 */
export function wayOfShortRingEdge(ring: Ring, index: number, store: VertexStore): EdgeWay | undefined {
  if (ring.circlingSide === undefined || ring.vertexIds.length > 2) return undefined;
  const step = ringEdgeSteps(ring.vertexIds, true, store)?.[index];
  return step === undefined ? undefined : wayOfStep(step);
}

/** 1〜2 点の一周の輪の頂点と、半周以上の辺を半周未満に割る点の、輪の順の並び。ほかの輪と読めない輪は undefined。 */
export function shortRingOutline(ring: Ring, store: VertexStore): readonly WorldCoordinate[] | undefined {
  const ids = ring.vertexIds;
  if (ring.circlingSide === undefined || ids.length > 2) return undefined;
  const steps = ringEdgeSteps(ids, true, store);
  return steps && ids.flatMap((id, i) => {
    const from = getVertex(store, id)!.coordinate;
    const { lat } = getVertex(store, ids[(i + 1) % ids.length]!)!.coordinate;
    return [from, ...longEdgeSplitPoints(from, { lon: from.lon + steps[i]! / QUANTIZE_SCALE, lat }).map(storedCoordinate)];
  });
}

/** 輪 `ring` の、`start` から `end` へ続く辺の進み方。その辺が無いか、読めない輪なら undefined。 */
export function ringEdgeWay(ring: Ring, start: VertexId, end: VertexId, store: VertexStore): EdgeWay | undefined {
  const ids = ring.vertexIds;
  const i = ids.findIndex((id, k) => id === start && ids[(k + 1) % ids.length] === end);
  const step = i < 0 ? undefined : ringEdgeSteps(ids, ring.circlingSide !== undefined, store)?.[i];
  return step === undefined ? undefined : wayOfStep(step);
}

/** 並びの `index` 番目の頂点を、両側の 1 本の辺へ足したと見たときの、足す前の輪と辺。 */
interface AddedVertex {
  readonly points: readonly WorldCoordinate[];
  /** 今の並びの、辺ごとの進み。 */
  readonly steps: readonly number[];
  /** 足す前の辺の、前の頂点から後の頂点への進み。 */
  readonly wholeStep: number;
}

/**
 * 追加した頂点は、元の辺の中点から近い側（東西 180 度以内）にあるとみなして、元の辺の進み方を 2 つに分ける。
 * 画面で辺の中点から引く量は半周未満なので、操作したとおりの進み方になる。ちょうど 180 度離れている場合は
 * 西にあるとみなす。
 */
function readAddedVertex(
  ids: readonly VertexId[],
  index: number,
  circling: boolean,
  store: VertexStore,
): AddedVertex | undefined {
  const points = coordinatesOf(ids, store);
  const before = points && edgeLonSteps(points.filter((_, i) => i !== index), circling);
  if (points === undefined || before === undefined || before.length === 0) return undefined;
  const n = points.length;
  const previous = (index + n - 1) % n;
  const wholeStep = before[index === 0 ? n - 2 : index - 1]!;
  // 真ん中は目盛りの半分になりうるので、2 倍した整数で測る。
  const offset = 2 * (toCell(points[index]!.lon) - toCell(points[previous]!.lon)) - wholeStep;
  const near = ((((offset + TURN_CELLS) % (2 * TURN_CELLS)) + 2 * TURN_CELLS) % (2 * TURN_CELLS)) - TURN_CELLS;
  const first = (wholeStep + near) / 2;
  const steps = points.map((_, i) =>
    i === previous ? first : i === index ? wholeStep - first : before[i > index ? i - 1 : i]!);
  return { points, steps, wholeStep };
}

/** 並びの `index` 番目の頂点を抜いたときに、前の頂点から後の頂点へ続く辺の進み方。 */
export function wayAroundAdded(
  ids: readonly VertexId[],
  index: number,
  circling: boolean,
  store: VertexStore,
): EdgeWay | undefined {
  const added = readAddedVertex(ids, index, circling, store);
  return added === undefined ? undefined : wayOfStep(added.wholeStep);
}

/** 辺の番号（辺は i → i+1）と、その途中に並べる点（辺の進む順）。 */
export interface EdgeSplit {
  readonly index: number;
  readonly points: readonly WorldCoordinate[];
}

/** 1〜2 点の一周の輪に乗る角を元の辺の進む順に並べてから、残る長い辺だけを割る。 */
export function addToShortRing(
  ring: Ring,
  store: VertexStore,
  byEdge: ReadonlyMap<number, readonly Vertex[]>,
  idOf: (point: WorldCoordinate) => VertexId,
): readonly Vertex[] {
  const steps = ringEdgeSteps(ring.vertexIds, true, store)!;
  const ordered = ring.vertexIds.flatMap((id, i) => {
    const from = getVertex(store, id)!;
    const direction = Math.sign(steps[i]!);
    const distance = (v: Vertex): number =>
      ((toCell(v.coordinate.lon) - toCell(from.coordinate.lon)) * direction % TURN_CELLS + TURN_CELLS) % TURN_CELLS;
    return [from, ...[...(byEdge.get(i) ?? [])].sort((a, b) => distance(a) - distance(b))];
  });
  if (ordered.length <= 2) return ordered;
  const direction = Math.sign(steps[0]!);
  return ordered.flatMap((v, i) => {
    const from = v.coordinate;
    const to = ordered[(i + 1) % ordered.length]!.coordinate;
    const lon = to.lon + (direction * (to.lon - from.lon) < 0 ? direction * 360 : 0);
    if (Math.abs(toCell(lon) - toCell(from.lon)) < HALF_TURN_CELLS) return [v];
    const extra = longEdgeSplitPoints(from, { lon, lat: to.lat }).map(storedCoordinate);
    return [v, ...extra.map((p) => createVertex(idOf(p), p))];
  });
}

/**
 * 並びの `index` 番目に頂点を追加した後に残る、半周以上の辺の分割方法を返す。分割点は必要最小限の数で辺上に
 * 等間隔で置く（`longEdgeSplitPoints`）ため、土地の形は変わらない。2 点の一周の輪は半周以上の辺を持てるため
 * 分割しない。通常の輪では、追加した頂点の両側の辺のみを確認する。
 */
export function splitsAroundAdded(
  ids: readonly VertexId[],
  index: number,
  circling: boolean,
  store: VertexStore,
): readonly EdgeSplit[] {
  const n = ids.length;
  const added = n < 3 ? undefined : readAddedVertex(ids, index, circling, store);
  if (added === undefined) return [];
  return added.steps.flatMap((step, i): EdgeSplit[] => {
    if (Math.abs(step) < HALF_TURN_CELLS) return [];
    if (!circling && i !== index && (i + 1) % n !== index) return [];
    const from = added.points[i]!;
    const to = added.points[(i + 1) % n]!;
    const end = { lon: from.lon + step / QUANTIZE_SCALE, lat: to.lat };
    return [{ index: i, points: longEdgeSplitPoints(from, end).map(storedCoordinate) }];
  });
}

/**
 * 頂点を追加した辺の、追加後の並びにおける番号。追加した頂点の両隣が、その辺の両端であること。該当が
 * 無ければ -1 を返す。
 */
export function addedIndexIn(
  ids: readonly VertexId[],
  edge: { readonly a: ReadonlySet<VertexId>; readonly b: ReadonlySet<VertexId> },
  added: VertexId,
): number {
  const i = ids.indexOf(added);
  if (i < 0 || ids.length < 2) return -1;
  const previous = ids[(i + ids.length - 1) % ids.length]!;
  const next = ids[(i + 1) % ids.length]!;
  const between = (edge.a.has(previous) && edge.b.has(next)) || (edge.b.has(previous) && edge.a.has(next));
  return between ? i : -1;
}

/**
 * 地物の輪のうち、辺 `edge` に頂点 `added` を追加した後に残る半周以上の辺を分割する
 * （{@link splitsAroundAdded}）。通常の輪は `ordinaryToo` が真のときだけ分割する（一周の輪と共有する辺に
 * 追加したとき。通常の輪だけの操作では長い辺を拒否する）。`idOf` は分割点の番号を決める。分割する辺が無ければ、
 * 元の地物と空の頂点一覧を返す。
 */
export function splitLongEdgesAroundAdded(
  feature: Feature,
  store: VertexStore,
  edge: { readonly a: ReadonlySet<VertexId>; readonly b: ReadonlySet<VertexId> },
  added: VertexId,
  ordinaryToo: boolean,
  idOf: (point: WorldCoordinate) => VertexId,
): { readonly feature: Feature; readonly vertices: readonly Vertex[] } {
  if (feature.kind !== FEATURE_KIND.Leaf) return { feature, vertices: [] };
  const vertices: Vertex[] = [];
  const rings = feature.shape.rings.map((ring) => {
    const circling = ring.circlingSide !== undefined;
    const index = circling || ordinaryToo ? addedIndexIn(ring.vertexIds, edge, added) : -1;
    const splits = index < 0 ? [] : splitsAroundAdded(ring.vertexIds, index, circling, store);
    if (splits.length === 0) return ring;
    const ids = ring.vertexIds.flatMap((id, i) => {
      const own = (splits.find((split) => split.index === i)?.points ?? []).map((point) => createVertex(idOf(point), point));
      vertices.push(...own);
      return [id, ...own.map((vertex) => vertex.id)];
    });
    return withRingVertexIds(ring, ids);
  });
  return vertices.length === 0
    ? { feature, vertices }
    : { feature: withLeafShape(feature, createShape(rings)), vertices };
}
