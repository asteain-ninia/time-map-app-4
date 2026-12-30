// 削除の影響を、件数と id で求める。文は画面の側が作る。ほかに存在しなくなる集約地物は、
// `cascade.ts` の `deletionCascadeBetween` が求める。

import { intersectIntervals } from '../affiliation/series-intervals';
import { FEATURE_KIND, referencedVertexIds } from '../feature';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';

import { childRefsInAnchor, judgeDeletion, type DeleteVerdict } from './eligibility';

/** 削除の影響（件数と id）。 */
export interface DeletionImpact {
  readonly targetId: FeatureId;
  /** 削除する地物の歴史の錨の開始（古い順）。呼び手が渡す。 */
  readonly ownAnchorStarts: readonly TimePoint[];
  /** 対象が自分の形として参照している頂点の数（全錨を通した相異なる頂点 ID の数）。 */
  readonly vertexCount: number;
  /** この地物だけが使う頂点の数。共有している頂点は、削除しても消えない。 */
  readonly soleVertexCount: number;
  /** 対象は自分の形を持つか（false＝集約地物なので頂点 0 個が正しい姿）。 */
  readonly ownsShape: boolean;
  /** どこかの年にこの地物の下位領域である地物。削除すると、その年だけ最上位になる。 */
  readonly promotedChildIds: readonly FeatureId[];
  /** 掃除して消せるか（{@link judgeDeletion} の判定をそのまま持つ）。 */
  readonly verdict: DeleteVerdict;
}

/**
 * `targetId` を全部の年から消したときの影響を求める。`before` は削除の前、`after` は確定と同じ
 * 処理（`deleteFeatureFromHistories`）をした後の記録で、組み立てられなければ `null`。頂点は、
 * 全部の年を通して使う、相異なるものを数える。判定は {@link judgeDeletion} の結果をそのまま
 * 持つ。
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
    // 共有の判定のため、対象以外が参照している頂点も同じ走査で集める。
    for (const f of features) {
      if (f.id === targetId) continue;
      for (const v of referencedVertexIds(f)) otherVertexIds.add(v);
    }
    // まず記録の所属から候補を集め、後で、実際に下位領域である年があるかで絞る。
    for (const id of childRefsInAnchor(features, targetId)) promoted.add(id);
  }

  // 記録が指しているだけでは下位領域ではない。一緒に存在する年が 1 つも無い候補は除く。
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
