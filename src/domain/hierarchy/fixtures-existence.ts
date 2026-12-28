// 単体の確かめ: 存在する地物の断面と記録の断面の違いは、データ整合性チェックが言う形だけ（問 2 の段 Q2-1 の
// 受け入れ 3 を、段 Q2-3 で書き直した）。正しい記録での 2 つの断面の違いは、下位領域の居ない年の集約地物と、上位領域の
// 存在しない年の直轄領になる。
//
// 落ちてよい地物:
// - どの年にも存在しない記録（データ整合性チェックの `neverExistingRecords`。どの年にも下位領域の無い集約地物・
//   どの年にも存在しない直轄領・どの年にも存在しない上位領域を指す直轄領）。
// - 集約地物のうち、その年にこの地物を指す記録が 1 つも無いもの、または指す記録が全部、落ちた集約地物のもの
//   （下位領域の居ない年の集約地物。存続期間の編集は記録を残す。読み込みの検査は、その年に存在しないだけと読んで
//   言わない）。
// - 直轄領のうち、上位領域がまだ始まっていない年など、決まり 3 の (d) の年のもの。
// 解散の年（決まり 3 の (c)）の直轄領は落ちず、印と所属を外した写しに替わる。
//
// 残した地物が引く頂点の体が変わってよい所: 落とした錨（載っている地物がその年に存在しない錨）も同じ id の頂点を
// 持つとき。同じ id の体を錨ごとに違えて持つ記録では、記録の断面では落とした錨の体が後勝ちで効いていた（探針 6 の形。
// 前後の比べで見つけた）。存在する地物の断面の体が、地図とデータ整合性チェックの見る体（頂点の体の食い違いも、
// 存在する地物の錨どうしで見る）。

import { featurePresence, insideAny, type TimeInterval } from '../affiliation/series-intervals';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, withVanishedParentDetached, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import {
  checkHierarchyOverTime,
  distinctAnchorTimes,
  neverExistingRecords,
} from '../persistence/consistency';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import {
  directDomainReading,
  existenceIndexOf,
  existenceIntervals,
  existingSlice,
  recordedSliceAt,
  sliceVertexStore,
  type SliceEntry,
} from './existence';

/** 検査の言うことを、年ごとに `detail:地物 id` の集まりにする。 */
function byYear(incs: readonly { readonly atTime?: unknown; readonly detail?: string; readonly featureIds: readonly unknown[] }[]) {
  const out = new Map<string, Set<string>>();
  for (const inc of incs) {
    if (inc.atTime === undefined || inc.detail === undefined) continue;
    const k = JSON.stringify(inc.atTime);
    let set = out.get(k);
    if (set === undefined) out.set(k, (set = new Set()));
    for (const id of inc.featureIds) set.add(`${inc.detail}:${String(id)}`);
  }
  return out;
}

/** 記録 `recorded` のうち、存在する地物の列 `existing` に出ているもの（解散の年の直轄領は、印と所属を外した写しで出ている）。 */
function keptRecords(recorded: readonly Feature[], existing: readonly Feature[]): Set<Feature> {
  const as = new Set<Feature>(existing);
  const released = new Set(existing.filter((f) => !isDirectDomainLeaf(f)).map((f) => JSON.stringify(f)));
  return new Set(recorded.filter((f) =>
    as.has(f) || (isDirectDomainLeaf(f) && released.has(JSON.stringify(withVanishedParentDetached(f))))));
}

/**
 * 記録 `histories` のすべての境目の年で、存在する地物のその年時点の一覧が記録の一覧と違う所のうち、上の形で
 * 説明できないもの（`年 id …` の文字列。無ければ空）。
 */
export function unexplainedSliceDifferences(histories: readonly FeatureHistory[], calendar: Calendar): string[] {
  let never: Set<string> | undefined;
  let hierarchy: Map<string, Set<string>> | undefined;
  const index = existenceIndexOf(histories, calendar);
  const out: string[] = [];
  for (const t of distinctAnchorTimes(histories, calendar)) {
    const recorded = recordedSliceAt(histories, t, calendar);
    const existing = existingSlice(recorded);
    if (existing === recorded) continue;
    const key = JSON.stringify(t);
    never ??= new Set(neverExistingRecords(histories, calendar).map((r) => String(r.featureId)));
    hierarchy ??= byYear(checkHierarchyOverTime(histories, calendar));
    const here = hierarchy.get(key) ?? new Set<string>();
    const kept = keptRecords(recorded.features, existing.features);
    const droppedAggregateIds = new Set(
      recorded.features.filter((f) => f.kind === FEATURE_KIND.Aggregate && !kept.has(f)).map((f) => f.id),
    );
    for (const f of recorded.features) {
      if (kept.has(f) || never.has(String(f.id))) continue;
      if (f.kind === FEATURE_KIND.Aggregate) {
        const pointing = recorded.features.filter((r) => r.id !== f.id && r.parentId === f.id);
        if (pointing.every((r) => r.kind === FEATURE_KIND.Aggregate && droppedAggregateIds.has(r.id))) continue;
      }
      if (isDirectDomainLeaf(f) && !recorded.features.some((r) => r.id === f.parentId) &&
        insideAny(t, directDomainReading(index, f.id).absent, calendar)) continue;
      const notes = [...here].filter((n) => n.endsWith(`:${String(f.id)}`) || (f.parentId !== undefined && n.endsWith(`:${String(f.parentId)}`)));
      out.push(`${key} ${String(f.id)} ${f.kind} [${notes.join(' ')}]`);
    }
    const before = sliceVertexStore(recorded);
    const after = sliceVertexStore(existing);
    const keptEntries = new Set<SliceEntry>(existing.entries);
    const droppedEntries = recorded.entries.filter((e) => !keptEntries.has(e));
    for (const f of existing.features) {
      for (const v of referencedVertexIds(f)) {
        const a = before.byId.get(v);
        const b = after.byId.get(v);
        if (a === b || (a !== undefined && b !== undefined && a.coordinate.lon === b.coordinate.lon && a.coordinate.lat === b.coordinate.lat)) continue;
        if (droppedEntries.some((e) => e.vertices.byId.has(v))) continue;
        out.push(`${key} ${String(f.id)} 頂点 ${String(v)} ${JSON.stringify(a?.coordinate)} → ${JSON.stringify(b?.coordinate)}`);
      }
    }
  }
  return out;
}

/**
 * 境目の年のどこかで、記録のその年時点の一覧にあるのに存在する地物の一覧に無い地物（記録はあるのに存在しない年を持つ
 * 地物）。
 */
export function featuresDroppedSomewhere(histories: readonly FeatureHistory[], calendar: Calendar): Set<FeatureId> {
  const dropped = new Set<FeatureId>();
  for (const t of distinctAnchorTimes(histories, calendar)) {
    const recorded = recordedSliceAt(histories, t, calendar);
    const existing = existingSlice(recorded);
    if (existing === recorded) continue;
    const kept = keptRecords(recorded.features, existing.features);
    for (const f of recorded.features) if (!kept.has(f)) dropped.add(f.id);
  }
  return dropped;
}

const intervalsText = (intervals: readonly TimeInterval[]): string =>
  intervals.map((iv) => `${JSON.stringify(iv.start)}→${iv.end === null ? '' : JSON.stringify(iv.end)}`).join(' ');

/**
 * 存在する区間（`existenceIntervals`）が記録の区間（`featurePresence`）と違う地物のうち、どの境目の年にも断面から
 * 落ちていないもの（`id 存在 … 記録 …` の文字列。無ければ空）。断面から落ちる
 * 地物（{@link unexplainedSliceDifferences} が説明する形）を除けば、2 つの区間は同じになる（問 2 の段 Q2-2）。
 */
export function unexplainedIntervalDifferences(histories: readonly FeatureHistory[], calendar: Calendar): string[] {
  const index = existenceIndexOf(histories, calendar);
  const dropped = featuresDroppedSomewhere(histories, calendar);
  const out: string[] = [];
  for (const id of index.spansOf.keys()) {
    if (dropped.has(id)) continue;
    const existing = intervalsText(existenceIntervals(index, id));
    const recorded = intervalsText(featurePresence(histories, id, calendar));
    if (existing !== recorded) out.push(`${String(id)} 存在 ${existing} 記録 ${recorded}`);
  }
  return out;
}

/** {@link recordsLeftWithoutExistence} の 1 件。 */
export interface RecordLeftWithoutExistence {
  readonly detail: 'aggregate-no-children' | 'direct-domain-parent-absent';
  readonly featureId: string;
  readonly year: number;
}

/**
 * 記録の断面で、その年にこの地物を指す記録が 1 つも無い集約地物の記録（`aggregate-no-children`）と、上位領域が
 * まだ始まっていない年など、存在しないと読む年の直轄領の記録（`direct-domain-parent-absent`）を、境目の年ごとに返す。
 *
 * 読み込みの検査は、どちらも「その年に存在しないだけ」と読んで言わない。1 つ目は、存続期間の編集が下位領域を全て失った
 * 集約地物の記録を残すので、正しい記録にも出る。確定の書き方を固定する単体は、これで記録を直接見る。
 */
export function recordsLeftWithoutExistence(histories: readonly FeatureHistory[], calendar: Calendar): RecordLeftWithoutExistence[] {
  const out: RecordLeftWithoutExistence[] = [];
  const index = existenceIndexOf(histories, calendar);
  for (const t of distinctAnchorTimes(histories, calendar)) {
    const { features } = recordedSliceAt(histories, t, calendar);
    const present = new Set(features.map((f) => f.id));
    const pointed = new Set(features.filter((f) => f.parentId !== undefined && f.parentId !== f.id).map((f) => f.parentId));
    for (const f of features) {
      if (f.kind === FEATURE_KIND.Aggregate && !pointed.has(f.id)) {
        out.push({ detail: 'aggregate-no-children', featureId: String(f.id), year: t.year });
      }
      if (isDirectDomainLeaf(f) && f.parentId !== undefined && !present.has(f.parentId) &&
        insideAny(t, directDomainReading(index, f.id).absent, calendar)) {
        out.push({ detail: 'direct-domain-parent-absent', featureId: String(f.id), year: t.year });
      }
    }
  }
  return out;
}

/** `features` の中で、所属に `parentId` を書いている地物の id（`features` の並びの順）。 */
export function childIdsIn(features: readonly Feature[], parentId: FeatureId): readonly FeatureId[] {
  return features.filter((f) => f.parentId === parentId).map((f) => f.id);
}
