// 組み直した和が、隣の地物との境を動かしていないかを確かめる（B935）。
//
// 目盛りの整数で組み直した和は、交点を目盛りへ丸めるので、元の辺から 1 目盛りに満たない幅だけ外れた頂点が増えることがある。
// その辺を結合しない地物も引いていると、隣の辺は動かないので、細い隙間か重なりが記録に残る。記録を作る前にここで見て、
// 境が 1 目盛りでも変わる結合は断る。
//
// 隣は、全部の年の記録から集める。合わせた形は、その形が続く間のどの年の隣とも接するためである。
//
// 比べ方は目盛りの整数で厳密に行う（許容値を持たない）。純粋（I/O・時計・乱数なし）。

import type { WorldCoordinate } from '../coordinate';
import { ringEdgeSteps } from '../editing/edge-way';
import { FEATURE_KIND, referencedVertexIds, type Feature } from '../feature';
import { LONGITUDE_PERIOD } from '../geo/seam';
import { QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import type { GeoMultiPolygon } from '../geometry/types';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getVertex, type VertexStore } from '../vertex';

/**
 * 面 `before`（番号 `leafIds`）を `after` に置き換えても、ほかの地物が参照している境がそのまま残るか。`after` には、
 * 頂点については同じ座標の頂点が、辺の途中に乗る隣接する地物の頂点についてはその点を通る境が、辺と重なる
 * 箇所については同じ直線上の辺が必要になる。
 */
export type NeighbourBorders = (
  leafIds: readonly FeatureId[],
  before: readonly GeoMultiPolygon[],
  after: GeoMultiPolygon,
) => boolean;

/** 目盛りの整数の点。 */
interface Cell {
  readonly x: number;
  readonly y: number;
}
type Edge = readonly [Cell, Cell];

const TURN = LONGITUDE_PERIOD * QUANTIZE_SCALE;
const cellOf = (p: WorldCoordinate): Cell => ({ x: toCell(p.lon), y: toCell(p.lat) });
/** 辺を `turns` 周ずらす。 */
const shifted = ([a, b]: Edge, turns: number): Edge => [{ x: a.x + turns * TURN, y: a.y }, { x: b.x + turns * TURN, y: b.y }];
/** 西の端が西経 180 度から東経 180 度までに入る周へ、辺を移す。 */
const inFirstTurn = (edge: Edge): Edge => shifted(edge, -Math.floor(Math.min(edge[0].x, edge[1].x) / TURN + 1 / 2));
/** 面の辺を、{@link inFirstTurn} の周と、その両隣の周に並べる。どの辺と比べても、重なる所が見つかる。 */
const onEveryTurn = (edges: readonly Edge[]): Edge[] =>
  edges.flatMap((edge) => [-1, 0, 1].map((turns) => shifted(inFirstTurn(edge), turns)));
/** 経度を 1 周で畳んだ点の鍵。 */
const keyOf = ({ x, y }: Cell): string => `${String(((x % TURN) + TURN) % TURN)},${String(y)}`;

/** 面の辺。輪の経度は日付変更線で 1 周とぶことがあるので、辺は短いほうの向きで読む。 */
const edgesOf = (mp: GeoMultiPolygon): Edge[] =>
  mp.flatMap((polygon) =>
    polygon.flatMap((ring) => ring.map((p, i): Edge => {
      const [a, b] = [cellOf(p), cellOf(ring[(i + 1) % ring.length]!)];
      return [a, { x: b.x - TURN * Math.round((b.x - a.x) / TURN), y: b.y }];
    })),
  );

/** 地物の辺。頂点の体が無い辺は飛ばす。 */
function featureEdges(feature: Feature, store: VertexStore): Edge[] {
  const at = (id: Parameters<typeof getVertex>[1]): Cell | undefined => {
    const vertex = getVertex(store, id);
    return vertex && cellOf(vertex.coordinate);
  };
  if (feature.kind !== FEATURE_KIND.Leaf) return [];
  return feature.shape.rings.flatMap(({ vertexIds, circlingSide }) =>
    (ringEdgeSteps(vertexIds, circlingSide !== undefined, store) ?? []).flatMap((step, i): Edge[] => {
      const [a, b] = [at(vertexIds[i]!), at(vertexIds[(i + 1) % vertexIds.length]!)];
      return a === undefined || b === undefined ? [] : [[a, { x: a.x + step, y: b.y }]];
    }),
  );
}

const onLine = ([a, b]: Edge, p: Cell): boolean =>
  BigInt(b.x - a.x) * BigInt(p.y - a.y) === BigInt(b.y - a.y) * BigInt(p.x - a.x);

/** 点 `p` が、辺 `edges` のどれかの上（端を含む）にあるか。 */
const liesOn = (p: Cell, edges: readonly Edge[]): boolean =>
  edges.some((edge) => {
    const [a, b] = edge;
    return Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y) && Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x) && onLine(edge, p);
  });

type Range = readonly [number, number];
const rangeOn = (axis: 'x' | 'y', [a, b]: Edge): Range => [Math.min(a[axis], b[axis]), Math.max(a[axis], b[axis])];

interface Box {
  readonly x: Range;
  readonly y: Range;
}
const boxOf = (points: readonly Cell[]): Box => {
  const range = (axis: 'x' | 'y'): Range =>
    points.reduce<Range>(([low, high], p) => [Math.min(low, p[axis]), Math.max(high, p[axis])], [Infinity, -Infinity]);
  return { x: range('x'), y: range('y') };
};
/** 2 つの四角が、どちらかを何周かずらせば触れるか。 */
const boxesTouch = (a: Box, b: Box): boolean =>
  a.y[0] <= b.y[1] && b.y[0] <= a.y[1] && Math.ceil((b.x[0] - a.x[1]) / TURN) <= Math.floor((b.x[1] - a.x[0]) / TURN);

/** `edges` のうち、辺 `line` と同じ直線の上で長さを持って重なる所。`line` の長いほうの軸の範囲で返す（つながる範囲は 1 つにする）。 */
function sharedStretches(line: Edge, edges: readonly Edge[]): Range[] {
  const axis = Math.abs(line[1].x - line[0].x) >= Math.abs(line[1].y - line[0].y) ? 'x' : 'y';
  const cross = axis === 'x' ? 'y' : 'x';
  const [from, to] = rangeOn(axis, line);
  const [low, high] = rangeOn(cross, line);
  const found: Range[] = [];
  for (const edge of edges) {
    const [start, end] = rangeOn(axis, edge);
    if (end <= from || start >= to) continue;
    const [bottom, top] = rangeOn(cross, edge);
    if (top < low || bottom > high) continue;
    if (onLine(line, edge[0]) && onLine(line, edge[1])) found.push([Math.max(start, from), Math.min(end, to)]);
  }
  found.sort((p, q) => p[0] - q[0]);
  const joined: Range[] = [];
  for (const range of found) {
    const last = joined.at(-1);
    if (last !== undefined && range[0] <= last[1]) joined[joined.length - 1] = [last[0], Math.max(last[1], range[1])];
    else joined.push(range);
  }
  return joined;
}

/** 記録 `histories` の、結合の主体 `targetIds` でない地物との境を見る口。集めるのは、初めて使うときに 1 度だけである。 */
export function createNeighbourBorders(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
): NeighbourBorders {
  let collected: readonly { readonly id: FeatureId; readonly vertices: readonly Cell[]; readonly edges: readonly Edge[]; readonly box: Box }[] | undefined;
  const collect = () => {
    const targets = new Set(targetIds);
    return histories.flatMap(({ series }) =>
      series.entries.flatMap(({ anchor: { snapshot } }) =>
        snapshot.features
          .filter(({ id }) => !targets.has(id))
          .map((feature) => {
            const vertices = referencedVertexIds(feature).flatMap((id) => {
              const vertex = getVertex(snapshot.vertices, id);
              return vertex === undefined ? [] : [cellOf(vertex.coordinate)];
            });
            const edges = featureEdges(feature, snapshot.vertices);
            return { id: feature.id, vertices, edges, box: boxOf([...vertices, ...edges.flat()]) };
          }),
      ),
    );
  };
  return (leafIds, before, after) => {
    const joining = new Set(leafIds);
    const [old, next] = [before.flatMap(edgesOf), edgesOf(after)];
    const oldBox = boxOf(old.flat());
    // 離れた地物は、辺を 1 本ずつ比べずに飛ばす。隣は全部の年から集めるので、数が多い。
    const others = (collected ??= collect()).filter(({ id, box }) => !joining.has(id) && boxesTouch(box, oldBox));
    const oldPoints = new Set(old.map(([a]) => keyOf(a)));
    const nextPoints = new Set(next.map(([a]) => keyOf(a)));
    const [oldTurns, nextTurns] = [onEveryTurn(old), onEveryTurn(next)];
    const [south, north] = oldBox.y;
    return others.every(({ vertices, edges }) =>
      vertices.every((p) => {
        if (p.y < south || p.y > north) return true;
        const key = keyOf(p);
        if (nextPoints.has(key)) return true;
        if (oldPoints.has(key)) return false;
        const [point] = inFirstTurn([p, p]);
        return !liesOn(point, oldTurns) || liesOn(point, nextTurns);
      }) &&
      edges.every((edge) => {
        const [low, high] = rangeOn('y', edge);
        if (high < south || low > north) return true;
        const line = inFirstTurn(edge);
        const were = sharedStretches(line, oldTurns);
        if (were.length === 0) return true;
        const are = sharedStretches(line, nextTurns);
        return were.every(([start, end]) => are.some(([s, e]) => s <= start && end <= e));
      }),
    );
  };
}
