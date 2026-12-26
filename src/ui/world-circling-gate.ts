// 世界を一周する輪を持つ面が関わる確定のうち、まだ計算できないものを断る関門（技術方針 §6.27）。
//
// 重なりの検出・直轄領の作成と削り・土地の返しは、面を平らな多角形に直して計算する。一周の輪を持つ面は直せないので
// 計算から抜け、何も言わずに、重なった面や直轄領の無い上位領域が確定する。その結果になる確定だけを、ここで断る。
// 一周の輪を持つ面がどの年にも無い記録では、面の形を引かずに終える。

import { distinctAnchorTimes } from '../domain/persistence/consistency';
import type { DomainProject, FeatureHistory } from '../domain/persistence/serialize';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../domain/feature';
import { effectiveParentId } from '../domain/hierarchy/effective-parent';
import type { FeatureId } from '../domain/ids';
import { shapeCirclesWorld } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { compare } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { resolveWorldArea, worldOverlapDeg2 } from '../domain/world-ring/recorded-shape';
import { worldAreaLatRange, type WorldArea } from '../domain/world-ring/world-ring';

import { changedFeatureIdsAt } from './consistency-overlap-detector';
import { featuresAt, verticesAt } from './live-lookup';
import { gateViolation, RING_BREAK, type RingBreak, type RingHierarchyGateViolation } from './ring-hierarchy-gate';

const circles = (feature: Feature | undefined): feature is LeafFeature =>
  feature?.kind === FEATURE_KIND.Leaf && shapeCirclesWorld(feature.shape);

/** 系列ごとの、一周の輪を持つ面があるか。系列は書き換えられないので、確定のたびに全部を読み直さない。 */
const circlingHistories = new WeakMap<FeatureHistory, boolean>();
function historyCircles(history: FeatureHistory): boolean {
  let found = circlingHistories.get(history);
  if (found === undefined) {
    found = history.series.entries.some((entry) => entry.anchor.snapshot.features.some(circles));
    circlingHistories.set(history, found);
  }
  return found;
}

/** ある年の地物。 */
interface YearState {
  readonly byId: ReadonlyMap<FeatureId, Feature>;
  readonly childrenOf: ReadonlyMap<FeatureId, readonly Feature[]>;
  /** 2 つの末端の面の重なりの広さ。どちらかが末端の面として居なければ 0、計算できなければ無限大。 */
  readonly overlap: (a: FeatureId, b: FeatureId) => number;
}

function yearStateOf(root: DomainProject, time: TimePoint): YearState {
  const features = featuresAt(root, time);
  const byId = new Map(features.map((f) => [f.id, f]));
  const childrenOf = new Map<FeatureId, Feature[]>();
  for (const f of features) {
    const parentId = effectiveParentId(f, byId);
    if (parentId === undefined) continue;
    const list = childrenOf.get(parentId);
    if (list === undefined) childrenOf.set(parentId, [f]);
    else list.push(f);
  }
  const areas = new Map<FeatureId, { readonly area: WorldArea | undefined; readonly lats: ReturnType<typeof worldAreaLatRange> }>();
  const areaOf = (feature: LeafFeature) => {
    let found = areas.get(feature.id);
    if (found === undefined) {
      const area = resolveWorldArea(feature.shape, verticesAt(root, time));
      found = { area, lats: area && worldAreaLatRange(area) };
      areas.set(feature.id, found);
    }
    return found;
  };
  return {
    byId,
    childrenOf,
    overlap: (a, b) => {
      const [fa, fb] = [byId.get(a), byId.get(b)];
      if (fa?.kind !== FEATURE_KIND.Leaf || fb?.kind !== FEATURE_KIND.Leaf) return 0;
      if (childrenOf.has(a) || childrenOf.has(b)) return 0;
      const [{ area: areaA, lats: latsA }, { area: areaB, lats: latsB }] = [areaOf(fa), areaOf(fb)];
      if (areaA === undefined || areaB === undefined) return Infinity;
      // 面の数も頂点の数も多い記録では、交わりの計算に時間が掛かる。緯度の離れた相手は計算しない。
      if (latsA !== undefined && latsB !== undefined && (latsA.south >= latsB.north || latsB.south >= latsA.north)) return 0;
      return worldOverlapDeg2(areaA, areaB) ?? Infinity;
    },
  };
}

/**
 * `before` から `after` で新しくできた、一周の輪を持つ面が関わる次の形を返す。空なら通す。
 *   - 一周の輪を持つ面と、ほかの末端の面が重なる（重なりが前より広がったときも）。
 *   - 一周の輪を持つ面が、形を持ったまま下位領域を持つ（直轄領を作れなかった）。
 *   - 下位領域の始まりが遅くなり、空いた土地を上位領域へ返すところを、一周の輪のために返せなかった。
 *
 * 見る年は、前と後の記録の切れ目の全部。描いた年には離れていても、後の年に形が変わって重なることがある。
 */
export function worldCirclingViolationsIntroduced(
  before: DomainProject,
  after: DomainProject,
): RingHierarchyGateViolation[] {
  if (before === after) return [];
  if (!after.histories.some(historyCircles) && !before.histories.some(historyCircles)) return [];
  const calendar = getCalendar(after.settings.calendarId);
  const priorById = new Map(before.histories.map((h) => [h.featureId, h]));
  const kept = new Set(after.histories);
  const rewritten = [
    ...after.histories.filter((h) => priorById.get(h.featureId) !== h),
    ...before.histories.filter((h) => !kept.has(h)),
  ];
  if (rewritten.length === 0) return [];
  const firstStart = new Map<FeatureId, TimePoint>();
  for (const h of rewritten) {
    const first = kept.has(h) ? h.series.entries[0] : undefined;
    if (first !== undefined) firstStart.set(h.featureId, first.start);
  }

  for (const time of distinctAnchorTimes([...after.histories, ...rewritten], calendar)) {
    const now = yearStateOf(after, time);
    const was = yearStateOf(before, time);
    const circling = [...now.byId.values()].filter(circles);
    const refuse = (feature: Feature, breaks: RingBreak): RingHierarchyGateViolation[] =>
      [gateViolation(feature, time, [], breaks, after.histories, calendar)];

    for (const feature of circling) {
      const priorChildren = new Set(circles(was.byId.get(feature.id)) ? was.childrenOf.get(feature.id)?.map((f) => f.id) : []);
      if (now.childrenOf.get(feature.id)?.some((child) => !priorChildren.has(child.id)) === true) {
        return refuse(feature, RING_BREAK.CirclingDirectDomain);
      }
    }
    for (const [id, start] of firstStart) {
      const lost = was.byId.get(id);
      if (lost === undefined || now.byId.has(id) || compare(start, time, calendar) <= 0) continue;
      // 上位領域も一緒に居なくなる年（ただ 1 つの下位領域だった国）は、その上の、まだ居る上位領域が土地を受け取る。
      const parentBefore = (id: FeatureId): FeatureId | undefined => {
        const feature = was.byId.get(id);
        return feature === undefined ? undefined : effectiveParentId(feature, was.byId);
      };
      for (let up = parentBefore(id); up !== undefined; up = parentBefore(up)) {
        const siblings = [...(was.childrenOf.get(up) ?? []), ...(now.childrenOf.get(up) ?? [])];
        const holder = now.byId.get(up);
        if (siblings.some(circles)) return refuse(holder ?? lost, RING_BREAK.CirclingDirectDomain);
        if (holder !== undefined) break;
      }
    }

    if (circling.length === 0) continue;
    const changed = changedFeatureIdsAt(before, after, time);
    for (const id of changed) {
      const feature = now.byId.get(id);
      if (feature === undefined) continue;
      const others = circles(feature) ? [...now.byId.values()] : circling;
      for (const other of others) {
        if (other.id === id) continue;
        const overlap = now.overlap(id, other.id);
        if (overlap > 0 && overlap > was.overlap(id, other.id)) return refuse(feature, RING_BREAK.CirclingOverlap);
      }
    }
  }
  return [];
}
