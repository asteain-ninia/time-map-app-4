// B324 の C-2 — 重なりの競合解決の削りで、削る面が引かなくなった頂点を、直轄領からも落とす。
//
// 面の中に 2 人目を描くと、追加の後始末（`editing/settle-after-add.ts` の `carveDirectDomains`）は、競合解決より先に、
// 削られる前の 2 人目で直轄領を削る。2 人目の角が 1 人目の辺の上に乗っていると、その角は直轄領の切り欠きの辺に入る
// （削りの戻す点。直轄領は下位領域の境の頂点を id で引く。B192）。そのあと競合解決が 2 人目を削ると、2 人目はその角を
// 引かなくなるが、直轄領は削り直さないので、角は直轄領だけが引く一直線上の頂点として 1 人目の辺の途中に残る（T 字）。
// 1 人目の角を後の年に動かすと、1 人目の辺はまっすぐ動き、直轄領の辺はその頂点で折れたまま残るので、上位領域の中に
// 重なりか隙間ができた。逆の向き（2 人目を残して 1 人目を削る）でも、1 人目の元の角が同じく残る。
//
// 落とすのは、次を全部満たす頂点だけ（落としても直轄領の形は変わらない）。
//   1. その年の削りの前は削る面が引いていて、削った後は引かない。上位領域の元の輪から受け継いだ一直線上の頂点
//      （上位領域が集約地物になった後は直轄領だけが引く）を落とさないための条件。
//   2. 直轄領の、その年に効いている歴史の錨の輪で、前後の頂点を結ぶ辺の途中に乗る（一直線上）。
//   3. 優先した面の、その年の輪の辺の途中に乗る（T 字になっている）。
//   4. その歴史の錨が効く間、直轄領のほかにどの地物も引かない。削りが重なりの終わる年で止まり、その後の年に削る面が
//      元の形でまた引く形では、直轄領の錨をその年で割り、前の片からだけ落とす（割らずに錨ごと落とすと、その年から
//      元の形の面の角が直轄領に無くなり、T 字になる）。割るのは落とす片に接する端だけ。
//
// 削り直す案（削った後の面で直轄領の削りをやり直す）は採らない。削った後の面は、もう直轄領と重ならないので削りが
// 何もしない。追加の前の状態から削り直すには、後始末を競合解決の後へ回す必要があり、重なりの検出が整えた後の状態を
// 見る作り（B39）とぶつかる。逆の向きの 1 人目の元の角は、2 人目を足す前から直轄領が引いているので、削り直しでも残る。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import type { AnchorEntry } from '../anchor-series';
import { resolveAt } from '../anchor-series';
import {
  FEATURE_KIND,
  createLeafFeature,
  commonOptionalOf,
  isDirectDomainLeaf,
  pruneVertexStore,
  referencedVertexIds,
  type Feature,
  type LeafFeature,
} from '../feature';
import type { FeatureId, VertexId } from '../ids';
import { liesMidEdge } from '../knife/split-geometry';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createShape, type Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex } from '../vertex';

import { effectiveStateAt, entryEffectiveEnd, splitHistoryAt } from './materialize-over-time';
import { midEdgeIndexOnRing } from './mid-edge-contact';

/**
 * `time` の年の削りで、削る面 `adjustId` が引かなくなった頂点を、直轄領の歴史の錨から落とす（上の注記の 1〜4）。
 * 見るのは、削った面のその年の歴史の錨が効く区間に効く、直轄領の歴史の錨。直轄領の歴史の錨がその区間の外まで
 * 続き、落とすものがあるなら、区間の端で割る（帳簿の割り方で、どの年の形も変えない）。`before` は削る前、`after` は
 * 削った後の状態。何も落ちなければ `after` をそのまま返す。純粋。
 */
export function dropReleasedDirectDomainVertices(
  before: DomainProject,
  after: DomainProject,
  adjustId: FeatureId,
  priorityId: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): DomainProject {
  const adjustBefore = effectiveStateAt(before, time, calendar).features.find((f) => f.id === adjustId);
  if (adjustBefore === undefined) return after;
  const { features } = effectiveStateAt(after, time, calendar);
  const adjustAfter = features.find((f) => f.id === adjustId);
  const still = new Set<VertexId>(adjustAfter === undefined ? [] : referencedVertexIds(adjustAfter));
  const released = new Set(referencedVertexIds(adjustBefore).filter((id) => !still.has(id)));
  if (released.size === 0) return after;
  const span = { start: time, end: entryEndOf(after.histories, adjustId, time, calendar) };
  const context: DropContext = { released, priorityId, calendar };

  let project = after;
  for (const dd of features) {
    if (dd.kind !== FEATURE_KIND.Leaf || !isDirectDomainLeaf(dd)) continue;
    const index = project.histories.findIndex((h) => {
      const r = resolveAt(h.series, time, calendar);
      return r.kind === 'present' && r.entry.anchor.snapshot.features.some((f) => f.id === dd.id);
    });
    if (index < 0) continue;
    const history = dropFrom(project, project.histories[index]!, dd.id, span, context);
    if (history !== project.histories[index]) {
      project = { ...project, histories: project.histories.map((h, i) => (i === index ? history : h)) };
    }
  }
  return project;
}

/** 区間（始まりは含み、終わりは含まない。終わりが null なら終わらない）。 */
interface Span {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
}

/** 直轄領 1 つを見る間、変わらない入力。 */
interface DropContext {
  readonly released: ReadonlySet<VertexId>;
  readonly priorityId: FeatureId;
  readonly calendar: Calendar;
}

/** `featureId` の、`time` に効いている歴史の錨が効く終わり。 */
function entryEndOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  for (const h of histories) {
    const r = resolveAt(h.series, time, calendar);
    if (r.kind !== 'present' || !r.entry.anchor.snapshot.features.some((f) => f.id === featureId)) continue;
    return entryEffectiveEnd(h.series.entries, h.series.entries.indexOf(r.entry), calendar);
  }
  return null;
}

/**
 * 直轄領 `ddId` を持つ歴史 `history` の、区間 `span` に効く錨から落とせる頂点を落とした歴史。何も落ちなければ
 * `history` をそのまま返す。試しに区間の端で割って落とし、落とした錨に接する端でだけ本当に割る（落とさない錨どうしを
 * 割ると、中身の同じ錨が増える）。
 */
function dropFrom(
  project: DomainProject,
  history: FeatureHistory,
  ddId: FeatureId,
  span: Span,
  context: DropContext,
): FeatureHistory {
  const { calendar } = context;
  const ends = span.end === null ? [span.start] : [span.start, span.end];
  const original = new Set(history.series.entries.map((e) => e.start));
  const isOriginalStart = (t: TimePoint) => [...original].some((s) => compare(s, t, calendar) === 0);
  const within = (t: TimePoint) =>
    compare(span.start, t, calendar) <= 0 && (span.end === null || compare(t, span.end, calendar) < 0);
  const dropAll = (h: FeatureHistory): { readonly entries: AnchorEntry[]; readonly dropped: boolean[] } => {
    const entries = h.series.entries;
    const dropped: boolean[] = [];
    const out = entries.map((entry, i) => {
      const next = within(entry.start)
        ? dropInEntry(project, entry, { start: entry.start, end: entryEffectiveEnd(entries, i, calendar) }, ddId, context)
        : undefined;
      dropped.push(next !== undefined);
      return next ?? entry;
    });
    return { entries: out, dropped };
  };

  const trial = splitHistoryAt(history, ends, calendar);
  const tried = dropAll(trial);
  if (!tried.dropped.some(Boolean)) return history;
  // 割るのは、割った片のうち落とした片の端だけ。
  const starts = trial.series.entries.map((e) => e.start);
  const needed = ends.filter((t) => {
    if (isOriginalStart(t)) return false;
    const i = starts.findIndex((s) => compare(s, t, calendar) === 0);
    return i >= 0 && (tried.dropped[i] === true || tried.dropped[i - 1] === true);
  });
  const final = needed.length === ends.length ? trial : splitHistoryAt(history, needed, calendar);
  const done = final === trial ? tried : dropAll(final);
  return { featureId: history.featureId, series: { entries: done.entries } };
}

/**
 * 直轄領の歴史の錨 `entry`（効く区間は `span`）から、落とせる頂点を落とした錨。何も落ちなければ undefined。
 */
function dropInEntry(
  project: DomainProject,
  entry: AnchorEntry,
  span: Span,
  ddId: FeatureId,
  context: DropContext,
): AnchorEntry | undefined {
  const { released, priorityId, calendar } = context;
  const snapshot = entry.anchor.snapshot;
  const dd = snapshot.features.find((f) => f.id === ddId);
  if (dd === undefined || dd.kind !== FEATURE_KIND.Leaf) return undefined;
  const cited = new Set(dd.shape.rings.flatMap((ring) => ring.vertexIds).filter((id) => released.has(id)));
  if (cited.size === 0) return undefined;
  // 3: 優先した面の、その年の輪の辺の途中に乗る。
  const { features, store } = effectiveStateAt(project, entry.start, calendar);
  const priority = features.find((f): f is LeafFeature => f.id === priorityId && f.kind === FEATURE_KIND.Leaf);
  if (priority === undefined) return undefined;
  const ownStore = snapshot.vertices;
  const bodyOf = (id: VertexId): Vertex | undefined => getVertex(ownStore, id) ?? getVertex(store, id);
  const candidates = new Set<VertexId>();
  for (const id of cited) {
    const p = bodyOf(id)?.coordinate;
    if (p === undefined) continue;
    if (priority.shape.rings.some((ring) => midEdgeIndexOnRing(p, ring, store) >= 0)) candidates.add(id);
  }
  if (candidates.size === 0) return undefined;
  // 4: その錨が効く間に、直轄領のほかの地物が引く頂点は落とさない。
  for (const id of citedElsewhereDuring(project.histories, ddId, candidates, span, calendar)) candidates.delete(id);
  if (candidates.size === 0) return undefined;
  // 2: 直轄領の輪で一直線上にある。
  let dropped = false;
  const rings = dd.shape.rings.map((ring): Ring => {
    const kept = dropCollinear(ring.vertexIds, candidates, bodyOf);
    if (kept.length === ring.vertexIds.length) return ring;
    dropped = true;
    return { ...ring, vertexIds: kept };
  });
  if (!dropped) return undefined;
  const nextFeatures = snapshot.features.map(
    (f): Feature =>
      f.id === ddId && f.kind === FEATURE_KIND.Leaf
        ? createLeafFeature(f.id, f.attributes, f.color, createShape(rings), commonOptionalOf(f))
        : f,
  );
  return {
    anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(nextFeatures, pruneVertexStore(ownStore, nextFeatures))),
    start: entry.start,
    end: entry.end,
  };
}

/**
 * 輪の頂点の並びから、`candidates` のうち前後の頂点を結ぶ辺の途中に乗るものを落とす（1 つ落とすたびに、残った
 * 前後で見直す）。輪は 3 頂点より少なくしない。
 */
function dropCollinear(
  ids: readonly VertexId[],
  candidates: ReadonlySet<VertexId>,
  bodyOf: (id: VertexId) => Vertex | undefined,
): readonly VertexId[] {
  const kept = [...ids];
  for (let i = 0; i < kept.length && kept.length > 3; ) {
    const id = kept[i]!;
    const p = candidates.has(id) ? bodyOf(id)?.coordinate : undefined;
    const a = bodyOf(kept[(i - 1 + kept.length) % kept.length]!)?.coordinate;
    const b = bodyOf(kept[(i + 1) % kept.length]!)?.coordinate;
    if (p !== undefined && a !== undefined && b !== undefined && liesMidEdge(p, a, b)) {
      kept.splice(i, 1);
      continue;
    }
    i += 1;
  }
  return kept;
}

/** 区間 `span` に効く歴史の錨のどれかで、`ddId` のほかの地物が引く `ids` の頂点。 */
function citedElsewhereDuring(
  histories: readonly FeatureHistory[],
  ddId: FeatureId,
  ids: ReadonlySet<VertexId>,
  span: { readonly start: TimePoint; readonly end: TimePoint | null },
  calendar: Calendar,
): Set<VertexId> {
  const out = new Set<VertexId>();
  for (const history of histories) {
    const entries = history.series.entries;
    entries.forEach((entry, i) => {
      if (span.end !== null && compare(entry.start, span.end, calendar) >= 0) return;
      const end = entryEffectiveEnd(entries, i, calendar);
      if (end !== null && compare(end, span.start, calendar) <= 0) return;
      for (const f of entry.anchor.snapshot.features) {
        if (f.id === ddId || f.kind !== FEATURE_KIND.Leaf) continue;
        for (const ring of f.shape.rings) for (const id of ring.vertexIds) if (ids.has(id)) out.add(id);
      }
    });
  }
  return out;
}
