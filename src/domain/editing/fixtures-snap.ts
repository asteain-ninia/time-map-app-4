// 「頂点を既存の頂点へ吸着させる」確定の検査（`apply-proposal.snap-*.test.ts`）が使うデータと、結果の読み
// 方。

import { resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { createLeafFeature, createLineFeature, referencedVertexIds, type Feature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { CAL } from '../persistence/fixtures';
import type { DomainProject } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, getVertex, type Vertex } from '../vertex';
import { applyAddProposal } from './apply-add-proposal';

export const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

export type Corner = readonly [id: string, lon: number, lat: number];
export interface Piece {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}
export const face = (name: string, list: readonly Corner[]): Piece => ({
  feature: createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), list.map(([id]) => asVertexId(id)))]),
  ),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});
export const line = (name: string, list: readonly Corner[]): Piece => ({
  feature: createLineFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    pointLineColorOf(COLOR),
    list.map(([id]) => asVertexId(id)),
  ),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});
export const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), { lon, lat });

/** 追加の確定（吸着した頂点は既存の id をそのまま引く）。 */
export function add(root: DomainProject, year: number, piece: Piece): DomainProject {
  return applyAddProposal(
    root,
    createEditProposal(piece.feature.id, timePointYear(year), {
      feature: piece.feature,
      vertices: piece.vertices,
      sharedCandidateIds: new Map(),
    }),
    CAL,
  );
}

/** 記録の構造（履歴ごとの歴史の錨の開始年・終了年・id、地物が参照する id の並び、頂点のデータ）。比較用の写し。 */
export function recordOf(root: DomainProject) {
  return [...root.histories]
    .sort((a, b) => String(a.featureId).localeCompare(String(b.featureId)))
    .map((h) => ({
      feature: String(h.featureId),
      entries: h.series.entries.map((e) => ({
        start: e.start.year,
        end: e.end?.year ?? null,
        anchor: String(e.anchor.id),
        features: e.anchor.snapshot.features.map((f) => [String(f.id), ...referencedVertexIds(f).map(String)]),
        vertices: [...e.anchor.snapshot.vertices.byId.values()]
          .map((b) => `${String(b.id)}@${String(b.coordinate.lon)},${String(b.coordinate.lat)}`)
          .sort(),
      })),
    }));
}

/** その年のその地物の、引く頂点の id と座標の並び。 */
export function citedAt(root: DomainProject, owner: string, year: number): readonly string[] {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner));
  if (h === undefined) return [];
  const r = resolveAt(h.series, timePointYear(year), CAL);
  if (r.kind !== 'present') return [];
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(owner));
  if (f === undefined) return [];
  return referencedVertexIds(f).map((id) => {
    const c = getVertex(r.entry.anchor.snapshot.vertices, id)?.coordinate;
    return `${String(id)}@${String(c?.lon)},${String(c?.lat)}`;
  });
}
export const issues = (root: DomainProject): readonly string[] =>
  checkConsistency(root, CAL).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);
