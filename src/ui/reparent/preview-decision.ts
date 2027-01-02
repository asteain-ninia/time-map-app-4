import { PARENT_DECISION, type ParentDecision } from '../../domain/affiliation/decision';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import type { TimeInterval } from '../../domain/affiliation/series-intervals';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

// 確定を試すときの仮の名前。確定には渡さない。直轄領の仮の名前は、名前を付ける区間を、
// 結果の中で見分けるために使う。
export const PREVIEW_AGGREGATE_NAME = '__B466_PREVIEW_AGGREGATE__';
export const PREVIEW_DIRECT_DOMAIN_NAME = '__B466_PREVIEW_DIRECT_DOMAIN__';

export interface ReparentCommitOptions {
  readonly directDomainNameOverride?: string;
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /** 直轄領の名前が記録の分割・統合に影響する区分。ふつうの新しい名前は同じキーになる。 */
  readonly directDomainPreviewKey?: string;
}

/** 新しく作る集約地物と、既存の移動先だけ。表示用の名前・種別は含めない。 */
export function structuralDecision(decision: ParentDecision): ParentDecision {
  return decision.kind === PARENT_DECISION.Create
    ? { kind: decision.kind, spec: { name: PREVIEW_AGGREGATE_NAME }, above: structuralDecision(decision.above) }
    : decision;
}

export function structuralKey(decision: ParentDecision, options: ReparentCommitOptions | undefined): string {
  return JSON.stringify([structuralDecision(decision),options?.carryAcrossAbsence ?? null,options?.directDomainPreviewKey ?? null]);
}

/** 確定を試した後の記録にある直轄領の名前と、それが適用される今回の区間。 */
export interface DirectDomainNamePeriod extends TimeInterval {
  readonly name: string;
  readonly startsAtConfirmation: boolean;
}

/** 確定を試して分かった変化。 */
export interface ReparentOutcome {
  /** 確定の年に直轄領を持つ上位領域。残りの領域が生じるかを、起きる前に判定するのに使う。 */
  readonly directDomainOwners: ReadonlySet<FeatureId>;
  /** 作り替える末端地物ごとの、今回指定する直轄領の名前が効く区間。 */
  readonly directDomainNamePeriods: ReadonlyMap<FeatureId, readonly DirectDomainNamePeriod[]>;
  /**
   * 移す地物の記録のうち、確定するとより古い年の記録に統合されて無くなる記録の開始年。引き継ぐ
   * 年としては予告しない。
   */
  readonly removedRecords: ReadonlyMap<FeatureId, readonly TimePoint[]>;
  /** 存在・種類の変化の文。 */
  readonly lines: readonly string[];
}

/** 確定の試行が、重なりの解決で止まったときの予告。拒否されたとき（null）と区別する。 */
export interface PreviewNeedsOverlapResolution {
  /** どの地物を残しても変わらない、終わる年の文。 */
  readonly settledLines: readonly string[];
}

export function needsOverlapResolution(value: object): value is PreviewNeedsOverlapResolution {
  return 'settledLines' in value;
}

/** 計算済みの差分の表示。名前入力だけでは本番の試行・色の計算を繰り返さない。 */
export type RecordPreviewPresentation =
  | readonly string[]
  | PreviewNeedsOverlapResolution
  | {
      readonly records: (decision: ParentDecision, options: ReparentCommitOptions) => readonly string[] | null;
      readonly outcome: ReparentOutcome;
    };
