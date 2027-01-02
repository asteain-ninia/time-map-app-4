// 上位領域にする末端地物から直轄領を作り、作れないときは断りの種類と文を返す。所属変更と結合の案が
// 同じ {@link attemptDirectDomain} を使うので、同じ形なら、操作の名前のほかは同じ文で断る。
//
// ここで作れても、確定（`editing/parent-settle.ts`）が断ることはある。確定は、より新しい年の形も
// 調べる。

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
    /** 上位領域にする面か下位領域が、世界を一周する輪を持つ。 */
    | 'world-circling'
    /** 残りを保存できる形に打ち直せない。確定すると、面積が通知なく変わる。 */
    | 'long-edge'
    /** 残りの面積が合わない。 */
    | 'remainder-mismatch'
    /** 集合演算そのものが断った。 */
    | 'diff-failed'
    /** 元の形や下位領域の和を求められない。直轄領なしで確定すると、元の形が失われる。 */
    | 'internal';
  readonly message: string;
  readonly detail: { readonly featureId: FeatureId; readonly stage: UnresolvedStage };
}

export type DirectDomainAttempt = Exclude<DirectDomainForLeafResult, { readonly kind: 'unresolved' }> | DirectDomainRefusal;

/**
 * `forest` で下位領域を持つ末端地物 `leaf` の直轄領を作る。`operation` は拒否メッセージに入れる
 * 操作の名前、`nameOverride` は直轄領に付ける名前。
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
  // 面の頂点が別の面の辺の途中に乗っていると、目盛りへ丸めた頂点が辺から外れ、残りの面積が
  // 合わなくなる。そのときは、原因と直し方をメッセージにする。元の形を求められないなど、これが
  // 原因でない段階では出さない。拒否の種類は変えない。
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
