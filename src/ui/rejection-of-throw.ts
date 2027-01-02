// 確定処理の例外を、画面に出せる断りに変える。すべての年からの削除がバインディングの全体を読み
// 込まないよう、ここに分ける。

import {
  PROCESS_STATUS,
  REJECTION_KIND,
  MSG_INTERNAL_ERROR,
  type RejectedResult,
} from '../domain/consistency/index';
import { AffiliationDirectDomainError } from '../domain/affiliation/direct-domain-refusal';
import { AffiliationParentCycleError } from '../domain/affiliation/parent-cycle-refusal';
import { AnchorEditParentRefusedError } from '../domain/editing/apply-anchor-edit';
import {
  msgAffiliationCommitYearDirectDomain,
  msgAffiliationLaterDirectDomain,
  msgAffiliationMidEdgeVertex,
  msgAffiliationParentCycle,
  msgNewFeatureStaysDirectDomain,
} from '../domain/affiliation/messages';
import { MergeLaterShapeError } from '../domain/merge/later-shape-refusal';
import { msgMergeLaterShape, msgMergeParentCycle } from '../domain/merge/messages';
import { MergeParentCycleError } from '../domain/merge/parent-cycle-refusal';
import { formatTimePoint } from './timeline/time-display';
import { JunctionVertexDeleteError } from '../domain/editing/junction-delete-refusal';
import { ShareLandingCollapseError } from '../domain/editing/share-landing-refusal';
import { APP_STRINGS } from './shell/strings';

// アプリの診断ログに接続する窓口。画面を持たないドメイン検査はこれがなくても動作する。
let unexpectedCommitErrorReporter: ((error: unknown) => void) | undefined;

/** アプリの1つの診断ログへ確定の例外を渡す。アプリを閉じるときは解除する。 */
export function setUnexpectedCommitErrorReporter(report: (error: unknown) => void): () => void {
  unexpectedCommitErrorReporter = report;
  return () => {
    if (unexpectedCommitErrorReporter === report) unexpectedCommitErrorReporter = undefined;
  };
}

/**
 * 確定処理の例外を断りに変える。`consistency-binding.ts` の `runGuarded` と `runStepped` も
 * 使う。
 *
 * 利用者が直せる原因の例外は、年と地物の名前を入れた文で断る。面の頂点が別の面の辺の途中に
 * 乗っているために直轄領を作れないときは、2 つの面の名前と直し方を言う。作れない年が、
 * 画面に出ている確定の年なら（`atCommitYear`）、年は言わない。
 *
 * ほかは想定外なので、報告の案内を付けた「内部エラー」の断りにする。
 */
export function rejectionOfThrow(error: unknown): RejectedResult {
  if (error instanceof ShareLandingCollapseError) {
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: error.container === 'line'
        ? APP_STRINGS.vertexShareRefusedSameLine(error.featureName)
        : APP_STRINGS.vertexShareRefusedSameRing(error.featureName),
      detail: error.message,
    };
  }
  if (error instanceof JunctionVertexDeleteError) {
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: APP_STRINGS.vertexDeleteRefusedJunction(formatTimePoint(error.at)),
      detail: error.message,
    };
  }
  // 「錨編集」で上位領域を写せない（その年に存在しないか、移す地物の下に入る）。メッセージは
  // 所属変更が拒否されたときと同じ。
  if (error instanceof AnchorEditParentRefusedError) {
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: error.message,
    };
  }
  if (error instanceof AffiliationDirectDomainError) {
    const year = error.atCommitYear ? undefined : formatTimePoint(error.at);
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message:
        error.midEdge !== undefined
          ? msgAffiliationMidEdgeVertex(error.midEdge.vertexOwnerName, error.midEdge.edgeOwnerName, year, error.operation)
          : year === undefined
            ? msgAffiliationCommitYearDirectDomain(error.featureName, error.operation)
            : error.newFeatureStays
              ? msgNewFeatureStaysDirectDomain(year, error.featureName, error.operation)
              : msgAffiliationLaterDirectDomain(year, error.featureName, error.operation),
      detail: error.message,
    };
  }
  if (error instanceof AffiliationParentCycleError) {
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: msgAffiliationParentCycle(formatTimePoint(error.at), error.targetName, error.destinationName),
      detail: error.message,
    };
  }
  if (error instanceof MergeParentCycleError) {
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: msgMergeParentCycle(formatTimePoint(error.at), error.parentName),
      detail: error.message,
    };
  }
  if (error instanceof MergeLaterShapeError) {
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: msgMergeLaterShape(formatTimePoint(error.at), error.names),
      detail: error.message,
    };
  }
  // 利用者が直せる既知の拒否は上で返した。想定外のものだけ、原因を診断ログに残す。
  try {
    unexpectedCommitErrorReporter?.(error);
  } catch {
    // 診断ログの失敗で、もとの確定の断りを失わない。
  }
  return {
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.Internal,
    message: MSG_INTERNAL_ERROR,
    detail: error instanceof Error ? error.message : String(error),
  };
}

