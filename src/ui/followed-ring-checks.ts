// 重なりの解決で削った面情報の、より新しい年の輪の崩れ（技術方針 §6.8）。
//
// 削った面情報は、残した地物の頂点へ揃え、その頂点のより新しい年の移動に追従する。追従した形の長い辺は、保存されている
// 座標では反対回りの短い辺に見えるので、確定する形だけを見ても分からない。そこで、追従した所で、その年の土地がどの経度の
// 範囲にあるはずかを覚え、確定する形の頂点をその範囲に置き直して辺を測る。
//
// 輪が壊れた年は、解決の前の形へ戻して削り直す（`consistency-resolution.ts`）。戻せなかった年に違反が残れば、確定を断る。

import type { WorldCoordinate } from '../domain/coordinate';
import type { LeafFeature } from '../domain/feature';
import { hasLongEdge, placedShortWay } from '../domain/geo/long-edge';
import { cellRingSignedAreaX2 } from '../domain/geo/planar-area';
import { LONGITUDE_PERIOD, ringLonExtentCenter, samePointAcrossSeam, unwrapRingClosed } from '../domain/geo/seam';
import { toCellCoordinates } from '../domain/geometry/quantize';
import { firstRingFlaw, ringCoordinates, type RingFlawDetail } from '../domain/geometry/ring-flaws';
import type { FeatureId, RingId, VertexId } from '../domain/ids';
import { resolveAt } from '../domain/anchor-series';
import { findHistoryIn } from '../domain/editing/containing-history';
import type { DomainProject } from '../domain/persistence/index';
import type { Calendar } from '../domain/time/calendar';
import { compare as compareTime } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { existingFeatureByIdAt, verticesOfAt } from './live-lookup';
import { gateViolation, RING_BREAK, type RingHierarchyGateViolation } from './ring-hierarchy-gate';

/** 追従で壊れた輪 1 本。 */
interface FollowedRing {
  readonly featureId: FeatureId;
  readonly at: TimePoint;
  readonly vertexIds: ReadonlySet<VertexId>;
  readonly problem:
    | { kind: typeof RING_BREAK.LongEdge; center: WorldCoordinate; retrim: true }
    | { kind: typeof RING_BREAK.Reversed; ringId: RingId; priorArea: bigint; retrim: true }
    | { kind: RingFlawDetail; retrim: boolean };
}

/** 同じ輪の同じ並びで、角が動いて新しく生じた違反だけを見る。 */
function problemAfterMove(
  ringId: RingId, before: readonly WorldCoordinate[], after: readonly WorldCoordinate[],
): FollowedRing['problem'] | undefined {
  if (before.every((point, i) => samePointAcrossSeam(point, after[i]!))) return undefined;
  const original = unwrapRingClosed(before);
  const placed = original.map((from, i) => placedShortWay(from, after[i]!));
  if (hasLongEdge(placed, true)) {
    return { kind: RING_BREAK.LongEdge, center: { lon: ringLonExtentCenter(placed), lat: 0 }, retrim: true };
  }
  // 一周ずれた自分との重なりも、輪の自己交差として調べる（B991）。
  const flaw = firstRingFlaw(after);
  if (flaw !== undefined && firstRingFlaw(before) === flaw) return undefined;
  const priorArea = cellRingSignedAreaX2(toCellCoordinates(original));
  const area = cellRingSignedAreaX2(toCellCoordinates(placed));
  if (flaw !== undefined) {
    // 向きが保たれた輪の局所的な折り返しは、辺の途中を滑る頂点を外す処理（B310）に任せ、
    // 確定時に残った違反だけを断る。輪全体が潰れた場合や一周ずれた土地は先に戻す。
    let west = Infinity, east = -Infinity;
    for (const { lon } of placed) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
    }
    return { kind: flaw, retrim: east - west > LONGITUDE_PERIOD || priorArea * area <= 0n };
  }
  return priorArea * area < 0n
    ? { kind: RING_BREAK.Reversed, ringId, priorArea, retrim: true }
    : undefined;
}

/** 1 回の確定の手続きの間、追従で壊れた輪を覚える。 */
export class FollowedRingChecks {
  private rings: readonly FollowedRing[] = [];

  constructor(private readonly calendar: Calendar) {}

  /** `featureId` を解決の前の形へ戻して削り直す年。 */
  yearsOf(featureId: FeatureId): readonly TimePoint[] {
    const years = this.rings.filter((ring) => ring.featureId === featureId && ring.problem.retrim);
    return [...new Set(years.map((r) => r.at))];
  }

  /** `at` の年の形を書き替えるので、その年の覚えを捨てる。 */
  forget(featureId: FeatureId, at: TimePoint): void {
    this.rings = this.rings.filter((r) => r.featureId !== featureId || compareTime(r.at, at, this.calendar) !== 0);
  }

  /** `time` の年に削った形 `trimmed` を書いた根 `written` と、その頂点の追従まで終えた根 `followed` を比べる。 */
  record(written: DomainProject, followed: DomainProject, trimmed: LeafFeature, time: TimePoint): void {
    if (written === followed) return;
    const base = findHistoryIn(written.histories, trimmed.id)?.history.series ?? { entries: [] };
    for (const entry of findHistoryIn(followed.histories, trimmed.id)?.history.series.entries ?? []) {
      if (compareTime(entry.start, time, this.calendar) <= 0 || base.entries.includes(entry)) continue;
      this.forget(trimmed.id, entry.start);
      const feature = entry.anchor.snapshot.features.find((f) => f.id === trimmed.id);
      // 比べる相手は、同じ年の、追従する前に有効だった形。`time` の年の形と比べると、その年に自分で輪の向きを変えてある記録を、
      // 追従で裏返ったと読み違える。
      const prior = resolveAt(base, entry.start, this.calendar);
      if (feature?.kind !== 'leaf' || prior.kind !== 'present') continue;
      const { features, vertices } = prior.entry.anchor.snapshot;
      const was = features.find((f) => f.id === trimmed.id);
      if (was?.kind !== 'leaf') continue;
      for (const ring of feature.shape.rings) {
        const from = was.shape.rings.find((r) => r.id === ring.id);
        // 追従は並びを変えずに番号と座標だけを替える。
        // 世界を一周する輪は、経度の範囲が決まらないので見ない。
        if (from === undefined || from.vertexIds.length !== ring.vertexIds.length || ring.circlingSide !== undefined) continue;
        const before = ringCoordinates(from.vertexIds, vertices);
        const after = ringCoordinates(ring.vertexIds, entry.anchor.snapshot.vertices);
        if (before === undefined || after === undefined) continue;
        const problem = problemAfterMove(ring.id, before, after);
        if (problem === undefined) continue;
        this.rings = [...this.rings, { featureId: trimmed.id, at: entry.start, vertexIds: new Set(ring.vertexIds), problem }];
      }
    }
  }

  /** 確定する形 `state` に残った違反。空なら通す。 */
  violations(state: DomainProject): RingHierarchyGateViolation[] {
    for (const ring of this.rings) {
      const feature = remainsIn(state, ring);
      if (feature !== undefined) return [gateViolation(feature, ring.at, [], ring.problem.kind, state.histories, this.calendar)];
    }
    return [];
  }
}

/** 追従した輪の続きの輪に違反が残っている面情報。残っていなければ undefined。 */
function remainsIn(state: DomainProject, { featureId, at, vertexIds, problem }: FollowedRing): LeafFeature | undefined {
  const feature = existingFeatureByIdAt(state, at, featureId);
  if (feature?.kind !== 'leaf') return undefined;
  const store = verticesOfAt(state, at, [feature]);
  const remains = feature.shape.rings.some((ring) => {
    if (!ring.vertexIds.some((id) => vertexIds.has(id))) return false;
    // 東西へ伸びて自分と重なった輪は、削ると両端がつながって一周の輪郭になる。輪の傷は消えるが、削る前には無かった
    // 土地を持つので、前の形へ戻して削り直していなければ断る。
    if (ring.circlingSide !== undefined) return problem.retrim;
    const coordinates = ringCoordinates(ring.vertexIds, store);
    if (coordinates === undefined) return false;
    if (problem.kind === RING_BREAK.LongEdge) {
      return hasLongEdge(coordinates.map((c) => placedShortWay(problem.center, c)), true);
    }
    if (problem.kind === RING_BREAK.Reversed) {
      if (ring.id !== problem.ringId) return false;
      const area = cellRingSignedAreaX2(toCellCoordinates(unwrapRingClosed(coordinates)));
      return problem.priorArea * area < 0n;
    }
    return firstRingFlaw(coordinates) === problem.kind;
  });
  return remains ? feature : undefined;
}
