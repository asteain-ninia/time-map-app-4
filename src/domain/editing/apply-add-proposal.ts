// 地物の追加（`AddSnapshot`）の確定。新しい地物の歴史を 1 本足す（同じ id の歴史があれば置き換える）。吸着した 2 つの
// 角の間の辺に乗る隣の面情報の頂点を同じ id で輪へ取り込み、使い回した頂点の後の年の動きに追わせる。
//
// 確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）と頂点の後追い（`vertex-track-follow.ts`）。純粋。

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

// --- add slice (U23 AddSnapshot → new FeatureHistory) -----------------------

/**
 * Apply an add proposal to the project: build the new feature's FIRST anchor as
 * one complete-state snapshot (feature + its vertices) keyed at the proposal's
 * anchorTime, wrap it in a fresh single-entry {@link AnchorSeries}, and append a
 * new {@link FeatureHistory} immutably (spec §追加編集案 / FR-59 一体性).
 *
 * `sharedCandidateIds` is preserved by carrying the snapshot's vertices intact;
 * the actual shared-vertex wiring is a U11 concern the host layers on, but this
 * op never discards the snapshot data (教訓 5.20 依存データ保存).
 *
 * Idempotent on identity: re-applying the SAME proposal to a project that
 * already has a history for that feature REPLACES that history (it does not
 * duplicate it), so a re-detection / re-application pass through the same port is
 * stable (U13 passes adjusted proposals back through applyProposal). Pure.
 *
 * **吸着先が後の年に動くなら、新しい地物もその年から一緒に動く**（B154。所有者の裁定 2026-11-08。「頂点」で
 * 引いて吸着した G1 と同じ決まり）。吸着した頂点は吸着先の id をそのまま持つので、1 本の錨のままだと、
 * 吸着先が動く年から先で同じ id の体が食い違う（開き直すと修復を聞かれ、画面ではその年の吸着先が元の
 * 位置に戻って見える）。{@link followReusedVertices} を見よ。`calendar` を省くとプロジェクトの暦を使う。
 *
 * **吸着した 2 つの角の間の辺に乗る隣の頂点も引く**（B324 の C-3）。隣の面の辺 p–v–q の両端へ吸着して描くと、
 * 足した面の辺 p–q は v を通るので、v を同じ id のまま輪へ入れる（{@link withNeighbourVerticesOnSnappedEdges}）。
 * 入れた v も既存の id なので、後の年の動きには吸着した角と同じ後追いが付く。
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
  // Replace in place (stable re-application; never duplicate the feature).
  const histories = root.histories.map((h, i) => (i === existing.index ? history : h));
  return withHistories(root, histories);
}

/**
 * 足す面情報の輪の辺 a–b ごとに、**a・b の両方を引く隣の面情報の輪で、a から b へ一直線に続く道の途中の頂点**を、
 * 同じ id・同じ体のまま辺の途中へ入れる（B324 の C-3。分割の切り口を隣の辺へ入れる {@link insertSharedEdgeCutsOverTime}
 * の逆向き）。入れないと、その頂点が足した面の辺の途中に乗り（T 字の継ぎ目）、後の年に隣がその頂点を動かすと
 * 足した面は付いて来ない（所有者の裁定 2026-11-08「吸着先が後で動けば一緒に動く」に反する）。
 *
 * - 「吸着した」は、足した面の頂点がほかの記録の頂点の id をそのまま持つこと（`add/proposal.ts` の
 *   `buildGeometry`）。提案の `sharedCandidateIds` は使わない（誰も読まず、空のまま来る道もある）。
 * - 隣の輪で a から b へ行く道は 2 本ある。入れるのは、途中の頂点が **全部** 辺 a–b の上に乗る道だけ。乗るかは
 *   隣の錨に保存された a・b・途中の頂点の体で、継ぎ目の検査と同じ {@link liesMidEdge} で見る（計算で作った点は
 *   使わない。§5.44・§5.45）。途中で別の向きへ折れる道（隣が辺 a–b から離れる）は入れない。
 * - 隣は、`others` の記録のうち T に効いている錨の面情報（直轄領を含む）。線情報は面情報と頂点を共有しない（FR-30）
 *   ので見ない。体は隣の錨の頂点表からそのまま写す（同じ id の体は同じ年に食い違わない）。
 * - 既に引いている頂点は入れない（同じ提案を当て直しても同じ輪になる）。輪が既に持つ座標（溶接と同じ格子の鍵
 *   `vertexCoordKey`）の頂点も入れず、隣どうしで同じ座標の別の頂点がぶつかれば、見つけた順の先の 1 つだけを
 *   入れる（長さ 0 の辺を作らない）。並びは辺の始まりからの近さ
 *   （{@link spliceSeamsAfter}）。
 *
 * `onlyRings` を渡すと、その輪だけを足した輪として扱う（穴・飛び地の追加。`apply-proposal.ts`）。ほかの輪は変えず、
 * 「吸着した」「既に引いている」も、その輪の頂点だけで見る。`vertices` は足した輪が引く頂点の体。
 *
 * 面情報でなければ、また入れる頂点が無ければ、受け取ったものをそのまま返す。純粋。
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
  // T に効いている隣の面情報の輪のうち、足した面の頂点の id を 2 つ以上参照するもの（辺の両端を
  // 参照できるもの）。輪の中の位置は 1 度だけ検索する（頂点の多い隣でも、辺ごとに輪を走査しない）。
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
  // 輪が既に持つ座標（溶接と同じ格子の鍵）。同じ座標の頂点を 2 つ入れると長さ 0 の辺ができ、確定時の検証で
  // 拒否される（両側の隣が同じ座標に別の id の頂点を持つ形。B291 や、穴の縁を共有頂点にする前（B281）に
  // 穴あけした記録で実際にできる。審査の指摘）。
  const takenKeys = new Set(vertices.map((v) => vertexCoordKey(v.coordinate)));
  /** 辺 a–b の途中に入れる隣の頂点（まだ参照していない座標のもの。同じ座標が重複すれば最初に見つかったもの）。 */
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
      // 並べ方は分割の切り口と同じ 1 本（辺の始まりからの近さ）。[a, b] の間へ差して b を外す。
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
