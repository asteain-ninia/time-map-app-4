// 所属変更の確定が、**後の年の形から直轄領を作れない**ときに投げる断り。
//
// 行き先が形を持つ末端なら、確定は行き先を「子を持つ全部の年」で集約地物 ＋ 直轄領に作り替える
// （`editing/apply-proposal.ts` の手順 3c。`promotion/materialize-over-time.ts`）。確定の年の形は提案の
// 段（`affiliation/proposal.ts`）が先に確かめて専用の文で断るが、後の年の形はここで初めて見る。
// 作れない年が 1 つでもあれば確定させない（形を持ったまま子を持つ末端を黙って残さない）。
//
// 確定の口（`applyProposal`）は値を返す約束で断りを返せないので、この型を投げ、画面の側の守り
// （`ui/consistency-binding.ts` の `rejectionOfThrow`）が年と地物の名前を入れた文の断りに変える。
// ほかの例外は今までどおり「内部エラー」の断りになる。

import { featureDisplayName } from '../feature';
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
  /** 止まった段（開発者向け。文には出さない）。 */
  readonly stage: DirectDomainOverTimeFailure['stage'];
  /**
   * その年に、面情報の頂点が別の面情報の辺の途中に乗っている所があれば、その 2 つの面情報のその年の表示名
   * （B198。文はこの原因と直し方を言う）。
   */
  readonly midEdge: { readonly vertexOwnerName: string; readonly edgeOwnerName: string } | undefined;

  constructor(
    featureId: FeatureId,
    featureName: string,
    at: TimePoint,
    stage: DirectDomainOverTimeFailure['stage'],
    contact?: MidEdgeContact,
  ) {
    super(
      `U44: affiliation could not materialize the direct domain of ${idToString(featureId)} at ${JSON.stringify(at)} (${stage})`,
    );
    this.name = 'AffiliationDirectDomainError';
    this.featureId = featureId;
    this.featureName = featureName;
    this.at = at;
    this.stage = stage;
    this.midEdge =
      contact === undefined
        ? undefined
        : {
            vertexOwnerName: featureDisplayName(contact.vertexOwner),
            edgeOwnerName: featureDisplayName(contact.edgeOwner),
          };
  }
}
