// 検査専用: 所属変更を、ツール（`useReparentTool` の `prepareProposal`）と同じ作り方の提案で、本物の
// バインディング（`createLiveAffiliationBinding`）に通す。提案で読み取る地物は、その年に存在する地物に、行き
// 先がその年に存在しない集約地物ならそれと上の存在しない集約地物を足したもの（`featuresWithDestination`）。

import { featuresWithDestination } from '../../domain/affiliation/candidates';
import type { ParentDecision } from '../../domain/affiliation/decision';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import { gainingParentId } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import type { TimePoint } from '../../domain/time/time-point';
import { createLiveAffiliationBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { existingFeaturesAt, recordedFeaturesAt, verticesAt } from '../live-lookup';

/** 所属変更の提案が断られた。 */
export class ProposalRefusedError extends Error {}

/**
 * `at` の年に `targetIds` を `decision` の行き先へ移す確定処理を開始する。提案が拒否された場合は、その
 * 理由を例外として投げる。`carryAcrossAbsence` は、確認画面の「存在しない期間を越えて引き継ぐか」の選択
 * （省略時は越える）。
 */
export function startMove(
  root: DomainProject,
  at: TimePoint,
  targetIds: readonly FeatureId[],
  decision: ParentDecision,
  carryAcrossAbsence?: CarryAcrossAbsence,
): ProcessResult<DomainRoot> {
  const features = featuresWithDestination(existingFeaturesAt(root, at), recordedFeaturesAt(root, at), gainingParentId(decision));
  const built = buildAffiliationProposalForTargets(features, targetIds, decision, {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    reservedIds: collectRawIds(root),
    vertexStore: verticesAt(root, at),
    ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }),
  });
  if (built.status !== 'proposal') throw new ProposalRefusedError(`所属変更の提案が断られた: ${JSON.stringify(built)}`);
  let minted = 0;
  return createLiveAffiliationBinding({
    getRoot: () => root as DomainRoot,
    nextVertexId: () => asVertexId(`moved-v-${String((minted += 1))}`),
    nextRingId: () => asRingId(`moved-r-${String((minted += 1))}`),
  }).startProcess(toAffiliationEditProposal(built.proposal, at));
}

/** {@link startMove} が確定した後の記録。確定しなければ投げる。 */
export function commitMove(
  root: DomainProject,
  at: TimePoint,
  targetIds: readonly FeatureId[],
  decision: ParentDecision,
  carryAcrossAbsence?: CarryAcrossAbsence,
): DomainProject {
  const result = startMove(root, at, targetIds, decision, carryAcrossAbsence);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result.status)}`);
  return result.state;
}
