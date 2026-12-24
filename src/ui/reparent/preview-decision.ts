import { PARENT_DECISION, type ParentDecision } from '../../domain/affiliation/decision';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';

// B466: 名前・種別は構造試行の鍵から外す。確定へこの仮名を渡さない。
// 直轄領の仮名は、この確定で上書きが効く区間を結果の中で識別するためだけに使う。
export const PREVIEW_AGGREGATE_NAME = '__B466_PREVIEW_AGGREGATE__';
export const PREVIEW_DIRECT_DOMAIN_NAME = '__B466_PREVIEW_DIRECT_DOMAIN__';

export interface ReparentCommitOptions {
  readonly directDomainNameOverride?: string;
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /** 直轄領の名前が記録の分割・統合に影響する区分。通常の新しい名前は同じ鍵。 */
  readonly directDomainPreviewKey?: string;
}

/** 新設する集約の段と実在する行き先だけ。表示用の名前・種別を含めない。 */
export function structuralDecision(decision: ParentDecision): ParentDecision {
  return decision.kind === PARENT_DECISION.Create
    ? { kind: decision.kind, spec: { name: PREVIEW_AGGREGATE_NAME }, above: structuralDecision(decision.above) }
    : decision;
}

export function structuralKey(decision: ParentDecision, options: ReparentCommitOptions | undefined): string {
  return JSON.stringify([structuralDecision(decision),options?.carryAcrossAbsence ?? null,options?.directDomainPreviewKey ?? null]);
}

/** 計算済みの差分の表示。名前入力だけでは本番の試行・色の計算を繰り返さない。 */
export type RecordPreviewPresentation =
  | readonly string[]
  | ((decision: ParentDecision, options: ReparentCommitOptions) => readonly string[] | null);
