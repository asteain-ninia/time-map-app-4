// 分割・穴あけ・合体（結合）でできた地物が、どの地物からできたかの記録（所有者の裁定 2026-12-11 問 18。技術方針 §6.28）。
//
// 置き場はプロジェクトの欄（`DomainProject.origins`）で、できた地物 1 つに 1 件。書くのは 2 つの確定
// （`editing/apply-carve-proposal.ts`・`editing/apply-merge-proposal.ts`）だけで、直接の元だけを持つ。
// 読むだけの記録なので、これを理由にほかの地物の年や形を変えない。
//
// **年は記録しない**。できた地物の最初の歴史の錨の開始年から読む。開始年を動かす・最初の錨を削除すると、読む年も変わる
// （年を書いておくと、存続期間と食い違う古い値が残る。要件の原則 2・3）。
// 元の地物の名前は、その年の直前まで続く記録から読み、直前に無ければその年の記録から読む。確定した時点の名前
// （`FeatureOriginSource.name`）は、どちらにも記録が無いとき（すべての年から削除した・その年に始まった地物を結合した）に
// だけ使う。
//
// できた地物がどの年からも消えても、記録は消さない（読むときに飛ばす）。消える道（全部の年から削除・最後の頂点の削除・同じ年の
// 結合など）ごとに片付けを足さずに済み、保存して開き直した記録も開いている記録と同じになる。
//
// 純粋。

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

/** 地物 `featureId` が、どの操作で、どの地物からできたか。元は、分割・穴あけでは 1 つ、合体（結合）では対象の全部。 */
export interface FeatureOrigin {
  readonly featureId: FeatureId;
  readonly kind: OriginKind;
  readonly sources: readonly FeatureOriginSource[];
}

/**
 * `after`（確定の後）に、`featureIds` が `sourceIds` からできた記録を足す。名前は `before`（確定の前）の、確定の年の
 * 記録から採る（合体では元の地物がその年から無くなるため、後の記録からは引けないことがある）。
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
  /** 選んだ地物を元にして、`names`（できた地物）ができた。同じ年の同じ操作は 1 行にまとめる。 */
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

/** 元の地物の、`at` の直前まで続く記録の名前。直前に無ければ `at` の記録、それも無ければ確定した時点の名前。 */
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

/** 地物 `id` ができた操作と、`id` を元にした操作を、古い順に返す。どちらも無ければ空。 */
export function originEventsOf(
  project: Pick<DomainProject, 'histories' | 'origins'>,
  id: FeatureId,
  calendar: Calendar,
): readonly OriginEvent[] {
  const { histories, origins = [] } = project;
  // B703: 手で書いた表に同じ結果の行・元の番号が重なっていても、読むときだけまとめる。
  // 名前でなく番号で区別する。同名の別の地物や、年・操作・側が違う行は残す。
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
        // 元がもう存在しないときに使う控えも、最初に読んだものを保つ。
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
