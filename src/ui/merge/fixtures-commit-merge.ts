// 結合の検査で使う、記録の組み立てと、画面と同じ確定（結合の提案 → `createLiveMergeBinding`）。

import { expect } from 'vitest';

import { PARENT_DECISION, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import type { Feature, LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { PROPERTY_DECISION, propertyInherit } from '../../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../../domain/merge/index';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  projectsEqual,
  serialize,
  type DomainProject,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';
import { createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { buildEmptyProject } from '../file-ops/save-context';
import { existingFeaturesAt, featuresAt, verticesAt } from '../live-lookup';
import { mergeOnScreen } from '../../test-support/screen-proposals';

export const calendar = getCalendar('gregorian');
export const Y = timePointYear;
export type Histories = DomainProject['histories'];
export const project = (histories: Histories): DomainProject => ({ ...buildEmptyProject(), histories });

/** `at` に `targetIds` を結合し、結果地物 R を `decision` の下に置いて確定した記録。`propertySource` はプロパティの引き継ぎ元（無ければ新しく入力）。`endWithChildren` は下位領域の終了の選択。 */
export function commitMerge(
  root: DomainProject,
  targetIds: readonly string[],
  carryAcrossAbsence?: CarryAcrossAbsence,
  decision: ParentDecision = parentNone,
  at = Y(1000),
  propertySource?: string,
  endWithChildren?: boolean,
): DomainProject {
  let minted = 0;
  const next = (prefix: string): string => `${prefix}-${String((minted += 1))}`;
  // 新しい上位領域を作るなら、提案は上位領域の番号を先に採る。
  const featureIds = decision.kind === PARENT_DECISION.Create ? ['F', 'R'] : ['R'];
  const ids = {
    nextFeatureId: () => asFeatureId(featureIds.shift() ?? next('extra')),
    nextVertexId: () => asVertexId(next('merged-v')),
    nextRingId: () => asRingId(next('merged-r')),
  };
  const built = mergeOnScreen(root, at, {
    features: existingFeaturesAt(root, at),
    vertices: verticesAt(root, at),
    targetIds: targetIds.map(fid),
    parentDecision: decision,
    propertyDecision: propertySource !== undefined ? propertyInherit(fid(propertySource)) : {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('R', 0, 1), color: createColorInfo(true, '#102030', '#405060', '#708090') },
    },
    ids,
    ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }),
    ...(endWithChildren === undefined ? {} : { endWithChildren }),
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error(`合体の提案が断られた: ${JSON.stringify(built)}`);
  const result = createLiveMergeBinding({ getRoot: () => root as DomainRoot, ...ids }).startProcess(
    toMergeEditProposal(built.proposal, at),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result.status)}`);
  return result.state;
}

/** その年に存在する地物の「id^読まれる上位領域」（直轄領は、番号が替わるので `直^上位領域`。並べ替え済み）。 */
export function standing(root: DomainProject, year: number): string[] {
  const features = featuresAt(root, Y(year));
  const ids = new Set(features.map((f) => f.id));
  return features
    .map((f) => {
      const name = f.kind === 'leaf' && f.directDomain === true ? '直' : String(f.id);
      return `${name}^${f.parentId !== undefined && ids.has(f.parentId) ? String(f.parentId) : '-'}`;
    })
    .sort();
}

/** データ整合性チェックも保存の前の確認も何も言わず、保存して開き直しても同じ。 */
export function expectClean(root: DomainProject): void {
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, calendar)).toEqual([]);
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
  const again = manifestToProject(parsed.manifest);
  expect(checkConsistency(again, calendar).inconsistencies).toEqual([]);
  expect(projectsEqual(again, root)).toBe(true);
}

export type Drawn = { readonly feature: Feature; readonly vertices: readonly Vertex[] };
/** 地物 `id` の記録（始まりの年・終わりの年・中身。中身が null なら、形の無い歴史の錨）。 */
export function rec(id: string, ...entries: readonly (readonly [number, number | undefined, Drawn | null])[]): Histories[number] {
  return history(
    id,
    entries.map(([year, end, drawn]) => ({
      year,
      ...(end === undefined ? {} : { end }),
      features: drawn === null ? [] : [drawn.feature],
      vertices: drawn === null ? [] : [...drawn.vertices],
    })),
  );
}
export const agg = (id: string, parent?: string): Drawn => ({ feature: aggregate(id, parent), vertices: [] });
export const tile = (id: string, column: number, parent?: string): Drawn => leafTile(id, column * 10, 0, 10, 10, parent);
export const direct = (id: string, column: number, parent: string): Drawn => {
  const drawn = leafTile(id, column * 10, 0, 10, 10, parent);
  return { ...drawn, feature: { ...(drawn.feature as LeafFeature), directDomain: true } };
};

