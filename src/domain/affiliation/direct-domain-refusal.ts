// 所属変更と合体（結合）の確定で、上位領域の形から直轄領を作れないときに投げる断り。
//
// 確定は、形を持つ上位領域を、下位領域を持つ年だけ、直轄領を持つ集約地物に作り替える
// （`materializeDestinationDirectDomain`）。確定の年の形は、案の段（`direct-domain-attempt.ts`）が
// 先に調べる。ここで断るのは、より新しい年の形と、案では作れても確定で作れなかった形。作れない年が
// 1 つでもあれば、確定しない。
//
// 確定の関数は断りを返せないので、例外にする。`rejectionOfThrow` が、年と地物の名前を入れた文に
// 直す。

import { featureDisplayName } from '../feature';
import { MSG_AFFILIATION_OPERATION_NAME } from './messages';
import type { FeatureId } from '../ids';
import { idToString } from '../ids';
import type { DirectDomainOverTimeFailure } from '../promotion/materialize-over-time';
import type { MidEdgeContact } from '../promotion/mid-edge-contact';
import type { TimePoint } from '../time/time-point';

export class AffiliationDirectDomainError extends Error {
  /** 直轄領を作れなかった地物（行き先。その年の記録では形を持つ末端）。 */
  readonly featureId: FeatureId;
  /** その地物の、その年の表示名。 */
  readonly featureName: string;
  /** 作れなかった年（その形が始まる年）。 */
  readonly at: TimePoint;
  /**
   * 作成できなかったのが確定の年かどうか。画面に表示されている年なので、文では年を示さず、「○年へ
   * 行って」とも案内しない。
   */
  readonly atCommitYear: boolean;
  /** 止まった段（開発者向け。文には出さない）。 */
  readonly stage: DirectDomainOverTimeFailure['stage'];
  /** 面の頂点が別の面の辺の途中に乗っている所があれば、その 2 つの地物の、その年の名前。 */
  readonly midEdge: { readonly vertexOwnerName: string; readonly edgeOwnerName: string } | undefined;
  /** 確定しなかった操作の名前。断りの文に入れる。 */
  readonly operation: string;
  /**
   * 分割・穴あけでできた地物が、より新しい年にもこの地物の下位領域として残るための作り
   * 替えだったか。真なら、「別の上位領域を選ぶ」とは案内しない。どちらの操作にも、上位領域を選ぶ
   * 所が無い。
   */
  readonly newFeatureStays: boolean;

  constructor(
    featureId: FeatureId,
    featureName: string,
    at: TimePoint,
    stage: DirectDomainOverTimeFailure['stage'],
    contact?: MidEdgeContact,
    operation: string = MSG_AFFILIATION_OPERATION_NAME,
    atCommitYear = false,
    newFeatureStays = false,
  ) {
    super(
      `U44: affiliation could not materialize the direct domain of ${idToString(featureId)} at ${JSON.stringify(at)} (${stage})`,
    );
    this.name = 'AffiliationDirectDomainError';
    this.featureId = featureId;
    this.featureName = featureName;
    this.at = at;
    this.atCommitYear = atCommitYear;
    this.stage = stage;
    this.operation = operation;
    this.newFeatureStays = newFeatureStays;
    this.midEdge =
      contact === undefined
        ? undefined
        : {
            vertexOwnerName: featureDisplayName(contact.vertexOwner),
            edgeOwnerName: featureDisplayName(contact.edgeOwner),
          };
  }
}
