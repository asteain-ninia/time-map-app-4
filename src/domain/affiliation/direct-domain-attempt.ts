// 上位領域にする末端地物から直轄領を作り、作れないときは断りの種別と文を返す。
//
// 所属変更の提案（`affiliation/proposal.ts`）と結合の提案（`merge/proposal.ts`）が同じ 1 本を使う（B274）。同じ形なら、
// どちらの操作でも同じ段で、同じ文で断る。文で変わるのは操作の名前だけである。
//
// ここで作れても、確定の作り替え（`editing/parent-settle.ts`）が断ることはある。確定は後の年の形も見て、検査も多い。
// 純粋。

import { featureDisplayName, type LeafFeature } from '../feature';
import { directChildIds, type Forest } from '../hierarchy/forest';
import type { FeatureId } from '../ids';
import {
  buildDirectDomainForLeaf,
  findMidEdgeContact,
  stageMayComeFromMidEdge,
  type DirectDomainForLeafResult,
  type DirectDomainMintPorts,
} from '../promotion';
import type { VertexStore } from '../vertex';
import {
  MSG_AFFILIATION_DIFF_FAILED,
  MSG_AFFILIATION_INTERNAL,
  MSG_AFFILIATION_LONG_EDGE,
  MSG_AFFILIATION_REMAINDER_MISMATCH,
  MSG_AFFILIATION_WORLD_CIRCLING,
  msgAffiliationMidEdgeVertex,
} from './messages';

type UnresolvedStage = Extract<DirectDomainForLeafResult, { readonly kind: 'unresolved' }>['stage'];

/** 直轄領を作れない断り。 */
export interface DirectDomainRefusal {
  readonly kind: 'refused';
  readonly reason:
    /** 上位領域にする面か下位領域が、世界を一周する輪を持つ（技術方針 §6.27）。 */
    | 'world-circling'
    /** 残りを保存できる形に打ち直せない。確定すると面積が黙って変わる（B105）。 */
    | 'long-edge'
    /** 残りの面積が合わない（B110）。 */
    | 'remainder-mismatch'
    /** 集合演算そのものが断った。 */
    | 'diff-failed'
    /** 元の形・下位領域の和を解けない。直轄領なしで確定すると、元の形が失われる（教訓 5.26）。 */
    | 'internal';
  readonly message: string;
  readonly detail: { readonly featureId: FeatureId; readonly stage: UnresolvedStage };
}

export type DirectDomainAttempt = Exclude<DirectDomainForLeafResult, { readonly kind: 'unresolved' }> | DirectDomainRefusal;

/**
 * `leaf`（`forest` で下位領域を持つ末端地物）の直轄領を作成する。`operation` は拒否時のメッセージに
 * 含める操作名、`nameOverride` は直轄領に付ける名前。
 */
export function attemptDirectDomain(
  leaf: LeafFeature,
  forest: Forest,
  store: VertexStore,
  ports: DirectDomainMintPorts,
  operation: string,
  nameOverride?: string,
): DirectDomainAttempt {
  const childIds = directChildIds(forest, leaf.id);
  const result = buildDirectDomainForLeaf(leaf, forest, childIds, store, ports, nameOverride);
  if (result.kind !== 'unresolved') return result;
  const { stage } = result;
  const refuse = (reason: DirectDomainRefusal['reason'], message: string): DirectDomainRefusal => ({
    kind: 'refused',
    reason,
    message,
    detail: { featureId: leaf.id, stage },
  });
  if (stage === 'world-circling') return refuse('world-circling', MSG_AFFILIATION_WORLD_CIRCLING);
  if (stage === 'long-edge') return refuse('long-edge', MSG_AFFILIATION_LONG_EDGE);
  // 面情報の頂点が別の面情報の辺の途中に乗っている形（T 字）なら、その原因と直し方を示す（B198。目盛りへ丸めた
  // 頂点が相手の辺から外れ、残りの面積が合わない）。元の形が解けないなど、T 字が原因でない段階では示さない。
  // 拒否の種別は段階のままにする。
  const contact = stageMayComeFromMidEdge(stage) ? findMidEdgeContact(leaf, forest, childIds, store) : undefined;
  const message = (fallback: string): string =>
    contact === undefined
      ? fallback
      : msgAffiliationMidEdgeVertex(
          featureDisplayName(contact.vertexOwner),
          featureDisplayName(contact.edgeOwner),
          undefined,
          operation,
        );
  // 半周の形とは限らないので、長い辺の文を使わない。
  if (stage === 'area-mismatch' || stage === 'add-up') {
    return refuse('remainder-mismatch', message(MSG_AFFILIATION_REMAINDER_MISMATCH));
  }
  // 残りの形を計算できない。面積の話ではないので、文を分ける。
  if (stage === 'diff') return refuse('diff-failed', message(MSG_AFFILIATION_DIFF_FAILED));
  return refuse('internal', message(MSG_AFFILIATION_INTERNAL));
}
