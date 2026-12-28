// 確定処理が投げた例外を、画面に表示できる拒否結果に変換する共通関数（B295）。確定処理の統合
// （consistency-binding）と全期間の削除コマンド生成（delete-feature-command）で同じ文言を使う。
// 削除側が統合モジュール全体を読み込まないよう、ここに分離した。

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

/**
 * 確定の口が投げた例外を断りに変える（`consistency-binding.ts` の `runGuarded` と `runStepped` が
 * 同じ 1 本を使う。片方だけ直すと、競合を解決したあとの確定だけ別の文になる）。
 *
 * 所属変更が後の年の形から直轄領を作れないとき・結合の結果地物の置き場から直轄領を作れないとき
 * （`AffiliationDirectDomainError`）と、結合の結果地物を置く
 * 上位領域が後の年に結果地物の下へ入って所属が輪になるとき（`MergeParentCycleError`。B217）・結合した年より新しい年に
 * 主体を合わせた形を作れないとき（`MergeLaterShapeError`）・所属変更の行き先が
 * 後の年に移す地物の下へ入るとき（`AffiliationParentCycleError`）は、利用者が
 * 直せる入力の問題なので、年と地物の名前を入れた文で「制約に反する」断りにする。直轄領を作れない原因が、
 * 面情報の頂点が別の面情報の辺の途中に乗っている形（B198）なら、その 2 つの名前と直し方を言う。作れなかった年が
 * 確定の年（画面に出ている年）なら、どちらの文も年を言わず「○年へ行って」とも言わない（B198 の (2)。確定の年かは
 * 投げる側が持たせる `atCommitYear`）。同じ輪・線の2頂点を吸着で1つにする形（B483）も対象の地物が分かる制約の断りにする。
 * ほかは想定外なので、今までどおり「内部エラー」の断り（開発者へ報告の案内）にする。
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
  // 錨編集で上位領域を写せない（その年に存在しない・移す地物の下に入る）。文は所属変更の断りと同じもの。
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
  return {
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.Internal,
    message: MSG_INTERNAL_ERROR,
    detail: error instanceof Error ? error.message : String(error),
  };
}

