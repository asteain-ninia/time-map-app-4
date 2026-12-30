// U31 deletion — 全部の年からの削除を、記録（系列の並び）の上で組む。
//
// 削除は次の順に行う（問 2 の段 Q2-10）。
//   1. 対象の記録を落とす。
//   2. 対象を上位領域に指す所属を、全部の年の記録から外す。
//   3. どの年にも存在しなくなった集約地物を、記録ごと落とす（`affiliation/vacated-aggregates.ts` の
//      `dropVacatedAggregates`。存続期間の編集・所属変更・形を無くす確定と同じ 1 本）。
//   4. 落とした集約地物への参照を外す（`scrubReferencesToVanished`）。
//
// 下位領域を全て失った上位領域の記録は切らない。その年に存在しないことは、読む側が決める
// （`hierarchy/existence.ts`）。記録を歴史の錨ごとに剪定して切ると、後で下位領域が戻っても（終わらせた州の終了年を
// 消すなど）、上位領域が戻らない。
//
// 削除の判定（`eligibility.ts`）は、削除の後の記録を、歴史の錨の始まりの時刻ごとに「その時刻に存在する地物」に
// 束ねて（{@link existingSlicesAtStarts}）、階層の検査に掛ける。
//
// 純粋: 入力を変更せず新しい histories を返す。

import { createAnchorSnapshot } from '../anchor';
import { createSeriesResolver, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { cutDormantDirectDomainRecords, cutOwnedSeries } from '../affiliation/direct-domain-records';
import { featurePresence, intersectIntervals, subtractIntervals } from '../affiliation/series-intervals';
import { dropVacatedAggregates, withAncestors } from '../affiliation/vacated-aggregates';
import { scrubFeatureReferences, scrubReferencesToVanished } from '../affiliation/vanished-references';
import { pruneVertexStore, referencedVertexIds, type Feature } from '../feature';
import type { DomainId, FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import {
  endedWithParentIntervals,
  existenceIndexOf,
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
  /** その時刻に存在する地物（系列順に連結。同じ持ち主の系列が重複するときは先の系列だけ。B361）。 */
  readonly features: readonly Feature[];
  /** その時刻の記録には載っているが、存在しない地物の id（無ければ空）。 */
  readonly absentIds: ReadonlySet<FeatureId>;
  /** 同じ順に重ねた頂点の表（後の系列が勝つ ―― 画面の束ね方と同じ）。初めて呼ばれたときに組む。 */
  readonly vertices: () => VertexStore;
}

function timeKey(t: TimePoint): string {
  return JSON.stringify(t);
}

const NONE_ABSENT: ReadonlySet<FeatureId> = new Set();

/**
 * 系列の並びを、歴史の錨の **相異なる始まりの時刻ごと**に、その時刻に存在する地物の束にする（純粋。束は時刻が
 * 初めて出てくる順）。
 *
 * - 束は、その時刻に効いている各系列の錨の地物を系列の順に連結し、存在する地物に絞ったもの
 *   （`hierarchy/existence.ts` の `existingSlice`）。同じ持ち主の系列が 2 本ある記録は、修復で先の 1 本だけが
 *   残るので、先の系列だけを束に入れる（B361）。
 * - 頂点の表は、形の検査だけが読むので、存在する地物の錨から、読むときに組む（B177）。
 * - 系列ごとに、錨の始まりを 1 度だけ正規化した引き方を使う（`resolveAt` と同じ規則。束は時刻ごとに全部の系列を
 *   引くので、引くたびに正規化し直すと重い。B177）。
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

/** {@link deleteFeatureFromHistories} の結果: 消した後の系列と、地物の生死。 */
export interface HistoryDeletionOutcome {
  readonly histories: readonly FeatureHistory[];
  /** すべての年から存在しなくなった系列の持ち主（対象と、どの年にも存在しなくなって記録ごと削除した集約地物）。 */
  readonly deleted: ReadonlySet<DomainId>;
  /** 消した後も系列を持って生き残った地物。 */
  readonly survived: ReadonlySet<DomainId>;
}

/**
 * `vertices` が、`features` の参照する頂点だけを参照順に 1 度ずつ持つか。重複して参照する地物では、同じ内容でも
 * 偽になりうる。
 */
function citesInStoreOrder(vertices: VertexStore, features: readonly Feature[]): boolean {
  const ids = vertices.byId.keys();
  for (const feature of features) {
    for (const id of referencedVertexIds(feature)) if (ids.next().value !== id) return false;
  }
  return ids.next().done === true;
}

/**
 * 変更しない歴史の錨。地物はそのままで、頂点データだけを、地物が参照しているものだけにする（B40）。削除する
 * 頂点がなく並びも同じなら、元の歴史の錨をそのまま返す。
 */
function entryWithPrunedVertices(entry: AnchorEntry): AnchorEntry {
  const { features, vertices } = entry.anchor.snapshot;
  // ほとんどの錨はここで済む（頂点の表を組み直さない。B177）。
  if (citesInStoreOrder(vertices, features)) return entry;
  const pruned = pruneVertexStore(vertices, features);
  if (pruned.byId.size === vertices.byId.size) {
    const kept = pruned.byId.keys();
    let same = true;
    for (const id of vertices.byId.keys()) {
      if (kept.next().value !== id) {
        same = false;
        break;
      }
    }
    if (same) return entry;
  }
  return withEntrySnapshot(entry, createAnchorSnapshot(features, pruned));
}

/** {@link withoutTarget} の結果。 */
interface TargetSweep {
  readonly histories: readonly FeatureHistory[];
  /** 対象の記録が、どこかの年に指していた上位領域。 */
  readonly parentIds: ReadonlySet<FeatureId>;
}

/**
 * 系列の並びから `targetId` の記録を落とし、`targetId` への参照を全部の年の記録から外す（純粋）。対象がどの歴史の錨にも
 * 載っていなければ `null`。
 *
 * - 対象の記録は、どの系列の錨に載っていても外す（同じ持ち主の系列が 2 本ある壊れた記録の 2 本目も。B361）。
 * - 対象を指す所属は、対象の存在しない年の記録からも外す（教訓 5.21。外し方は確定の後の
 *   掃除と同じ `scrubFeatureReferences`）。
 * - 頂点の表は、残った地物が引くものだけにする（B40。触らない錨も同じ）。
 * - 地物の載る錨が 1 つも無い系列は落とす（対象の系列。持ち主の居ない空の系列を残さない）。
 * - 何も変わらない系列は、同じ系列をそのまま返す（存在の索引と参照の掃除が、入れ替わった系列だけを見るため。B177）。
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
          : withEntrySnapshot(entry, createAnchorSnapshot(kept, pruneVertexStore(entry.anchor.snapshot.vertices, kept)));
      if (next !== entry) changed = true;
      return next;
    });
    if (!carriesFeature) continue;
    out.push(changed ? { featureId: history.featureId, series: { entries } } : history);
  }
  return found ? { histories: out, parentIds } : null;
}

/**
 * 削除の前 `before` では上位領域と一緒に終わったままで、削除の後 `after` では終わったままでなくなる年の記録を切る（B730）。
 * 終わりを外す道がもう無いので、残すと、終わったはずの下位領域が、その年に描いた面の上に現れる。`cut` に切った地物を足す。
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
 * `targetId` を全部の年から消した後の系列を組む（純粋）。対象がどこにも居なければ `null`
 * （取り消しの段を積まない ―― 教訓 5.24）。
 *
 * 1. 対象の直轄領はふつうの面として残る（B349）。対象が集約地物でない年の直轄領は存在しなかったので、その年の
 *    記録は先に切る。
 * 2. 対象の記録を落とし、対象への参照を全部の年の記録から外す（{@link withoutTarget}）。下位領域・その下の記録は
 *    それぞれ自分の歴史の錨にある（記録の置き場は 1 通り。B58）ので、対象の歴史を落としても一緒には消えず、対象の
 *    下位領域だった年は最上位になる。
 * 3. 対象の上位領域（その上も）のうち、削除でどの年にも存在しなくなったものを、記録ごと落とす
 *    （`dropVacatedAggregates`）。一部の年だけ下位領域を全て失う上位領域の記録は、切らずに残す。その年に存在しない
 *    ことは読む側が決めるので、後で下位領域が戻れば、上位領域もその上も記録のまま戻る。
 *    削除では、存在しない年の直轄領の記録に指されている上位領域も落とす（`releaseDirectDomains`）。
 * 4. 落とした上位領域への参照を外す（`scrubReferencesToVanished`）。
 * 5. 上位領域と一緒に終わったままだった年の記録を切る（{@link withoutEndedRecords}）。切ると、さらに下の地物が戻ったり、上位
 *    領域がどの年にも存在しなくなったりするので、3 と 4 も含めて、変わらなくなるまで繰り返す。どの回も記録を短くするか
 *    地物を減らすだけで、切る年は削除の前の記録の年から選ぶので、必ず止まる。
 */
export function deleteFeatureFromHistories(
  histories: readonly FeatureHistory[],
  targetId: FeatureId,
  calendar: Calendar,
): HistoryDeletionOutcome | null {
  const live = cutDormantDirectDomainRecords(histories, histories, targetId, calendar);
  const swept = withoutTarget(live, targetId);
  if (swept === null) return null;
  // 削除で存在しなくなりうるのは、対象を下位領域に数えていた上位領域と、終わったままの年を切った地物と、その上だけ。
  const shortened = new Set(swept.parentIds);
  let out = swept.histories;
  for (let settled = false; !settled;) {
    const cut = withoutEndedRecords(live, out, shortened, calendar);
    const vacated = shortened.size === 0 ? cut : dropVacatedAggregates(
      live, cut, withAncestors(existenceIndexOf(live, calendar), shortened), calendar, { releaseDirectDomains: true },
    );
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
