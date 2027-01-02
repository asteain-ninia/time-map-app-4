// 地物の追加の確定。新しい地物の歴史を 1 つ追加する。吸着した 2 つの角の間の辺上の隣の頂点も輪に
// 含め、共有した頂点のより新しい年の動きに追従させる。

import { createShape, withRingVertexIds, type Ring } from '../ring';
import { resolveAt } from '../anchor-series';
import { getCalendar, type Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { RingId, VertexId } from '../ids';
import { FEATURE_KIND, referencedVertexIds, withLeafShape, type Feature } from '../feature';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import type { EditProposal } from '../consistency/types';
import type { AddSnapshot } from '../add/proposal';
import { liesMidEdge } from '../knife/split-geometry';
import { spliceSeamsAfter, type SeamInsertion } from './shape-neutral-vertex';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { vertexCoordKey } from '../vertex-weld';
import { findHistoryIn } from './containing-history';
import { anchorFor, singleAnchorSeries, withHistories } from './anchor-write';
import { followReusedVertices, citedBodiesOf } from './vertex-track-follow';

/**
 * 追加の提案を当て、新しい地物の歴史を足す。同じ地物の歴史があれば置き換えるので、同じ提案を当て
 * 直しても増えない。
 *
 * 吸着した頂点は、吸着先の番号をそのまま引く。錨 1 本のままだと、吸着先が動く年から先で座標が
 * 食い違うので、その年から一緒に動かす（{@link followReusedVertices}）。
 *
 * 隣の辺 p–v–q の両端へ吸着して描くと、足した面の辺 p–q は v を通る。v も同じ番号のまま輪へ
 * 入れる（{@link withNeighbourVerticesOnSnappedEdges}）。
 */
export function applyAddProposal(
  root: DomainProject,
  proposal: EditProposal<AddSnapshot>,
  calendar?: Calendar,
): DomainProject {
  const { snapshot, featureId, anchorTime } = proposal;
  const cal = calendar ?? getCalendar(root.settings.calendarId);
  const existing = findHistoryIn(root.histories, featureId);
  const others = existing === undefined ? root.histories : root.histories.filter((_, i) => i !== existing.index);
  const drawn = withNeighbourVerticesOnSnappedEdges(snapshot.feature, snapshot.vertices, others, anchorTime, cal);
  const anchor = anchorFor([drawn.feature], createVertexStore(drawn.vertices), featureId, anchorTime);
  const series = followReusedVertices(
    singleAnchorSeries(anchor, anchorTime),
    featureId,
    citedBodiesOf(anchor),
    others,
    root.snapMarks ?? [],
    anchorTime,
    cal,
  );
  const history: FeatureHistory = { featureId, series };

  if (existing === undefined) {
    return withHistories(root, [...root.histories, history]);
  }
  const histories = root.histories.map((h, i) => (i === existing.index ? history : h));
  return withHistories(root, histories);
}

/**
 * 足す面の辺 a–b ごとに、a と b の両方を引く隣の輪で、a から b へ一直線に続く途中の頂点を、
 * 同じ番号のまま入れる。入れないと、隣がその頂点を動かしたとき、足した面が付いて来ない。
 *
 * - 隣の輪で a から b へ行く道は 2 本ある。途中の頂点が全部、辺 a–b の上に乗る道だけを使う。
 *   乗るかは、隣の錨の座標で {@link liesMidEdge} が決める。
 * - 隣は、T に効いている錨の面（直轄領を含む）。線は面と頂点を共有しないので見ない。
 * - すでに引いている頂点と、輪がすでに持つ座標（`vertexCoordKey`）の頂点は入れない（長さ
 *   0 の辺ができる）。隣どうしで同じ座標の頂点があれば、先に見つけた 1 つだけを入れる。
 *
 * `onlyRings` を渡すと、その輪だけを足した輪として扱う（穴・飛び地の追加）。`vertices` は足した
 * 輪が引く頂点。面でないか、入れる頂点が無ければ、そのまま返す。
 */
export function withNeighbourVerticesOnSnappedEdges(
  feature: Feature,
  vertices: readonly Vertex[],
  others: readonly FeatureHistory[],
  at: TimePoint,
  calendar: Calendar,
  onlyRings?: ReadonlySet<RingId>,
): { readonly feature: Feature; readonly vertices: readonly Vertex[] } {
  const unchanged = { feature, vertices };
  if (feature.kind !== FEATURE_KIND.Leaf) return unchanged;
  const drawn = (ring: Ring): boolean => onlyRings === undefined || onlyRings.has(ring.id);
  const cited = new Set(
    onlyRings === undefined ? referencedVertexIds(feature) : feature.shape.rings.filter(drawn).flatMap((r) => r.vertexIds),
  );
  // 隣の輪のうち、追加した面の頂点を 2 つ以上参照するもの。輪の中の位置は 1 度だけ調べる。
  const neighbours: {
    readonly ids: readonly VertexId[];
    readonly position: ReadonlyMap<VertexId, number>;
    readonly store: VertexStore;
  }[] = [];
  for (const history of others) {
    const r = resolveAt(history.series, at, calendar);
    if (r.kind !== 'present') continue;
    const snap = r.entry.anchor.snapshot;
    if ([...cited].filter((id) => snap.vertices.byId.has(id)).length < 2) continue;
    for (const f of snap.features) {
      if (f.kind !== FEATURE_KIND.Leaf) continue;
      for (const ring of f.shape.rings) {
        if (ring.vertexIds.filter((id) => cited.has(id)).length < 2) continue;
        const position = new Map(ring.vertexIds.map((id, i) => [id, i] as const));
        neighbours.push({ ids: ring.vertexIds, position, store: snap.vertices });
      }
    }
  }
  if (neighbours.length === 0) return unchanged;

  const own = createVertexStore(vertices);
  const inserted = new Map<VertexId, Vertex>();
  // 輪がすでに持つ座標。同じ座標の頂点を 2 つ入れると長さ 0 の辺ができ、確定が拒否される。
  const takenKeys = new Set(vertices.map((v) => vertexCoordKey(v.coordinate)));
  /** 辺 a–b の途中に入れる隣の頂点。 */
  const midVertices = (a: VertexId, b: VertexId): SeamInsertion[] => {
    const found = new Map<VertexId, Vertex>();
    for (const { ids, position, store } of neighbours) {
      const ia = position.get(a);
      const ib = position.get(b);
      const va = getVertex(store, a);
      const vb = getVertex(store, b);
      if (ia === undefined || ib === undefined || va === undefined || vb === undefined) continue;
      const n = ids.length;
      for (const step of [1, n - 1]) {
        const path: Vertex[] = [];
        let straight = true;
        for (let i = (ia + step) % n; i !== ib; i = (i + step) % n) {
          const body = getVertex(store, ids[i]!);
          if (body === undefined || !liesMidEdge(body.coordinate, va.coordinate, vb.coordinate)) {
            straight = false;
            break;
          }
          path.push(body);
        }
        if (!straight) continue;
        for (const body of path) {
          if (cited.has(body.id) || inserted.has(body.id) || found.has(body.id)) continue;
          const key = vertexCoordKey(body.coordinate);
          if (takenKeys.has(key)) continue;
          takenKeys.add(key);
          found.set(body.id, body);
        }
      }
    }
    return [...found.values()].map((vertex) => ({ vertex, coordinate: vertex.coordinate }));
  };

  let changed = false;
  const rings: Ring[] = feature.shape.rings.map((ring) => {
    if (!drawn(ring)) return ring;
    const src = ring.vertexIds;
    const next: VertexId[] = [];
    src.forEach((a, i) => {
      const b = src[(i + 1) % src.length]!;
      const mids = a === b ? [] : midVertices(a, b);
      if (mids.length === 0) {
        next.push(a);
        return;
      }
      for (const m of mids) inserted.set(m.vertex.id, m.vertex);
      // [a, b] の間へ辺の始まりから近い順に入れ、b を外す。
      next.push(...spliceSeamsAfter([a, b], 0, mids, own).slice(0, -1));
    });
    if (next.length === src.length) return ring;
    changed = true;
    return withRingVertexIds(ring, next);
  });
  if (!changed) return unchanged;
  return {
    feature: withLeafShape(feature, createShape(rings)) as Feature,
    vertices: [...vertices, ...inserted.values()],
  };
}
