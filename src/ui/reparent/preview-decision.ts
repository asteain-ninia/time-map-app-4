import { PARENT_DECISION, type ParentDecision } from '../../domain/affiliation/decision';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

// B466: 名前・種別は構造試行のキーから外す。確定へこの仮名を渡さない。直轄領の仮名は、この確定で
// 上書きが効く区間を結果の中で識別するためだけに使う。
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

/** 試した確定で実際に起きること（{@link reparentOutcome} が前後の記録の差から作る）。 */
export interface ReparentOutcome {
  /** 確定の年に直轄領を持つ上位領域。残りの領域が生じるかを、起きる前に言い切るのに使う。 */
  readonly directDomainOwners: ReadonlySet<FeatureId>;
  /** 移す地物の、確定で前の記録にまとめられるなどして無くなる記録の始まり。引き継ぐ年として表示しない。 */
  readonly removedRecords: ReadonlyMap<FeatureId, readonly TimePoint[]>;
  /** 存在・種類の変化の文。 */
  readonly lines: readonly string[];
}

/**
 * 試しの確定が重なりの解決で止まったことの印（B663）。断られる試し（null）と分ける。記録の差分は残す地物を
 * 選ぶまで決まらないので、確認の画面は差分の代わりに、次に重なりの解決へ進むことを表示する。
 */
export const PREVIEW_NEEDS_OVERLAP_RESOLUTION = { needsOverlapResolution: true } as const;
export type PreviewNeedsOverlapResolution = typeof PREVIEW_NEEDS_OVERLAP_RESOLUTION;

export function needsOverlapResolution(value: object): value is PreviewNeedsOverlapResolution {
  return 'needsOverlapResolution' in value;
}

/** 計算済みの差分の表示。名前入力だけでは本番の試行・色の計算を繰り返さない。 */
export type RecordPreviewPresentation =
  | readonly string[]
  | PreviewNeedsOverlapResolution
  | {
      readonly records: (decision: ParentDecision, options: ReparentCommitOptions) => readonly string[] | null;
      readonly outcome: ReparentOutcome;
    };

/**
 * 試しの確定の結果を、確認の画面の表示にする。確定まで進んだ試しだけを `present` に渡し、重なりの解決で止まった
 * 試しは印のまま、断られた試しは null のまま返す。
 */
export function presentPreviewTrial<Trial extends object>(
  trial: Trial | PreviewNeedsOverlapResolution | null,
  present: (trial: Trial) => RecordPreviewPresentation | null,
): RecordPreviewPresentation | null {
  if (trial === null) return null;
  return needsOverlapResolution(trial) ? trial : present(trial);
}
