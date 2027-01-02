// 歴史を組み、書類の記録から読み戻す部品。確定の束ねと画面の部品は読み込まない。

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { anchorOf } from '../domain/deletion/fixtures';
import { referencedVertexIds, type Feature } from '../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { asAnchorId, asFeatureId, type AnchorId } from '../domain/ids';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { checkConsistency } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, serialize, type DomainProject, type FeatureHistory } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertexStore, getVertex, type Vertex } from '../domain/vertex';

const calendar = getCalendar('gregorian');

export interface EntrySpec {
  readonly year: number;
  readonly end?: number;
  readonly features: readonly Feature[];
  readonly vertices: readonly Vertex[];
}

export function hist(owner: string, entries: readonly EntrySpec[]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
            features: e.features,
            vertices: createVertexStore(e.vertices),
          }),
          timePointYear(e.year),
          e.end === undefined ? null : timePointYear(e.end),
        ),
      ),
    },
  };
}

/** 年ごとに面 1 枚の歴史。 */
export const histOfFaces = (
  owner: string,
  entries: ReadonlyArray<{
    readonly year: number;
    readonly face: { readonly feature: Feature; readonly vertices: readonly Vertex[] };
  }>,
): FeatureHistory =>
  hist(owner, entries.map(({ year, face }) => ({ year, features: [face.feature], vertices: face.vertices })));

/** [開始年, 終了年（続くなら null）, 地物, 頂点] の行から組む歴史。 */
export const histOfRows = (
  id: string,
  rows: ReadonlyArray<readonly [number, number | null, readonly Feature[], readonly Vertex[]]>,
): FeatureHistory => ({
  featureId: asFeatureId(id),
  series: {
    entries: rows.map(([start, end, features, vertices]) =>
      createAnchorEntry(
        anchorOf(`anc-${id}-${String(start)}`, features, vertices),
        timePointYear(start),
        end === null ? null : timePointYear(end),
      ),
    ),
  },
});

/** `year` 年からの歴史の錨 1 つの歴史。`end` は終わりの年。 */
export const histAt = (
  id: string,
  year: number,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  end: number | null = null,
): FeatureHistory => histOfRows(id, [[year, end, features, vertices]]);

/** 終わりの無い [開始年, 地物 1 つ, 頂点] の行から組む歴史。 */
export const histOfSingles = (
  id: string,
  rows: ReadonlyArray<readonly [number, Feature, readonly Vertex[]]>,
): FeatureHistory =>
  histOfRows(id, rows.map(([year, feature, vertices]) => [year, null, [feature], vertices]));

/** 保存 → 開き直し（JSON を通す）。 */
export function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
  return manifestToProject(parsed.manifest) as DomainProject;
}

/** その年の記録に載っている地物。上位領域や下位領域がないために存在しない地物も含まれる。 */
export const recordedFeaturesAt = (root: DomainProject, year: number): Feature[] =>
  root.histories.flatMap((h) => {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    return r.kind === 'present' ? r.entry.anchor.snapshot.features : [];
  });

/** その年の記録に載っている頂点。同じ頂点を参照する歴史ごとに 1 つずつ並ぶ。 */
export const recordedVerticesAt = (root: DomainProject, year: number): Vertex[] =>
  root.histories.flatMap((h) => {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    return r.kind === 'present' ? [...r.entry.anchor.snapshot.vertices.byId.values()] : [];
  });

/** 地物 `id` の、`year` 年に始まる歴史の錨の id。 */
export function anchorIdOf(root: DomainProject, id: string, year: number): AnchorId {
  const entry = root.histories
    .find((h) => h.featureId === asFeatureId(id))
    ?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

/** 読み込みの検査の結果を「種類:詳細」の文字列で。 */
export const loadIssues = (root: DomainProject): string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

/** 保存して開き直したときの、読み込みの検査の結果。 */
export const loadIssuesAfterReopen = (root: DomainProject): string[] => loadIssues(reopen(root));

/** 読み込みの検査の結果を [詳細, 地物, 年] で。 */
export const issuesOf = (root: DomainProject): unknown[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => [i.detail, i.featureIds.map(String), i.atTime?.year]);

/** 保存の前の確認の結果を [種類, 地物, 年] で。 */
export const preSaveOf = (root: DomainProject): unknown[] =>
  checkBeforeSave(root, calendar).map((p) => [p.kind, String(p.featureId), p.atTime?.year]);

/** `id` が存在する年の区間（「開始-終了」。終わりなしは終了が空）。 */
export const existenceSpans = (root: DomainProject, id: string): string[] =>
  existenceIntervals(existenceIndexOf(root.histories, calendar), asFeatureId(id)).map(
    (iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`,
  );

/** その年の地物 `owner` が引く頂点（id@経度,緯度）を、引く順に。 */
export function citedAt(root: DomainProject, owner: string, year: number): string[] {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner))!;
  const r = resolveAt(h.series, timePointYear(year), calendar);
  if (r.kind !== 'present') return [];
  const { features, vertices } = r.entry.anchor.snapshot;
  return referencedVertexIds(features.find((x) => x.id === asFeatureId(owner))!).map((id) => {
    const c = getVertex(vertices, id)?.coordinate;
    return `${String(id)}@${String(c?.lon)},${String(c?.lat)}`;
  });
}
