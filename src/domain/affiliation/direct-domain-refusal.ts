// 所属変更の確定と、合体（結合）の確定が、**行き先の形から直轄領を作れない**ときに投げる断り。
//
// 行き先が形を持つ末端なら、確定は行き先を「確定の年から後の、子を持つ年」で集約地物 ＋ 直轄領に作り替える
// （`editing/parent-settle.ts` の `materializeDestinationDirectDomain`。`promotion/materialize-over-time.ts`）。
// 確定の年の形は、どちらの操作も提案の段が先に確かめて専用の文で断る（`affiliation/direct-domain-attempt.ts`）。
// 後の年の形と、提案では作れても確定の作り替えが断る形は、ここで断る。
// 作れない年が 1 つでもあれば確定させない（形を持ったまま子を持つ末端を黙って残さない）。
//
// 確定の口（`applyProposal`）は値を返す約束で断りを返せないので、この型を投げ、画面の側の守り
// （`ui/rejection-of-throw.ts` の `rejectionOfThrow`）が年と地物の名前を入れた文の断りに変える。
// ほかの例外は今までどおり「内部エラー」の断りになる。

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
   * 作れなかった年が **確定の年** かどうか（B198 の (2)）。確定の年は画面に表示されている年なので、拒否の文言には
   * 年を示さず「○年へ行って」とも書かない。確定の年は確定の入口（`materializeDestinationDirectDomain`）だけが
   * 知っているため、例外を投げる箇所で比較して値を持たせる（文言に変換する処理は確定の年を受け取らない）。
   */
  readonly atCommitYear: boolean;
  /** 止まった段（開発者向け。文には出さない）。 */
  readonly stage: DirectDomainOverTimeFailure['stage'];
  /**
   * その年に、面情報の頂点が別の面情報の辺の途中に乗っている箇所があれば、その 2 つの面情報のその年の
   * 表示名（B198。メッセージはこの原因と直し方を示す）。
   */
  readonly midEdge: { readonly vertexOwnerName: string; readonly edgeOwnerName: string } | undefined;
  /** 確定しなかった操作の名前（コマンドの名前。断りの文に入れる。所属変更・結合・分割・穴あけ）。 */
  readonly operation: string;
  /**
   * 分割・穴あけで新しくできた地物が、後の年にもこの地物の下位領域として残るために作り替えようとしたかどうか。
   * 真の場合、断りの文に「別の上位領域を選ぶ」と表示しない（分割・穴あけには上位領域を選ぶ操作がないため）。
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
