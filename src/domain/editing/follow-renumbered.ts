// 確定で面情報に入った頂点と同じ位置を、より新しい年に隣が別の番号の頂点で持つなら、その年から隣の頂点を使う（要件定義書
// §4.7 の原則 9）。頂点を動かして戻すと番号が替わるので、同じ角でも、年によって番号が違う記録がある。
//
// 番号を替えるのは、この確定でその位置に入った頂点だけ。前からその位置に別々にある頂点どうしは、つなぎ直さない（FR-33）。
// 形は変わらない。純粋。

import { createAnchorSnapshot } from '../anchor';
import type { TimeInterval } from '../affiliation/series-intervals';
import { effectiveEnd, resolveAt, withEntrySnapshot } from '../anchor-series';
import { FEATURE_KIND, referencedVertexIds, type LeafFeature } from '../feature';
import { samePointKey } from '../geo/seam';
import type { VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { SnapMark } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex } from '../vertex';
import { remapVertexStore } from './anchor-write';
import { BoxBuilder, nearRegion } from './rewrite-breaks';
import { movementTimes, placementsOf, splitAt, type ExistsDuring, type Placement } from './share-on-borders';
import { collapsesOnRepoint } from './shape-neutral-vertex';
import { repointThroughRemap } from './vertex-repoint';

/** 頂点の番号が替わる年と、その年からの頂点。 */
interface Renumbered { readonly from: TimePoint; readonly body: Vertex }

/**
 * 頂点 `ids` のうち、`before` から `after` への確定で面情報に入ったものを、`at` より新しい年に同じ位置の頂点へ替える。
 *
 * 替えるのは、`before` からその頂点を持つ隣が居らず、同じ位置に別の番号の頂点が 1 つだけある年から。替える年で歴史の錨を
 * 分ける。替えた頂点が別の位置へ動く年からは元の番号に戻す。次の頂点には替えない。
 * - `at` の年に、または今の頂点を持つ隣が居る年に、別の頂点として同じ位置にあるもの（番号が替わったのではなく、別々の頂点）。
 * - 同じ輪が既に引いているもの（FR-32）。
 */
export function followRenumbered(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  ids: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
  exists: ExistsDuring,
  marks: readonly SnapMark[] = [],
): readonly FeatureHistory[] {
  if (ids.size === 0) return after;
  const old = new Map(before.map((h) => [h.featureId, h] as const));
  const sites = after.map((history) => (old.get(history.featureId) === history ? [] : enteredIn(history, old.get(history.featureId), ids, at, calendar)));
  const entered = new Map<string, Entered>();
  for (const site of sites.flat()) {
    for (const [id, { body, was }] of site.entered) {
      const known = entered.get(placeKey(body));
      const holder = { id, face: site.face, was, spans: exists(site.face, site.start, site.end) };
      if (known === undefined) entered.set(placeKey(body), { body, since: site.start, holders: [holder] });
      else entered.set(placeKey(body), {
        body: known.body, since: compare(site.start, known.since, calendar) < 0 ? site.start : known.since, holders: [...known.holders, holder],
      });
    }
  }
  if (entered.size === 0) return after;
  const plans = renumberedOver(before, after, entered, at, calendar, exists, marks);
  if (plans.size === 0) return after;
  return after.map((history, h) => sites[h]!.reduce((work, site) => rewritten(work, site, plans, calendar, exists), history));
}

/** 頂点と、その位置の鍵。同じ頂点が年によって別の位置にあるので、位置ごとに分けて調べる。 */
const placeKey = ({ id, coordinate }: Vertex): string => `${id}|${samePointKey(coordinate)}`;

/** この確定で頂点が入った面情報と、その期間。`was` は、同じ面情報が確定の前に、その位置に持っていた別の頂点。 */
interface Holder { readonly id: VertexId; readonly face: LeafFeature; readonly was: ReadonlySet<VertexId>; readonly spans: readonly TimeInterval[] }

/** この確定で面情報に入った頂点と、その位置に入った最初の年と、入った面情報の全部。 */
interface Entered { readonly body: Vertex; readonly since: TimePoint; readonly holders: readonly Holder[] }

/**
 * この確定で入った頂点を、同じ位置の頂点 `to` に置き換えられない面情報か。以前から別々の頂点だった角（FR-33）と、同じ
 * 輪が既に参照している頂点（FR-32）が該当する。
 */
const refuses = ({ id, face, was }: Holder, to: VertexId): boolean => (was.size > 0 && !was.has(to)) || collapsesOnRepoint(face, id, to);

/** 歴史の錨 1 つの面情報 1 つに、この確定で入った頂点と、その体。 */
interface Site {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly face: LeafFeature;
  readonly entered: ReadonlyMap<VertexId, { readonly body: Vertex; readonly was: ReadonlySet<VertexId> }>;
}

/** 履歴 `history` の `at` の年からの歴史の錨で、`old` が同じ年に同じ位置に持たなかった、`ids` の頂点。 */
function enteredIn(history: FeatureHistory, old: FeatureHistory | undefined, ids: ReadonlySet<VertexId>, at: TimePoint, calendar: Calendar): Site[] {
  const { entries } = history.series;
  return entries.flatMap(({ start, anchor: { snapshot } }, e) => {
    if (compare(start, at, calendar) < 0) return [];
    const was = old === undefined ? undefined : resolveAt(old.series, start, calendar);
    return snapshot.features.flatMap((face) => {
      if (face.kind !== FEATURE_KIND.Leaf) return [];
      const mine = referencedVertexIds(face).filter((id) => ids.has(id));
      if (mine.length === 0) return [];
      const stood = new Map<string, Set<VertexId>>();
      if (was?.kind === 'present') {
        const { features, vertices } = was.entry.anchor.snapshot;
        for (const f of features) {
          if (f.id !== face.id) continue;
          for (const id of referencedVertexIds(f)) {
            const body = getVertex(vertices, id);
            if (body === undefined) continue;
            const spot = samePointKey(body.coordinate);
            stood.set(spot, (stood.get(spot) ?? new Set()).add(id));
          }
        }
      }
      const entered = new Map(mine.flatMap((id) => {
        const body = getVertex(snapshot.vertices, id);
        const was = body === undefined ? undefined : stood.get(samePointKey(body.coordinate)) ?? new Set<VertexId>();
        return body === undefined || was === undefined || was.has(id) ? [] : [[id, { body, was }] as const];
      }));
      return entered.size === 0 ? [] : [{ start, end: effectiveEnd(entries, e, calendar), face, entered }];
    });
  });
}

/** `entered` の頂点と位置（{@link placeKey}）ごとの、番号が替わる年の並び（替わらないものは入らない）。 */
function renumberedOver(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  entered: ReadonlyMap<string, Entered>,
  at: TimePoint,
  calendar: Calendar,
  exists: ExistsDuring,
  marks: readonly SnapMark[],
): ReadonlyMap<string, readonly Renumbered[]> {
  const region = new BoxBuilder();
  for (const { body } of entered.values()) region.add(body.coordinate);
  const box = region.box();
  const spots = new Set([...entered.values()].map(({ body: v }) => samePointKey(v.coordinate)));
  // 位置の鍵は作るのに時間がかかるので、緯度で先にふるう。
  const latOf = (lat: number): number => Math.round(lat * 1e6);
  const lats = new Set([...entered.values()].flatMap(({ body: v }) => [-1, 0, 1].map((d) => latOf(v.coordinate.lat) + d)));
  const beside = new Map<string, Set<VertexId>>();
  for (const history of after) {
    if (!nearRegion(history, box)) continue;
    for (const { anchor } of history.series.entries) {
      for (const { id, coordinate } of anchor.snapshot.vertices.byId.values()) {
        if (!lats.has(latOf(coordinate.lat))) continue;
        const spot = samePointKey(coordinate);
        if (spots.has(spot)) beside.set(spot, (beside.get(spot) ?? new Set()).add(id));
      }
    }
  }
  const others = new Set([...beside.values()].filter((ids) => ids.size > 1).flatMap((ids) => [...ids]));
  const out = new Map<string, readonly Renumbered[]>();
  if (others.size === 0) return out;
  const placements = placementsOf(after, others, at, calendar, exists);
  const changes = movementTimes(after, placements, marks, at, calendar);
  const kept = placementsOf(before, new Set([...entered.values()].flatMap(({ body: { id } }) => (others.has(id) ? [id] : []))), at, calendar, exists);
  const until = (p: TimeInterval, t: TimePoint): boolean => p.end === null || compare(t, p.end, calendar) < 0;
  const covers = (p: TimeInterval, t: TimePoint): boolean => compare(p.start, t, calendar) <= 0 && until(p, t);
  for (const [place, { body: own, since, holders: entering }] of entered) {
    const { id } = own;
    const spot = samePointKey(own.coordinate);
    const here = (p: Placement): boolean => samePointKey(p.body.coordinate) === spot;
    // 置き換える前の頂点は、以前からその頂点を持つ隣だけを数える。この確定で入れた面情報は、
    // すべてまとめて置き換わる。
    const holders = [...(beside.get(spot) ?? [])].map((v) => ({
      id: v,
      list: ((v === id ? kept : placements).get(v) ?? []).filter((p) => p.faces.length > 0 && here(p)),
    }));
    // 頂点が `at` の年より新しい年に初めて入ったなら（重なりの解決で `at` の年の角が削られたとき）、`at` の年の隣とは
    // 別の頂点だったことはない。
    const apart = new Set(holders.filter((x) => x.id !== id && compare(since, at, calendar) <= 0 && x.list.some((p) => covers(p, at))).map((x) => x.id));
    if (holders.every((x) => x.id === id || x.list.length === 0 || apart.has(x.id))) continue;
    const steps: Renumbered[] = [];
    let now = own;
    let stop: TimePoint | null = null;
    const moves = holders.flatMap((x) => changes.get(x.id) ?? []);
    const times = sortUniqueTimes([since, ...moves, ...[...holders.flatMap(({ list }) => list), ...entering.flatMap(({ spans }) => spans)].flatMap((p) => [p.start, ...(p.end === null ? [] : [p.end])])], calendar);
    for (const t of times) {
      if (compare(t, at, calendar) <= 0 || compare(t, since, calendar) < 0) continue;
      const held = holders.filter(({ list }) => list.some((p) => covers(p, t)));
      if (held.some((x) => x.id === now.id)) for (const x of held) if (x.id !== now.id) apart.add(x.id);
      const only = held.length === 1 && !apart.has(held[0]!.id) ? held[0]! : undefined;
      const retained = stop !== null && compare(t, stop, calendar) >= 0 ? own : now;
      let next = only === undefined ? retained : only.id === id ? own : only.list.find((p) => covers(p, t))!.body;
      // この確定で同じ頂点になった面は、全部一緒に替える。替えられない面が 1 つでもある年は、どれも替えない。
      if (next.id !== id && entering.some((x) => x.spans.some((p) => covers(p, t)) && refuses(x, next.id))) {
        next = own;
        for (const x of held) if (x.id !== id) apart.add(x.id);
      }
      if (next.id === now.id) continue;
      now = next;
      stop = now === own ? null : changes.get(now.id)?.find((year) => compare(year, t, calendar) > 0) ?? null;
      steps.push({ from: t, body: now });
    }
    if (steps.length > 0) out.set(place, steps);
  }
  return out;
}

/** 履歴 `history` の歴史の錨 1 つの面情報 1 つ（`site`）の頂点の番号を替える。替わる年で歴史の錨を分ける。 */
function rewritten(
  history: FeatureHistory,
  { start, end, face, entered }: Site,
  plans: ReadonlyMap<string, readonly Renumbered[]>,
  calendar: Calendar,
  exists: ExistsDuring,
): FeatureHistory {
  const mine = [...entered].flatMap(([id, { body }]) => {
    const steps = plans.get(placeKey(body));
    return steps === undefined ? [] : [[id, steps] as const];
  });
  if (mine.length === 0) return history;
  const before = (t: TimePoint, limit: TimePoint | null): boolean => limit === null || compare(t, limit, calendar) < 0;
  const changes = mine.flatMap(([, steps]) => steps.map((s) => s.from)).filter((t) => before(start, t) && before(t, end));
  const times = [start, ...sortUniqueTimes(changes, calendar)];
  const spans: { readonly from: TimePoint; readonly bodies: ReadonlyMap<VertexId, Vertex> }[] = [];
  for (const [i, t] of times.entries()) {
    // 地物が存在しない年では替えず、歴史の錨も分けない。区間の途中から存在するなら、存在し始める年から替える。
    const from = exists(face, t, times[i + 1] ?? end)[0]?.start;
    if (spans.length === 0 && (from === undefined || before(start, from))) spans.push({ from: start, bodies: new Map() });
    if (from === undefined) continue;
    const bodies = new Map<VertexId, Vertex>();
    const taken = new Set<VertexId>();
    for (const [id, steps] of mine) {
      const body = steps.filter((s) => !before(t, s.from)).at(-1)?.body;
      if (body === undefined || body.id === id || taken.has(body.id) || collapsesOnRepoint(face, id, body.id)) continue;
      bodies.set(id, body);
      taken.add(body.id);
    }
    const last = spans.at(-1)?.bodies;
    if (last?.size === bodies.size && [...bodies].every(([id, body]) => last.get(id)?.id === body.id)) continue;
    spans.push({ from, bodies });
  }
  if (spans.every(({ bodies }) => bodies.size === 0)) return history;
  const parted = spans.slice(1).reduce((h, { from }) => splitAt(h, from, calendar), history);
  const entries = parted.series.entries.map((entry) => {
    if (before(entry.start, start) || !before(entry.start, end)) return entry;
    const bodies = spans.filter(({ from }) => !before(entry.start, from)).at(-1)!.bodies;
    if (bodies.size === 0) return entry;
    const remap = new Map([...bodies].map(([id, body]) => [id, body.id] as const));
    const { features: old, vertices } = entry.anchor.snapshot;
    const features = old.map((f) => (f.id === face.id ? repointThroughRemap(f, remap) : f));
    return withEntrySnapshot(entry, createAnchorSnapshot(features, remapVertexStore(vertices, [...bodies.values()], features)));
  });
  return { featureId: history.featureId, series: { entries } };
}
