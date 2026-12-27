// 重なりの解決で削った面情報の、より新しい年の形にできる長い辺（経度の差 180 度以上。B626。技術方針 §6.8）。
//
// 削った面情報は、残した地物の頂点へ揃え、その頂点のより新しい年の移動に追従する。追従した形の長い辺は、保存されている
// 座標では反対回りの短い辺に見えるので、確定する形だけを見ても分からない。そこで、追従した所で、その年の土地がどの経度の
// 範囲にあるはずかを覚え、確定する形の頂点をその範囲に置き直して辺を測る。
//
// 追従した時点で長い辺があるだけでは断らない。同じ解決がその年をさらに削り、長い辺の無い正しい形になることがある。削っても
// 長い辺が残る年は、解決の前の形へ戻して削り直す（`consistency-resolution.ts`）。それでも残れば、確定を断る。

import type { WorldCoordinate } from '../domain/coordinate';
import type { LeafFeature } from '../domain/feature';
import { hasLongEdge, placedShortWay } from '../domain/geo/long-edge';
import { unwrapRingClosed } from '../domain/geo/seam';
import { ringCoordinates } from '../domain/geometry/ring-flaws';
import type { FeatureId, VertexId } from '../domain/ids';
import { findHistoryIn } from '../domain/editing/containing-history';
import type { DomainProject } from '../domain/persistence/index';
import type { Calendar } from '../domain/time/calendar';
import { compare as compareTime } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { featureByIdAt, verticesOfAt } from './live-lookup';
import { gateViolation, RING_BREAK, type RingHierarchyGateViolation } from './ring-hierarchy-gate';

/** 追従で長い辺ができた輪 1 本。 */
interface FollowedRing {
  readonly featureId: FeatureId;
  readonly at: TimePoint;
  readonly vertexIds: ReadonlySet<VertexId>;
  /** 追従した輪の、連続の経度での範囲の真ん中。 */
  readonly center: WorldCoordinate;
}

/** 1 回の確定の手続きの間、追従で長い辺ができた輪を覚える。 */
export class FollowedLongEdges {
  private rings: readonly FollowedRing[] = [];

  constructor(private readonly calendar: Calendar) {}

  /** 今の覚えを写す。削りを試すときに使い、採る試しだけを {@link adopt} で戻す。 */
  fork(): FollowedLongEdges {
    const copy = new FollowedLongEdges(this.calendar);
    copy.rings = this.rings;
    return copy;
  }

  adopt(tried: FollowedLongEdges): void {
    this.rings = tried.rings;
  }

  /** `at` の年の形を書き替えるので、その年の覚えを捨てる。 */
  forget(featureId: FeatureId, at: TimePoint): void {
    this.rings = this.rings.filter((r) => r.featureId !== featureId || compareTime(r.at, at, this.calendar) !== 0);
  }

  /** `time` の年に削った形 `trimmed` を書いた根 `written` と、その頂点の追従まで終えた根 `followed` を比べる。 */
  record(written: DomainProject, followed: DomainProject, trimmed: LeafFeature, time: TimePoint): void {
    if (written === followed) return;
    const base = findHistoryIn(written.histories, trimmed.id)?.history.series.entries ?? [];
    const own = base.find((entry) => compareTime(entry.start, time, this.calendar) === 0);
    if (own === undefined) return;
    for (const entry of findHistoryIn(followed.histories, trimmed.id)?.history.series.entries ?? []) {
      if (compareTime(entry.start, time, this.calendar) <= 0 || base.includes(entry)) continue;
      this.forget(trimmed.id, entry.start);
      const feature = entry.anchor.snapshot.features.find((f) => f.id === trimmed.id);
      if (feature?.kind !== 'leaf') continue;
      for (const ring of feature.shape.rings) {
        const prior = trimmed.shape.rings.find((r) => r.id === ring.id);
        // 追従は並びを変えずに番号と座標だけを替える。並びの長さが違う輪は、その年の自分の記録の形。
        // 世界を一周する輪は、経度の範囲が決まらないので見ない。
        if (prior === undefined || prior.vertexIds.length !== ring.vertexIds.length || ring.circlingSide !== undefined) continue;
        const before = ringCoordinates(prior.vertexIds, own.anchor.snapshot.vertices);
        const after = ringCoordinates(ring.vertexIds, entry.anchor.snapshot.vertices);
        if (before === undefined || after === undefined) continue;
        const placed = unwrapRingClosed(before).map((from, i) => placedShortWay(from, after[i]!));
        if (!hasLongEdge(placed, true)) continue;
        const lons = placed.map((c) => c.lon);
        const center = { lon: (Math.min(...lons) + Math.max(...lons)) / 2, lat: 0 };
        this.rings = [...this.rings, { featureId: trimmed.id, at: entry.start, vertexIds: new Set(ring.vertexIds), center }];
      }
    }
  }

  /** `state` の `at` の年の形に、長い辺が残っているか。 */
  remainsAt(state: DomainProject, featureId: FeatureId, at: TimePoint): boolean {
    return this.rings.some(
      (r) => r.featureId === featureId && compareTime(r.at, at, this.calendar) === 0 && remainsIn(state, r) !== undefined,
    );
  }

  /** 確定する形 `state` に残った長い辺の違反。空なら通す。 */
  violations(state: DomainProject): RingHierarchyGateViolation[] {
    for (const ring of this.rings) {
      const feature = remainsIn(state, ring);
      if (feature !== undefined) return [gateViolation(feature, ring.at, [], RING_BREAK.LongEdge, state.histories, this.calendar)];
    }
    return [];
  }
}

/** 追従した輪の続きの輪に長い辺が残っている面情報。残っていなければ undefined。 */
function remainsIn(state: DomainProject, { featureId, at, vertexIds, center }: FollowedRing): LeafFeature | undefined {
  const feature = featureByIdAt(state, at, featureId);
  if (feature?.kind !== 'leaf') return undefined;
  const store = verticesOfAt(state, at, [feature]);
  const remains = feature.shape.rings.some((ring) => {
    if (ring.circlingSide !== undefined || !ring.vertexIds.some((id) => vertexIds.has(id))) return false;
    const coordinates = ringCoordinates(ring.vertexIds, store);
    return coordinates !== undefined && hasLongEdge(coordinates.map((c) => placedShortWay(center, c)), true);
  });
  return remains ? feature : undefined;
}
