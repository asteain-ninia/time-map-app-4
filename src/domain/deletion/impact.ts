// U31 deletion — 「消す前に何が起きるかを見せる」ための説明器（設計書 §A.3 / §N-3）。
//
// 所有者の裁定（2026-09-03）は **削除＝その地物の錨をすべて消し、子は最上位へ昇格させる**
// で、条件は「**消す前に影響を見せる**」ことである。判定関数（{@link judgeDeletion} /
// {@link isDeletable} / {@link hasReferencesInAnchor}）は 1 度も呼ばれておらず（G-16）、
// 画面には「よろしいですか？」しか出ていなかった。
//
// この module は **判定を説明へ翻訳する 1 か所**である。方針そのもの（掃除して消すか、
// 参照があれば断るか）には触れない —— 数え上げた結果を返すだけなので、裁定がどちらへ
// 転んでも画面を作り直さずに済む（§A.3 の「方針中立の UI 契約」）。
//
// 文言は持たない（`messages.ts` と UI 側の責務）。ここが返すのは **機械可読な数と ID** で、
// 恒久文書へ数を書き写さない規約（開発ガイド §2.6）と同じ理由で、画面の文もこの結果から
// 組み立てる。
//
// 対象のほかに居なくなる集約地物（連鎖）は、ここでは数えない。確定の結果の記録から `cascade.ts` の
// `deletionCascadeBetween` が、削除の前後の存在の差として数える（B293）。

import { intersectIntervals } from '../affiliation/series-intervals';
import { FEATURE_KIND, referencedVertexIds, type Feature } from '../feature';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { buildForest, directChildIds } from '../hierarchy/forest';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';

import { judgeDeletion, referencesInAnchor, type DeleteVerdict } from './eligibility';

/**
 * 削除の影響（§A.3 のダイアログに出す材料）。**件数と ID だけ**を持ち、文は持たない。
 */
export interface DeletionImpact {
  readonly targetId: FeatureId;
  /**
   * 対象自身の系列の錨が始まる時点（系列の並びのまま。古い順）。**集約地物の下位領域（自分の履歴を持たない
   * 地物）では空**になる —— そのときは「歴史は親が持っています」と画面が言う。
   * 呼び出し側が対象の系列の開始時刻を渡す（U31 は系列の並びを持たない）。
   */
  readonly ownAnchorStarts: readonly TimePoint[];
  /** 対象が自分の形として参照している頂点の数（全錨を通した相異なる頂点 ID の数）。 */
  readonly vertexCount: number;
  /**
   * そのうち **この地物だけが使っていた**頂点の数（司令塔の決定 (5)）。隣の地物と
   * 共有している頂点は数えない ―― 共有頂点は削除後も相手が参照し続けるので、一緒に
   * 消えるのは独り占めしていた分だけである（B40 の直しから、頂点の体も表から消える）。
   */
  readonly soleVertexCount: number;
  /** 対象は自分の形を持つか（false＝集約地物なので頂点 0 個が正しい姿）。 */
  readonly ownsShape: boolean;
  /**
   * 対象とともに存在し、どこかの年で対象を実効の上位領域としている地物（＝削除で、**対象の下位領域である年だけ
   * 最上位へ移る**下位領域）。全錨を横断して和を取る（教訓 5.21: 1 時点だけ見ない）。
   */
  readonly promotedChildIds: readonly FeatureId[];
  /** 掃除して消せるか（{@link judgeDeletion} の判定をそのまま持つ）。 */
  readonly verdict: DeleteVerdict;
}

/**
 * `targetId` を全部の年から消したときに何が起きるかを数える（純粋）。`before` は削除の前の記録、`after` は削除の後の
 * 記録（`deleteFeatureFromHistories` の結果。組めなかったときは `null`）。
 *
 * - 錨: 対象自身の系列の始まり（`ownAnchorStarts` は呼び出し側が渡す）。
 * - 頂点: 全錨を通して対象が参照している相異なる頂点の数。
 * - 昇格する下位領域: 対象と実際に一緒に存在し、どこかの年で対象を親としている地物の和。
 * - 判定: {@link judgeDeletion} をそのまま持つ（確定が書くのと同じ記録で判定する＝教訓 5.26）。
 */
export function describeDeletionImpact(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[] | null,
  targetId: FeatureId,
  calendar: Calendar,
  ownAnchorStarts: readonly TimePoint[] = [],
): DeletionImpact {
  const promoted = new Set<FeatureId>();
  const vertexIds = new Set<VertexId>();
  const otherVertexIds = new Set<VertexId>();
  let ownsShape = false;

  for (const { anchor } of before.flatMap((h) => h.series.entries)) {
    const features = anchor.snapshot.features;
    const target = features.find((f) => f.id === targetId);
    if (target !== undefined) {
      if (target.kind !== FEATURE_KIND.Aggregate) ownsShape = true;
      for (const v of referencedVertexIds(target)) vertexIds.add(v);
    }
    // 共有の判定のため、対象以外が参照している頂点も同じ走査で集める（決定 (5)）。
    for (const f of features) {
      if (f.id === targetId) continue;
      for (const v of referencedVertexIds(f)) otherVertexIds.add(v);
    }
    // 記録の所属から候補を集める。ここでの並びを保ち、実効の所属を下で絞る（B259）。
    // 双方向の列挙を再実装せず、同じ関数を通す（教訓 5.21 / 単一の真実源）。
    for (const id of referencesInAnchor(features, targetId).childRefs) promoted.add(id);
  }

  // 記録が指しているだけでは下位領域にならない。対象とその地物が、所属の記録の区間の中で一緒に存在する年が 1 つも
  // 無い候補は、件数にも名前にも出さない（B259）。
  if (promoted.size > 0) {
    const index = existenceIndexOf(before, calendar);
    const present = existenceIntervals(index, targetId);
    const existing = new Set<FeatureId>();
    for (const { childId, span } of index.pointingAt.get(targetId) ?? []) {
      if (existing.has(childId)) continue;
      const together = intersectIntervals([span.interval], present, calendar);
      if (together.length > 0 && intersectIntervals(together, existenceIntervals(index, childId), calendar).length > 0) {
        existing.add(childId);
      }
    }
    for (const id of promoted) if (!existing.has(id)) promoted.delete(id);
  }

  return {
    targetId,
    ownAnchorStarts,
    vertexCount: vertexIds.size,
    soleVertexCount: [...vertexIds].filter((v) => !otherVertexIds.has(v)).length,
    ownsShape,
    promotedChildIds: [...promoted],
    verdict: judgeDeletion(before, after, targetId, calendar),
  };
}

/**
 * 「その年に、この地物の直接の下位領域は何件か」。影響ダイアログの見出し
 * （「下位領域 60 件（…）は、この地物の下位領域である年だけ、最上位になります」）の脇に、いま見ている年の件数を
 * 出すために使う。全錨の和（{@link DeletionImpact.promotedChildIds}）とは別物である。
 */
export function directChildCountAt(features: readonly Feature[], targetId: FeatureId): number {
  return directChildIds(buildForest(features), targetId).length;
}
