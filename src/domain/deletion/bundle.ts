// 全部の年からの削除を、記録の上で組み立てる。
//
// 下位領域を全て失った上位領域の記録は、年ごとには切らない。その年に存在しないことは読む側が決める
// （`hierarchy/existence.ts`）。切ると、後で下位領域が戻っても上位領域が戻らない。
// どの年にも存在しなくなったものだけを、記録ごと消す。
//
// 削除の判定（`eligibility.ts`）は、削除の後の記録を、歴史の錨の開始ごとに、その時点に存在する
// 地物にまとめて（{@link existingSlicesAtStarts}）調べる。

import { createAnchorSnapshot } from '../anchor';
import { createSeriesResolver, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import {
  cutDirectDomainWithin, cutDormantDirectDomainRecords, cutOwnedSeries, directDomainIntervalsOf,
  releaseDirectDomainWithin,
} from '../affiliation/direct-domain-records';
import { featurePresence, intersectIntervals, subtractIntervals } from '../affiliation/series-intervals';
import { dropVacatedAggregates, withAncestors } from '../affiliation/vacated-aggregates';
import { scrubFeatureReferences, scrubReferencesToVanished } from '../affiliation/vanished-references';
import { pruneVertexStore, referencedVertexIds, type Feature } from '../feature';
import type { DomainId, FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import {
  endedWithParentIntervals,
  existenceIndexOf,
  existenceIntervals,
  existingSlice,
  firstOwnerHistories,
  hasEndWithChildren,
  isDissolvedAt,
  isEndedWithParentAt,
  sliceVertexStore,
  type SliceEntry,
} from '../hierarchy/existence';
import type { Calendar } from '../time/calendar';
import { normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { VertexStore } from '../vertex';

/** 歴史の錨の始まりの時刻 1 つの、その時刻に存在する地物の束。 */
export interface StartSlice {
  /** その時点に存在する地物。系列の順に並べ、同じ地物の系列が 2 本あれば先の 1 本だけを使う。 */
  readonly features: readonly Feature[];
  /** その時刻の記録には載っているが、存在しない地物の id（無ければ空）。 */
  readonly absentIds: ReadonlySet<FeatureId>;
  /** 同じ順に重ねた頂点の表（後の系列を優先する。画面と同じ）。初めて呼ばれたときに作る。 */
  readonly vertices: () => VertexStore;
}

function timeKey(t: TimePoint): string {
  return JSON.stringify(t);
}

const NONE_ABSENT: ReadonlySet<FeatureId> = new Set();

/**
 * 歴史の錨の開始の時点ごとに、その時点に存在する地物をまとめる。
 *
 * - 存在するかは `existingSlice` で決める。同じ地物の系列が 2 本ある記録は、修復で先の
 *   1 本だけが残るので、先のものだけを使う。
 * - 頂点の表は形の検査だけが使うので、必要になったときに作る。
 * - 歴史の錨は `resolveAt` と同じ規則で引くが、開始の正規化は系列ごとに 1 度だけにする。
 *   毎回行うと重い。
 */
export function existingSlicesAtStarts(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): readonly StartSlice[] {
  const first = firstOwnerHistories(histories);
  const resolvers = first.map((h) => createSeriesResolver(h.series, calendar));
  const seen = new Set<string>();
  const slices: StartSlice[] = [];
  for (const history of first) {
    for (const { start } of history.series.entries) {
      const key = timeKey(start);
      if (seen.has(key)) continue;
      seen.add(key);
      const at = normalize(start, calendar);
      const entries: SliceEntry[] = [];
      const recorded: Feature[] = [];
      resolvers.forEach((resolve, i) => {
        const r = resolve(at);
        if (r.kind !== 'present') return;
        const snap = r.entry.anchor.snapshot;
        entries.push({ ownerId: first[i]!.featureId, features: snap.features, vertices: snap.vertices });
        recorded.push(...snap.features);
      });
      const slice = existingSlice({ entries, features: recorded, isDissolved: isDissolvedAt(first, start, calendar), isEndedWithParent: isEndedWithParentAt(first, start, calendar) });
      let absentIds = NONE_ABSENT;
      if (slice.features !== recorded) {
        const existing = new Set<FeatureId>(slice.features.map((f) => f.id));
        absentIds = new Set(recorded.map((f) => f.id).filter((id) => !existing.has(id)));
      }
      let store: VertexStore | null = null;
      slices.push({ features: slice.features, absentIds, vertices: () => (store ??= sliceVertexStore(slice)) });
    }
  }
  return slices;
}

/** {@link deleteFeatureFromHistories} の結果。 */
export interface HistoryDeletionOutcome {
  readonly histories: readonly FeatureHistory[];
  /** どの年にも存在しなくなった地物（削除した地物と、記録ごと消した集約地物）。 */
  readonly deleted: ReadonlySet<DomainId>;
  /** 消した後も系列を持って生き残った地物。 */
  readonly survived: ReadonlySet<DomainId>;
}

/**
 * `vertices` が、`features` の使う頂点だけを、使う順に 1 度ずつ持つか。同じ頂点を何度も使う
 * 地物では、内容が合っていても偽になりうる。
 */
function citesInStoreOrder(vertices: VertexStore, features: readonly Feature[]): boolean {
  const ids = vertices.byId.keys();
  for (const feature of features) {
    for (const id of referencedVertexIds(feature)) if (ids.next().value !== id) return false;
  }
  return ids.next().done === true;
}

/** `vertices` の頂点を、`features` が全部使っているか。 */
function usesEveryVertex(vertices: VertexStore, features: readonly Feature[]): boolean {
  const used = new Set<VertexId>();
  for (const feature of features) {
    for (const id of referencedVertexIds(feature)) used.add(id);
  }
  for (const id of vertices.byId.keys()) if (!used.has(id)) return false;
  return true;
}

/**
 * `features` が使わない頂点を除いた表。除く頂点が無ければ、元の表をそのまま返す。
 *
 * 並びが使う順と違うだけの表は作り直さない。作り直すと、関係の無い地物を消しただけで、並びだけ違う
 * 別の記録に替わる。
 */
function withoutUnusedVertices(vertices: VertexStore, features: readonly Feature[]): VertexStore {
  // ほとんどの表はここで済み、使う頂点の集まりを作らない。
  if (citesInStoreOrder(vertices, features)) return vertices;
  return usesEveryVertex(vertices, features) ? vertices : pruneVertexStore(vertices, features);
}

/**
 * 地物を変えない歴史の錨。使われない頂点が表にあれば除き、無ければ元の歴史の錨をそのまま返す。
 */
function entryWithPrunedVertices(entry: AnchorEntry): AnchorEntry {
  const { features, vertices } = entry.anchor.snapshot;
  const kept = withoutUnusedVertices(vertices, features);
  return kept === vertices ? entry : withEntrySnapshot(entry, createAnchorSnapshot(features, kept));
}

/** {@link withoutTarget} の結果。 */
interface TargetSweep {
  readonly histories: readonly FeatureHistory[];
  /** 対象の記録が、どこかの年に指していた上位領域。 */
  readonly parentIds: ReadonlySet<FeatureId>;
}

/**
 * `targetId` の記録を消し、`targetId` を指す所属を全部の年から外す。どの歴史の錨にも
 * 載っていなければ `null`。
 *
 * - 同じ地物の系列が 2 本ある記録では、2 本目からも消す。
 * - `targetId` が存在しない年の記録からも、所属を外す。
 * - 頂点の表は、残った地物が使うものだけにする。除く頂点が無い表は、並びも含めて元のまま残す。
 * - 地物の載る歴史の錨が 1 つも無い系列は消す。
 * - 何も変わらない系列は、同じオブジェクトを返す。存在の索引などが、替わった系列だけを
 *   調べるため。
 */
function withoutTarget(histories: readonly FeatureHistory[], targetId: FeatureId): TargetSweep | null {
  const targets = new Set<FeatureId>([targetId]);
  const parentIds = new Set<FeatureId>();
  let found = false;
  const out: FeatureHistory[] = [];
  for (const history of histories) {
    let changed = false;
    let carriesFeature = false;
    const entries = history.series.entries.map((entry): AnchorEntry => {
      const written = entry.anchor.snapshot.features;
      let features: Feature[] | null = null;
      for (const [i, feature] of written.entries()) {
        if (feature.id === targetId) {
          found = true;
          if (feature.parentId !== undefined) parentIds.add(feature.parentId);
          features ??= written.slice(0, i);
          continue;
        }
        const swept = scrubFeatureReferences(feature, targets);
        if (swept !== feature) features ??= written.slice(0, i);
        features?.push(swept);
      }
      const kept: readonly Feature[] = features ?? written;
      if (kept.length > 0) carriesFeature = true;
      const next =
        features === null
          ? entryWithPrunedVertices(entry)
          : withEntrySnapshot(entry, createAnchorSnapshot(kept, withoutUnusedVertices(entry.anchor.snapshot.vertices, kept)));
      if (next !== entry) changed = true;
      return next;
    });
    if (!carriesFeature) continue;
    out.push(changed ? { featureId: history.featureId, series: { entries } } : history);
  }
  return found ? { histories: out, parentIds } : null;
}

/**
 * 削除前は上位領域とともに終了したままだったが、削除後はそうでなくなる年の記録を取り除く。残すと、
 * 終了したはずの下位領域がその年に現れる。取り除いた地物は `cut` に追加する。
 */
function withoutEndedRecords(
  before: readonly FeatureHistory[], after: readonly FeatureHistory[], cut: Set<FeatureId>, calendar: Calendar,
): readonly FeatureHistory[] {
  if (!hasEndWithChildren(before)) return after;
  const [was, now] = [existenceIndexOf(before, calendar), existenceIndexOf(after, calendar)];
  const next = after.flatMap((h) => {
    const id = h.featureId;
    const returned = subtractIntervals(endedWithParentIntervals(was, id), endedWithParentIntervals(now, id), calendar);
    const spans = returned.length === 0 ? returned : intersectIntervals(featurePresence([h], id, calendar), returned, calendar);
    if (spans.length === 0) return [h];
    cut.add(id);
    const series = cutOwnedSeries(h.series, id, spans, calendar);
    return series === undefined ? [] : [{ ...h, series }];
  });
  return next.length === after.length && next.every((h, i) => h === after[i]) ? after : next;
}

/**
 * 記録を切った地物（`parents`）を上位領域とする直轄領のうち、削除の前 `before` は存在しなかった
 * 年に新しく現れる分の記録を切る。切った地物の記録が終わる年ちょうどから直轄領の記録が始まると、
 * 読む側は解散と読む（`hierarchy/existence.ts` の決まり 3 の (c) の後半）ので、そのまま残すと
 * 存在しなかった直轄領が最上位の地物として現れる。削除の前から存在していた年は切らない。
 *
 * 直轄領の記録を切ると、その直轄領を上位領域とする直轄領にも同じことが起きうるので、切った
 * 直轄領についても続けて見る。切った直轄領は `parents` に足す。呼び手が繰り返しのたびに
 * 同じ集合を渡すことで、後の段で上位領域の記録が変わった場合も見直せる。記録が全部
 * 無くなった地物を指す直轄領は、所属を外す段でふつうの面として現れてしまうので、削除の前に
 * 存在しなかった年は全部切る。
 */
function withoutNewlyAppearingDirectDomains(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parents: Set<FeatureId>,
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (parents.size === 0) return after;
  const was = existenceIndexOf(before, calendar);
  let out = after;
  let queue: readonly FeatureId[] = [...parents];
  while (queue.length > 0) {
    const now = existenceIndexOf(out, calendar);
    const cutChildren = new Set<FeatureId>();
    for (const parentId of queue) {
      const childIds = new Set<FeatureId>();
      for (const { childId, span } of now.pointingAt.get(parentId) ?? []) {
        if (span.directDomainOf === parentId) childIds.add(childId);
      }
      for (const childId of childIds) {
        const marked = directDomainIntervalsOf(out, childId, parentId, calendar);
        if (marked.length === 0) continue;
        const standing = now.spansOf.has(parentId) ? intersectIntervals(marked, existenceIntervals(now, childId), calendar) : marked;
        const appearing = subtractIntervals(standing, existenceIntervals(was, childId), calendar);
        if (appearing.length === 0) continue;
        const next = cutDirectDomainWithin(out, childId, parentId, appearing, calendar);
        if (next !== out) cutChildren.add(childId);
        out = next;
      }
    }
    for (const id of cutChildren) parents.add(id);
    queue = [...cutChildren];
  }
  return out;
}

/**
 * 記録を切った地物（`parents`）を上位領域とする直轄領のうち、削除の前 `before` は存在していた
 * のに切った後は存在しない年の記録を、印と所属を外したふつうの最上位の地物にする。
 * {@link withoutNewlyAppearingDirectDomains} の対である。末端地物の記録が終わる年ちょうどから
 * 直轄領の記録が始まる形では、記録を切ると直轄領の始まりが上位領域の終わりと合わなくなり、
 * 読む側は解散と読まなくなる（`hierarchy/existence.ts` の決まり 3 の (c) の後半）ので、
 * そのまま残すと存在していた面が消えて、どの年にも存在しない記録が残る。削除の前から
 * 存在しなかった年は変えない（B1518。その年の記録は先に切ってある）。
 *
 * 印を外した直轄領を上位領域とする直轄領にも同じことが起きうるので、印を外した直轄領は
 * `parents` に足して続けて見る。
 */
function withDisappearingDirectDomainsReleased(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parents: Set<FeatureId>,
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (parents.size === 0) return after;
  const was = existenceIndexOf(before, calendar);
  let out = after;
  let queue: readonly FeatureId[] = [...parents];
  while (queue.length > 0) {
    const now = existenceIndexOf(out, calendar);
    const releasedChildren = new Set<FeatureId>();
    for (const parentId of queue) {
      const childIds = new Set<FeatureId>();
      for (const { childId, span } of now.pointingAt.get(parentId) ?? []) {
        if (span.directDomainOf === parentId) childIds.add(childId);
      }
      for (const childId of childIds) {
        const marked = directDomainIntervalsOf(out, childId, parentId, calendar);
        if (marked.length === 0) continue;
        const standing = intersectIntervals(marked, existenceIntervals(was, childId), calendar);
        const disappearing = subtractIntervals(standing, existenceIntervals(now, childId), calendar);
        if (disappearing.length === 0) continue;
        const next = releaseDirectDomainWithin(out, childId, disappearing, calendar);
        if (next !== out) releasedChildren.add(childId);
        out = next;
      }
    }
    for (const id of releasedChildren) parents.add(id);
    queue = [...releasedChildren];
  }
  return out;
}

/**
 * `targetId` を全部の年から消した後の系列を組み立てる。どこにも無ければ `null`。
 *
 * 1. 直轄領は、ふつうの面として残す。`targetId` が集約地物でない年の直轄領は存在しなかったので、
 *    先に切る。
 * 2. `targetId` の記録と、それを指す所属を消す（{@link withoutTarget}）。下位領域は自分の歴史の
 *    錨を持つので、一緒には消えず、最上位になる。
 * 3. どの年にも存在しなくなった上位領域を、その上も含めて、記録ごと消す
 *    （`dropVacatedAggregates`）。一部の年だけ下位領域を失うものは切らない。
 * 4. 消した上位領域を指す所属を外す（`scrubReferencesToVanished`）。
 * 5. 上位領域と一緒に終わったままだった年の記録を切る（{@link withoutEndedRecords}）。切った
 *    地物を上位領域とする直轄領が新しく現れる年も切り
 *    （{@link withoutNewlyAppearingDirectDomains}）、逆に存在しなくなる年は印と所属を外して
 *    ふつうの最上位の地物として残す（{@link withDisappearingDirectDomainsReleased}）。
 *    切ると、さらに下の地物や上位領域にも影響するので、変わらなくなるまで 3 から繰り返す。
 *    毎回、記録が短くなるか地物が減るか直轄領の印が減るので、必ず止まる。
 */
export function deleteFeatureFromHistories(
  histories: readonly FeatureHistory[],
  targetId: FeatureId,
  calendar: Calendar,
): HistoryDeletionOutcome | null {
  const live = cutDormantDirectDomainRecords(histories, histories, targetId, calendar);
  const swept = withoutTarget(live, targetId);
  if (swept === null) return null;
  // 存在しなくなりうるのは、削除した地物の上位領域と、記録を切った地物と、その上だけ。
  const shortened = new Set(swept.parentIds);
  // 記録を切った地物と、その直轄領の記録を切った地物。繰り返しのたびに見直す。
  const cutParents = new Set<FeatureId>();
  let out = swept.histories;
  for (let settled = false; !settled;) {
    const endedCut = withoutEndedRecords(live, out, cutParents, calendar);
    for (const id of cutParents) shortened.add(id);
    const cut = withDisappearingDirectDomainsReleased(
      live, withoutNewlyAppearingDirectDomains(live, endedCut, cutParents, calendar), cutParents, calendar,
    );
    const vacated = shortened.size === 0
      ? cut
      : dropVacatedAggregates(live, cut, withAncestors(existenceIndexOf(live, calendar), shortened), calendar);
    const next = scrubReferencesToVanished(live, vacated, calendar);
    settled = next === out || !hasEndWithChildren(live);
    out = next;
  }

  // 母集合は削除の前の系列の持ち主。
  const baselineIds = new Set<FeatureId>(histories.map((h) => h.featureId));
  const finalIds = new Set<FeatureId>(out.map((h) => h.featureId));
  const deleted = new Set<DomainId>();
  const survived = new Set<DomainId>();
  for (const id of baselineIds) {
    if (finalIds.has(id)) survived.add(id);
    else deleted.add(id);
  }
  return { histories: out, deleted, survived };
}
