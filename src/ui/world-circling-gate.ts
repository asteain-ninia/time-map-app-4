// 世界を一周する輪を持つ面が関わる確定のうち、計算できないものを断る検査。
//
// 一周の輪もほとんどは計算できるが、読めない輪や、結果を書けない形（`isCalculable` で使えない
// 輪など）がある。そのまま確定すると、重なった面・直轄領の無い上位領域・空いたままの土地が無言で
// 残る。一周の輪を持つ面がどの年にも無ければ、面の形を引かずに終える。

import { finishProcessSteps } from '../domain/finish-steps';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import type { DomainProject, FeatureHistory } from '../domain/persistence/serialize';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature, type LeafFeature } from '../domain/feature';
import { BOOLEAN_OP } from '../domain/geometry/boolean-ops';
import { effectiveParentId } from '../domain/hierarchy/effective-parent';
import type { FeatureId } from '../domain/ids';
import { shapeCirclesWorld } from '../domain/ring';
import { worldLandWithinRoundingOf, worldOverlap } from '../domain/world-ring/world-land';
import { getCalendar, type Calendar } from '../domain/time/calendar';
import { compare } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { combineWorldAreas } from '../domain/world-ring/world-area-ops';
import type { WorldArea } from '../domain/world-ring/world-ring';

import { changedFeatureIdsAt } from './consistency-overlap-detector';
import { existingFeaturesAt, verticesAt } from './live-lookup';
import { gateViolation, RING_BREAK, type RingBreak, type RingHierarchyGateViolation } from './ring-hierarchy-gate';

const circles = (feature: Feature | undefined): feature is LeafFeature =>
  feature?.kind === FEATURE_KIND.Leaf && shapeCirclesWorld(feature.shape);

/** 系列ごとの、一周の輪を持つ面があるかのキャッシュ。系列は書き換えられない。 */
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
  /** 末端の面の土地。輪が読めなければ undefined。 */
  readonly area: (feature: LeafFeature) => WorldArea | undefined;
  /** 2 つの末端の面の重なりを計算できないか。どちらかが末端の面として存在しなければ偽。 */
  readonly overlapUnknown: (a: FeatureId, b: FeatureId) => boolean;
}

function yearStateOf(root: DomainProject, time: TimePoint): YearState {
  const features = existingFeaturesAt(root, time);
  const byId = new Map(features.map((f) => [f.id, f]));
  const childrenOf = new Map<FeatureId, Feature[]>();
  for (const f of features) {
    const parentId = effectiveParentId(f, byId);
    if (parentId === undefined) continue;
    const list = childrenOf.get(parentId);
    if (list === undefined) childrenOf.set(parentId, [f]);
    else list.push(f);
  }
  const areas = new Map<FeatureId, WorldArea | undefined>();
  const areaOf = (feature: LeafFeature): WorldArea | undefined => {
    if (!areas.has(feature.id)) areas.set(feature.id, resolveWorldArea(feature.shape, verticesAt(root, time)));
    return areas.get(feature.id);
  };
  return {
    byId,
    childrenOf,
    area: areaOf,
    overlapUnknown: (a, b) => {
      const [fa, fb] = [byId.get(a), byId.get(b)];
      if (fa?.kind !== FEATURE_KIND.Leaf || fb?.kind !== FEATURE_KIND.Leaf) return false;
      if (childrenOf.has(a) || childrenOf.has(b)) return false;
      const [areaA, areaB] = [areaOf(fa), areaOf(fb)];
      return areaA === undefined || areaB === undefined || worldOverlap(areaA, areaB) === undefined;
    },
  };
}

/**
 * 年 `time` に存在しなくなった面 `lost` の土地のうち、上位領域 `parentId` へ返すはずの所が、
 * どの面にも入らずに残っているか。計算できなければ真。
 *
 * 返すのは、上位領域がそれより古い年に 1 枚の面だったときの土地だけ
 * （`domain/promotion/return-land.ts`）。ほかの下位領域が残る年に、受け取る直轄領がちょうど
 * 1 つ無ければ、返さない決まりなので空いたままでよい。
 */
function leavesGap(
  after: DomainProject,
  parentId: FeatureId,
  lost: Feature,
  was: YearState,
  now: YearState,
  time: TimePoint,
  calendar: Calendar,
): boolean {
  if (lost.kind !== FEATURE_KIND.Leaf || was.childrenOf.has(lost.id)) return false;
  const remaining = now.childrenOf.get(parentId) ?? [];
  if (remaining.length > 0 && remaining.filter(isDirectDomainLeaf).length !== 1) return false;
  let base: WorldArea | undefined;
  for (const { anchor, start } of after.histories.find((h) => h.featureId === parentId)?.series.entries ?? []) {
    if (compare(start, time, calendar) >= 0) break;
    const record = anchor.snapshot.features.find((f) => f.id === parentId);
    if (record?.kind === FEATURE_KIND.Leaf) base = resolveWorldArea(record.shape, anchor.snapshot.vertices);
  }
  if (base === undefined) return false;
  const land = was.area(lost);
  if (land === undefined) return true;
  const due = combineWorldAreas(BOOLEAN_OP.Intersection, land, base);
  if (!due.ok) return true;
  const present: WorldArea[] = [];
  for (const f of now.byId.values()) {
    if (f.kind !== FEATURE_KIND.Leaf || now.childrenOf.has(f.id)) continue;
    const area = now.area(f);
    if (area !== undefined) present.push(area);
  }
  return !worldLandWithinRoundingOf(due.area, present.flat());
}

/**
 * `before` から `after` で新しくできた、次の形を返す。空なら通す。
 *
 * - 一周の輪を持つ面と、ほかの末端の面の重なりを計算できない。
 * - 一周の輪が関わる面が、形を持ったまま下位領域を持つ（直轄領を作れなかった）。
 * - 下位領域の始まりが新しくなって空いた土地を、上位領域へ返せなかった。
 *
 * 描いた年には離れていても、より新しい年に重なることがあるので、前と後の記録の切れ目を全部見る。
 */
export function worldCirclingViolationsIntroduced(
  before: DomainProject,
  after: DomainProject,
): RingHierarchyGateViolation[] {
  return finishProcessSteps(worldCirclingViolationSteps(before, after));
}

export function* worldCirclingViolationSteps(
  before: DomainProject,
  after: DomainProject,
): Generator<void, RingHierarchyGateViolation[], void> {
  if (before === after) return [];
  if (!after.histories.some(historyCircles) && !before.histories.some(historyCircles)) return [];
  yield;
  let pairs = 0;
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

    for (const [id, children] of now.childrenOf) {
      const feature = now.byId.get(id);
      if (feature?.kind !== FEATURE_KIND.Leaf || ![feature, ...children].some(circles)) continue;
      const before = was.byId.get(id)?.kind === FEATURE_KIND.Leaf ? was.childrenOf.get(id) : undefined;
      const priorChildren = new Set(before?.map((f) => f.id));
      if (children.some((child) => !priorChildren.has(child.id))) return refuse(feature, RING_BREAK.CirclingDirectDomain);
    }
    for (const [id, start] of firstStart) {
      const lost = was.byId.get(id);
      if (lost === undefined || now.byId.has(id) || compare(start, time, calendar) <= 0) continue;
      // 上位領域も同時に存在しなくなる年は、その上の、まだ存在する上位領域が土地を引き継ぐ。
      const parentBefore = (id: FeatureId): FeatureId | undefined => {
        const feature = was.byId.get(id);
        return feature === undefined ? undefined : effectiveParentId(feature, was.byId);
      };
      for (let up = parentBefore(id); up !== undefined; up = parentBefore(up)) {
        const siblings = [...(was.childrenOf.get(up) ?? []), ...(now.childrenOf.get(up) ?? [])];
        const holder = now.byId.get(up);
        if (siblings.some(circles) && leavesGap(after, up, lost, was, now, time, calendar)) {
          return refuse(holder ?? lost, RING_BREAK.CirclingDirectDomain);
        }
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
        if (++pairs % 32 === 0) yield;
        if (now.overlapUnknown(id, other.id) && !was.overlapUnknown(id, other.id)) return refuse(feature, RING_BREAK.CirclingOverlap);
      }
    }
  }
  return [];
}
