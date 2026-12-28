// 面の輪が極に触れる角を、記録の上でそろえる 1 本（技術方針 §6.27）。
//
// 極まで届く国境線は、最後の点の経線に沿ってまっすぐ極へ向かう。記録では、極の点を両隣の頂点の真上（真下）に置く。並びの
// 決まりは `world-ring/pole-corner.ts` の `alignedOrder` が持ち、ここは頂点の番号と歴史の錨だけを扱う。
//   - 見るのは、確定で書き換わった歴史の錨の、頂点の並びか座標が変わった輪だけ。ほかの記録は同じ参照のまま返す。
//   - 極の点は、頂点の体の座標を動かさずに、別の番号へ引き替える。1 つの極の点は 3 つ以上の面情報が引いていて、面情報ごとに
//     行き先の経度が違うことがある。体を動かすと、残りの面情報と座標が食い違う。
//   - 同じ場所の極の点は、同じ番号にする。もう記録にある番号を先に使い、無ければ 1 つだけ採番する。隣り合う面情報の境が、
//     極でも共有頂点のままになる。
//   - 極の点を経度の向きへ動かしても、国境は変わらない。動かしたためにそろわなくなった点は、前の頂点へ戻す。
//
// 純粋（I/O・時計・乱数なし）。

import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { effectiveEnd, resolveAt, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, pruneVertexStore, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { foldedCoordinate, storedCoordinate } from '../geo/seam';
import { quantizeCoordinate } from '../geometry/quantize';
import { ringCoordinates } from '../geometry/ring-flaws';
import { asVertexId, stringTupleKey, type FeatureId, type VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { lazyMint } from '../promotion/materialize-over-time';
import { createShape, withRingVertexIds, type Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertex, getVertex, hasVertex, setVertex, setVertices, type Vertex, type VertexStore } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { alignedOrder, isPole, poleCornerProblem, type PoleCornerProblem } from '../world-ring/pole-corner';
import { changedAnchorEntries, type ChangedAnchorEntry } from './changed-anchor-entries';

/** 確定で変わった、極に触れる普通の輪 1 つ。 */
interface PoleRing {
  readonly changed: ChangedAnchorEntry;
  readonly feature: LeafFeature;
  readonly ring: Ring;
  readonly points: readonly WorldCoordinate[];
  /** `alignedOrder` の答え。 */
  readonly order: ReturnType<typeof alignedOrder>;
}

const snapshotAt = (history: FeatureHistory | undefined, time: TimePoint, calendar: Calendar): AnchorSnapshot | undefined => {
  if (history === undefined) return undefined;
  const found = resolveAt(history.series, time, calendar);
  return found.kind === 'present' ? found.entry.anchor.snapshot : undefined;
};

const leafIn = (snapshot: AnchorSnapshot | undefined, id: FeatureId): LeafFeature | undefined => {
  const found = snapshot?.features.find((f) => f.id === id);
  return found?.kind === FEATURE_KIND.Leaf ? found : undefined;
};

/**
 * 編集の前の同じ地物のどれかの歴史の錨に、番号の並びも座標も同じ輪があるか。年は比べない。存続期間を伸ばす編集は、同じ形を
 * 編集の前に存在しなかった年へ写す。
 */
function untouched({ changed, feature, ring }: Pick<PoleRing, 'changed' | 'feature' | 'ring'>): boolean {
  const { vertices } = changed.entry.anchor.snapshot;
  const sameBodies = (old: Ring, prior: AnchorSnapshot): boolean =>
    old.vertexIds.length === ring.vertexIds.length &&
    old.vertexIds.every((id, i) => {
      if (id !== ring.vertexIds[i]) return false;
      const [was, now] = [getVertex(prior.vertices, id), getVertex(vertices, id)];
      return was !== undefined && now !== undefined && vertexCoordKey(was.coordinate) === vertexCoordKey(now.coordinate);
    });
  return changed.priorHistory?.series.entries.some(({ anchor: { snapshot } }) =>
    leafIn(snapshot, feature.id)?.shape.rings.some((old) => sameBodies(old, snapshot))) ?? false;
}

/** 確定で変わった、極に触れる普通の輪のうち、そろっていないもの。世界を一周する輪は極に触れないので見ない。 */
function unalignedRings(before: DomainProject, after: DomainProject): PoleRing[] {
  const out: PoleRing[] = [];
  for (const changed of changedAnchorEntries(before, after)) {
    const { features, vertices } = changed.entry.anchor.snapshot;
    for (const feature of features) {
      if (feature.kind !== FEATURE_KIND.Leaf) continue;
      for (const ring of feature.shape.rings) {
        if (ring.circlingSide !== undefined) continue;
        const touches = ring.vertexIds.some((id) => {
          const vertex = getVertex(vertices, id);
          return vertex !== undefined && isPole(vertex.coordinate);
        });
        const points = touches ? ringCoordinates(ring.vertexIds, vertices) : undefined;
        if (points === undefined) continue;
        const order = alignedOrder(points);
        if (order === 'aligned' || untouched({ changed, feature, ring })) continue;
        out.push({ changed, feature, ring, points, order });
      }
    }
  }
  return out;
}

/** 歴史の錨の断面を `replaced` のものへ替える。替えない系列は同じ参照のまま。 */
function withSnapshots(project: DomainProject, replaced: ReadonlyMap<AnchorEntry, AnchorSnapshot>): DomainProject {
  if (replaced.size === 0) return project;
  const histories = project.histories.map((history) => {
    if (!history.series.entries.some((entry) => replaced.has(entry))) return history;
    const entries = history.series.entries.map((entry) => {
      const snapshot = replaced.get(entry);
      return snapshot === undefined ? entry : withEntrySnapshot(entry, snapshot);
    });
    return { ...history, series: { entries } };
  });
  return { ...project, histories };
}

/**
 * そろっていない輪が、編集の前に、頂点 `i` の代わりに参照していた頂点。頂点の数か並びが変わった輪では、同じ番号の
 * 頂点だけを見る。
 */
function priorVertices({ changed, feature, ring }: PoleRing, calendar: Calendar): readonly (Vertex | undefined)[] {
  const prior = snapshotAt(changed.priorHistory, changed.entry.start, calendar);
  const old = leafIn(prior, feature.id)?.shape.rings.find((r) => r.id === ring.id);
  if (prior === undefined || old === undefined) return [];
  // 頂点の移動は、並びを変えずに番号だけを替える。
  const renamedInPlace = old.vertexIds.length === ring.vertexIds.length && ring.vertexIds.every((id, i) =>
    id === old.vertexIds[i] || (!old.vertexIds.includes(id) && !ring.vertexIds.includes(old.vertexIds[i]!)));
  return ring.vertexIds.map((id, i) => {
    const was = renamedInPlace ? old.vertexIds[i]! : id;
    return old.vertexIds.includes(was) ? getVertex(prior.vertices, was) : undefined;
  });
}

/** そろっていない輪の極の点のうち、この確定で極の上を動いた点を、編集の前の番号と座標へ戻す。 */
function withPolePointsPutBack(
  before: DomainProject,
  after: DomainProject,
  rings: readonly PoleRing[],
  calendar: Calendar,
): DomainProject {
  const back = new Map<VertexId, Vertex>();
  for (const found of rings) {
    priorVertices(found, calendar).forEach((was, i) => {
      const now = found.points[i]!;
      if (was === undefined || !isPole(now) || was.coordinate.lat !== now.lat) return;
      if (vertexCoordKey(was.coordinate) !== vertexCoordKey(now)) back.set(found.ring.vertexIds[i]!, was);
    });
  }
  if (back.size === 0) return after;
  const replaced = new Map<AnchorEntry, AnchorSnapshot>();
  for (const { entry } of changedAnchorEntries(before, after)) {
    const { features, vertices } = entry.anchor.snapshot;
    const held = [...back].filter(([id, was]) => {
      const other = id === was.id ? undefined : getVertex(vertices, was.id);
      return hasVertex(vertices, id) && (other === undefined || vertexCoordKey(other.coordinate) === vertexCoordKey(was.coordinate));
    });
    if (held.length === 0) continue;
    const names = new Map(held.map(([id, was]) => [id, was.id]));
    const renamed = features.map((feature) =>
      feature.kind === FEATURE_KIND.Leaf && feature.shape.rings.some((ring) => ring.vertexIds.some((id) => names.has(id)))
        ? withLeafShape(feature, createShape(feature.shape.rings.map((ring) =>
            withRingVertexIds(ring, ring.vertexIds.map((id) => names.get(id) ?? id)))))
        : feature);
    const placed = setVertices(vertices, held.map(([, was]) => was));
    replaced.set(entry, createAnchorSnapshot(renamed, pruneVertexStore(placed, renamed)));
  }
  return withSnapshots(after, replaced);
}

/** そろえた輪の頂点 1 つ。もとの番号か、置く場所（{@link Slot}）の名前。 */
type PlannedVertex = VertexId | { readonly slot: string };

/** 極の点を置く場所 1 つ。同じ輪が同じ場所を 2 度通る（幅 360 度の両端）ときは、何度目かで分ける。 */
interface Slot {
  readonly coordinate: WorldCoordinate;
  /** この場所を使う記録の、いちばん早い始まりと、いちばん遅い終わり（null はずっと先まで）。 */
  start: TimePoint;
  end: TimePoint | null;
  /** 編集の前の同じ輪が、この場所で引いていた番号。 */
  readonly prior: VertexId[];
  /** この場所を使う輪が、別の点としてもう引いている番号。 */
  readonly taken: Set<VertexId>;
}

/**
 * 場所ごとの頂点の番号を決める。時間が重なるどの記録でも同じ場所に同じ番号があるならその番号を使い、無ければ新規に
 * 採番する。
 */
function vertexIdsOf(
  slots: ReadonlyMap<string, Slot>,
  before: DomainProject,
  after: DomainProject,
  calendar: Calendar,
): Map<string, VertexId> {
  const keys = new Set([...slots.values()].map((slot) => vertexCoordKey(slot.coordinate)));
  const known = new Map<string, Set<VertexId>>();
  const bodies: { readonly entry: AnchorEntry; readonly end: TimePoint | null }[] = [];
  for (const { series } of after.histories) {
    series.entries.forEach((entry, i) => {
      bodies.push({ entry, end: effectiveEnd(series.entries, i, calendar) });
      const { features, vertices } = entry.anchor.snapshot;
      for (const feature of features) {
        if (feature.kind !== FEATURE_KIND.Leaf) continue;
        for (const id of feature.shape.rings.flatMap((ring) => ring.vertexIds)) {
          const vertex = getVertex(vertices, id);
          if (vertex === undefined || !isPole(vertex.coordinate)) continue;
          const key = vertexCoordKey(vertex.coordinate);
          if (!keys.has(key)) continue;
          const ids = known.get(key);
          if (ids === undefined) known.set(key, new Set([id]));
          else ids.add(id);
        }
      }
    });
  }
  const overlaps = (slot: Slot, start: TimePoint, end: TimePoint | null): boolean =>
    (slot.end === null || compare(start, slot.end, calendar) < 0) && (end === null || compare(slot.start, end, calendar) < 0);
  const mint = lazyMint(after, new Set(before.histories.flatMap((h) =>
    h.series.entries.flatMap((entry) => [...entry.anchor.snapshot.vertices.byId.keys()]))));
  const chosen = new Map<string, VertexId>();
  const used = new Set<VertexId>();
  for (const [name, slot] of slots) {
    const key = vertexCoordKey(slot.coordinate);
    const usable = (id: VertexId): boolean =>
      !slot.taken.has(id) &&
      !used.has(id) &&
      bodies.every(({ entry, end }) => {
        const body = getVertex(entry.anchor.snapshot.vertices, id);
        return body === undefined || vertexCoordKey(body.coordinate) === key || !overlaps(slot, entry.start, end);
      });
    const id = [...slot.prior, ...(known.get(key) ?? [])].find(usable) ?? asVertexId(mint('v'));
    used.add(id);
    chosen.set(name, id);
  }
  return chosen;
}

/**
 * `before` から `after` で書き換わった記録の、極に触れる角をそろえる。そろえる輪が無ければ `after` をそのまま返す。
 * 読めない輪（{@link alignedOrder} が undefined）は触らない。その輪は {@link unalignedPoleRings} で数える。
 * 読み込みでは、記録の無い `before` を渡して全部の記録をそろえる。
 */
export function alignPoleCorners(before: DomainProject, after: DomainProject, calendar: Calendar): DomainProject {
  const first = unalignedRings(before, after);
  if (first.length === 0) return after;
  const base = withPolePointsPutBack(before, after, first, calendar);
  const rings = base === after ? first : unalignedRings(before, base);

  const slots = new Map<string, Slot>();
  const planned = new Map<AnchorEntry, Map<Ring, PlannedVertex[]>>();
  for (const { changed, feature, ring, order } of rings) {
    if (order === undefined || order === 'aligned') continue;
    const { entry, history, priorHistory } = changed;
    const end = effectiveEnd(history.series.entries, history.series.entries.indexOf(entry), calendar);
    const priorSnapshot = snapshotAt(priorHistory, entry.start, calendar);
    const priorIds = leafIn(priorSnapshot, feature.id)?.shape.rings.flatMap((r) => r.vertexIds) ?? [];
    const kept = order.flatMap((point) => (typeof point === 'number' ? [ring.vertexIds[point]!] : []));
    const times = new Map<string, number>();
    const ids = order.map((point): PlannedVertex => {
      if (typeof point === 'number') return ring.vertexIds[point]!;
      const coordinate = storedCoordinate(point);
      const key = vertexCoordKey(coordinate);
      const nth = times.get(key) ?? 0;
      times.set(key, nth + 1);
      const name = `${key}#${String(nth)}`;
      let slot = slots.get(name);
      if (slot === undefined) slots.set(name, (slot = { coordinate, start: entry.start, end, prior: [], taken: new Set() }));
      if (compare(entry.start, slot.start, calendar) < 0) slot.start = entry.start;
      if (slot.end !== null && (end === null || compare(end, slot.end, calendar) > 0)) slot.end = end;
      for (const id of kept) slot.taken.add(id);
      for (const id of priorIds) {
        const was = getVertex(priorSnapshot!.vertices, id);
        if (was !== undefined && vertexCoordKey(was.coordinate) === key) slot.prior.push(id);
      }
      return { slot: name };
    });
    const ofEntry = planned.get(entry);
    if (ofEntry === undefined) planned.set(entry, new Map([[ring, ids]]));
    else ofEntry.set(ring, ids);
  }
  const chosen = slots.size === 0 ? new Map<string, VertexId>() : vertexIdsOf(slots, before, base, calendar);

  const replaced = new Map<AnchorEntry, AnchorSnapshot>();
  for (const [entry, ofEntry] of planned) {
    const snapshot = entry.anchor.snapshot;
    let vertices = snapshot.vertices;
    const written = (ids: readonly PlannedVertex[]): VertexId[] =>
      ids.map((id) => {
        if (typeof id === 'string') return id;
        const placed = chosen.get(id.slot)!;
        vertices = setVertex(vertices, createVertex(placed, slots.get(id.slot)!.coordinate));
        return placed;
      });
    const features = snapshot.features.map((feature) => {
      if (feature.kind !== FEATURE_KIND.Leaf || !feature.shape.rings.some((ring) => ofEntry.has(ring))) return feature;
      return withLeafShape(feature, createShape(feature.shape.rings.map((ring) => {
        const ids = ofEntry.get(ring);
        return ids === undefined ? ring : withRingVertexIds(ring, written(ids));
      })));
    });
    replaced.set(entry, createAnchorSnapshot(features, pruneVertexStore(vertices, features)));
  }
  return withSnapshots(base, replaced);
}

/**
 * `before` から `after` で書き換わった記録に残っている、そろっていない輪を持つ面情報と、その年と、読めない
 * 理由。
 */
export function unalignedPoleRings(
  before: DomainProject,
  after: DomainProject,
): readonly { readonly feature: LeafFeature; readonly at: TimePoint; readonly problem: PoleCornerProblem }[] {
  return unalignedRings(before, after).flatMap(({ feature, changed, points }) => {
    const problem = poleCornerProblem(points);
    return problem === null ? [] : [{ feature, at: changed.entry.start, problem }];
  });
}

/**
 * 頂点を動かしている途中の形 `feature`（座標は `vertices`）を、確定と同じ決まりでそろえる。`before` は動かす前の座標。
 * 極に触れない輪と、もうそろっている輪だけなら、渡されたものをそのまま返す。読めない輪は触らない。新しく置く極の点は、
 * 使われなくなった極の頂点の番号を先に使い、足りない分だけ、描画の中だけで使う番号にする。
 */
export function alignedPreview(
  feature: Feature,
  vertices: VertexStore,
  before: VertexStore,
): { readonly feature: Feature; readonly vertices: VertexStore } {
  if (feature.kind !== FEATURE_KIND.Leaf) return { feature, vertices };
  const placed: Vertex[] = [];
  const rings = feature.shape.rings.map((ring): Ring => {
    const { vertexIds } = ring;
    if (ring.circlingSide !== undefined) return ring;
    const drawn = ringCoordinates(vertexIds, vertices)?.map(quantizeCoordinate);
    if (drawn === undefined || !drawn.some(isPole) || alignedOrder(drawn) === 'aligned') return ring;
    // 極の上を動いた点は、確定と同じく前の座標で読む。
    const points = drawn.map((now, i) => {
      const was = isPole(now) ? getVertex(before, vertexIds[i]!)?.coordinate : undefined;
      return was?.lat === now.lat ? was : now;
    });
    points.forEach((point, i) => {
      if (point !== drawn[i]) placed.push(createVertex(vertexIds[i]!, point));
    });
    const order = alignedOrder(points);
    if (order === undefined || order === 'aligned') return ring;
    const kept = new Set(order);
    const spare = vertexIds.filter((id, i) =>
      !kept.has(i) && feature.shape.rings.every((other) => other === ring || !other.vertexIds.includes(id)));
    return withRingVertexIds(ring, order.map((point, i) => {
      if (typeof point === 'number') return vertexIds[point]!;
      const id = spare.shift() ?? asVertexId(stringTupleKey([ring.id, String(i)]));
      placed.push(createVertex(id, foldedCoordinate(point)));
      return id;
    }));
  });
  return placed.length === 0
    ? { feature, vertices }
    : { feature: withLeafShape(feature, createShape(rings)), vertices: setVertices(vertices, placed) };
}
