// 重なりの解決で削った面情報の、より新しい年の形にできる長い辺（経度の差 180 度以上。B626。技術方針 §6.8）。
//
// 削った面情報は、残した地物の頂点へ揃え、その頂点のより新しい年の移動に追従する。追従した形の長い辺は、保存されている
// 座標では反対回りの短い辺に見える。同じ解決がその年をさらに削ると、反対回りに読んだ土地から普通の輪ができ、確定する形
// だけを見る検査では分からない。そこで、追従した所で削った形と比べて長い辺を覚える。

import type { Calendar } from '../domain/time/calendar';
import type { TimePoint } from '../domain/time/time-point';
import { compare as compareTime } from '../domain/time/normalized';
import type { DomainProject } from '../domain/persistence/index';
import type { FeatureId, VertexId } from '../domain/ids';
import type { LeafFeature } from '../domain/feature';
import { ringCoordinates } from '../domain/geometry/ring-flaws';
import { introducedLongEdgeStartIndexes } from '../domain/geo/long-edge';
import { findHistoryIn } from '../domain/editing/containing-history';
import { featureByIdAt } from './live-lookup';
import { gateViolation, RING_BREAK, type RingHierarchyGateViolation } from './ring-hierarchy-gate';

/** 追従でできた長い辺 1 本。`ends` はその年の形での両端の頂点。 */
interface FollowedLongEdge {
  readonly feature: LeafFeature;
  readonly at: TimePoint;
  readonly ends: readonly [VertexId, VertexId];
}

/** 1 回の確定の手続きの間、追従でできた長い辺を覚える。 */
export class FollowedLongEdges {
  private found: FollowedLongEdge[] = [];
  /** その年の形を、もう重なりの解決が読んだ長い辺。後の形に残っていなくても断る。 */
  private read: FollowedLongEdge[] = [];

  constructor(private readonly calendar: Calendar) {}

  reset(): void {
    this.found = [];
    this.read = [];
  }

  /** 削り直しで捨てる試しの前の状態へ戻す口。 */
  checkpoint(): () => void {
    const { found, read } = this;
    this.found = [...found];
    this.read = [...read];
    return () => {
      this.found = found;
      this.read = read;
    };
  }

  /** `time` の年に削った形 `trimmed` を書いた根 `written` と、その頂点の追従まで終えた根 `followed` を比べる。 */
  record(written: DomainProject, followed: DomainProject, trimmed: LeafFeature, time: TimePoint): void {
    if (written === followed) return;
    const base = findHistoryIn(written.histories, trimmed.id)?.history.series.entries ?? [];
    const own = base.find((entry) => compareTime(entry.start, time, this.calendar) === 0);
    if (own === undefined) return;
    for (const entry of findHistoryIn(followed.histories, trimmed.id)?.history.series.entries ?? []) {
      if (compareTime(entry.start, time, this.calendar) <= 0 || base.includes(entry)) continue;
      const feature = entry.anchor.snapshot.features.find((f) => f.id === trimmed.id);
      if (feature?.kind !== 'leaf') continue;
      for (const ring of feature.shape.rings) {
        const prior = trimmed.shape.rings.find((r) => r.id === ring.id);
        if (prior === undefined) continue;
        const before = ringCoordinates(prior.vertexIds, own.anchor.snapshot.vertices);
        const after = ringCoordinates(ring.vertexIds, entry.anchor.snapshot.vertices);
        if (before === undefined || after === undefined) continue;
        // 追従は並びを変えずに番号と座標だけを替えるので、長さが同じなら、同じ位置の番号が前の番号。
        const previousIdOf =
          prior.vertexIds.length === ring.vertexIds.length
            ? new Map(ring.vertexIds.map((id, i) => [id, prior.vertexIds[i]!]))
            : undefined;
        const starts = introducedLongEdgeStartIndexes(
          { ids: prior.vertexIds, coordinates: before },
          { ids: ring.vertexIds, coordinates: after },
          true,
          { circling: ring.circlingSide !== undefined, ...(previousIdOf === undefined ? {} : { previousIdOf }) },
        );
        for (const i of starts) {
          const ends = [ring.vertexIds[i]!, ring.vertexIds[(i + 1) % ring.vertexIds.length]!] as const;
          this.found.push({ feature, at: entry.start, ends });
        }
      }
    }
  }

  /** 重なりの解決が、`state` の `time` の年の `featureId` の形を読む前に呼ぶ。 */
  noteRead(state: DomainProject, featureId: FeatureId, time: TimePoint): void {
    for (const edge of this.found) {
      if (edge.feature.id !== featureId || compareTime(edge.at, time, this.calendar) !== 0) continue;
      if (heldIn(state, edge)) this.read.push(edge);
    }
  }

  /** 長い辺が `state` に残っているか、もう読まれた面情報の違反。空なら通す。 */
  violations(state: DomainProject): RingHierarchyGateViolation[] {
    const edge = this.read[0] ?? this.found.find((e) => heldIn(state, e));
    if (edge === undefined) return [];
    return [gateViolation(edge.feature, edge.at, [], RING_BREAK.LongEdge, state.histories, this.calendar)];
  }
}

/** 両端の頂点が、その年の同じ輪にまだあるか（間に頂点が入っていてもよい）。 */
function heldIn(state: DomainProject, { feature: noted, at, ends }: FollowedLongEdge): boolean {
  const feature = featureByIdAt(state, at, noted.id);
  return feature?.kind === 'leaf' && feature.shape.rings.some((r) => ends.every((id) => r.vertexIds.includes(id)));
}
