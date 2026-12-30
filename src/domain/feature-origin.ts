// 分割・穴あけ・結合でできた地物が、どの地物からできたかの記録。
//
// `DomainProject.origins` に、できた地物 1 つにつき 1 件置く。書くのは
// `editing/apply-carve-proposal.ts` と `editing/apply-merge-proposal.ts` で、直接の元だけを持つ。
// 読むだけの記録で、これを理由にほかの地物を変えない。
//
// - 年は記録しない。できた地物の最初の歴史の錨の開始を読む。書いておくと、開始を動かしたときに
//   食い違う。
// - 元の地物の名前は、その年の直前まで続く記録から読み、無ければその年の記録から読む。
//   どちらも無いときだけ、確定した時点の名前（`FeatureOriginSource.name`）を使う。
// - できた地物がすべての年から消えても、記録は消さず、読むときに飛ばす。消える操作ごとに片付けを
//   足さずに済む。

import { featureRecordAtIn } from './editing/containing-history';
import { visibleFeatureName, type Feature } from './feature';
import type { FeatureId } from './ids';
import type { DomainProject, FeatureHistory } from './persistence/serialize';
import type { Calendar } from './time/calendar';
import { compare } from './time/normalized';
import type { TimePoint } from './time/time-point';

/** できた地物を作った操作。値は保存ファイルに書く。 */
export const ORIGIN_KIND = { Split: 'split', Drill: 'drill', Merge: 'merge' } as const;

export type OriginKind = (typeof ORIGIN_KIND)[keyof typeof ORIGIN_KIND];

/** 直接の元の地物。`name` は確定した時点の名前（名前が無ければ空文字）。 */
export interface FeatureOriginSource {
  readonly id: FeatureId;
  readonly name: string;
}

/**
 * 地物 `featureId` が、どの操作で、どの地物からできたか。元は、分割・穴あけでは 1 つ、
 * 結合では対象の全部。
 */
export interface FeatureOrigin {
  readonly featureId: FeatureId;
  readonly kind: OriginKind;
  readonly sources: readonly FeatureOriginSource[];
}

/**
 * `after`（確定の後）に、`featureIds` が `sourceIds` からできた記録を足す。名前は
 * `before`（確定の前）の、確定の年の記録から取る。結合では、確定の後に元の地物がその年から
 * 無くなる。
 */
export function withOrigins(
  before: DomainProject,
  after: DomainProject,
  made: { readonly kind: OriginKind; readonly featureIds: readonly FeatureId[]; readonly sourceIds: readonly FeatureId[] },
  at: TimePoint,
  calendar: Calendar,
): DomainProject {
  const sources = made.sourceIds.map((id) => {
    const record = featureRecordAtIn(before.histories, id, at, calendar);
    return { id, name: record === undefined ? '' : (visibleFeatureName(record) ?? '') };
  });
  const created = new Set(made.featureIds);
  return {
    ...after,
    origins: [
      ...(after.origins ?? []).filter((o) => !created.has(o.featureId)),
      ...made.featureIds.map((featureId) => ({ featureId, kind: made.kind, sources })),
    ],
  };
}

/** 地物を選んだときに読む 1 行分。名前が無い地物は空文字。 */
export type OriginEvent =
  /** 選んだ地物が、`names`（元の地物）からできた。 */
  | { readonly side: 'result'; readonly kind: OriginKind; readonly at: TimePoint; readonly names: readonly string[] }
  /** 選んだ地物を元にして、`names` ができた。同じ年の同じ操作は 1 行にまとめる。 */
  | { readonly side: 'source'; readonly kind: OriginKind; readonly at: TimePoint; readonly names: readonly string[] };

/** 地物が最初に載っている歴史の錨の、開始と記録。 */
function firstRecordOf(
  histories: readonly FeatureHistory[],
  id: FeatureId,
): { readonly at: TimePoint; readonly feature: Feature } | undefined {
  for (const entry of histories.find((h) => h.featureId === id)?.series.entries ?? []) {
    const feature = entry.anchor.snapshot.features.find((f) => f.id === id);
    if (feature !== undefined) return { at: entry.start, feature };
  }
  return undefined;
}

/** 元の地物の名前。`at` の直前まで続く記録、`at` の記録、確定した時点の名前の順に探す。 */
function sourceNameAt(
  histories: readonly FeatureHistory[],
  source: FeatureOriginSource,
  at: TimePoint,
  calendar: Calendar,
): string {
  const until = histories
    .find((h) => h.featureId === source.id)
    ?.series.entries.filter((e) => compare(e.start, at, calendar) < 0)
    .at(-1);
  const before =
    until !== undefined && (until.end === null || compare(until.end, at, calendar) >= 0)
      ? until.anchor.snapshot.features.find((f) => f.id === source.id)
      : undefined;
  const record = before ?? featureRecordAtIn(histories, source.id, at, calendar);
  return record === undefined ? source.name : (visibleFeatureName(record) ?? '');
}

/** 地物 `id` ができた操作と、`id` を元にした操作を、古い順に返す。 */
export function originEventsOf(
  project: Pick<DomainProject, 'histories' | 'origins'>,
  id: FeatureId,
  calendar: Calendar,
): readonly OriginEvent[] {
  const { histories, origins = [] } = project;
  // 同じ結果や同じ元が重なっていたら、読むときにまとめる。見分けるのは、名前ではなく id。
  const groups: { side: OriginEvent['side']; kind: OriginKind; at: TimePoint; names: Map<FeatureId, string> }[] = [];
  for (const origin of origins) {
    const own = origin.featureId === id;
    if (!own && !origin.sources.some((s) => s.id === id)) continue;
    const first = firstRecordOf(histories, origin.featureId);
    if (first === undefined) continue;
    const { kind } = origin;
    const { at } = first;
    const side = own ? 'result' : 'source';
    let group = groups.find((g) => g.side === side && g.kind === kind && compare(g.at, at, calendar) === 0);
    if (group === undefined) {
      group = { side, kind, at, names: new Map() };
      groups.push(group);
    }
    if (own) {
      for (const source of origin.sources) {
        // 同じ元が重なっていたら、最初に読んだ名前を使う。
        if (!group.names.has(source.id)) group.names.set(source.id, sourceNameAt(histories, source, at, calendar));
      }
    } else if (!group.names.has(origin.featureId)) {
      group.names.set(origin.featureId, visibleFeatureName(first.feature) ?? '');
    }
  }
  return groups
    .sort((a, b) => compare(a.at, b.at, calendar) || (a.side === b.side ? 0 : a.side === 'result' ? -1 : 1))
    .map(({ names, ...group }) => ({ ...group, names: [...names.values()] }));
}
