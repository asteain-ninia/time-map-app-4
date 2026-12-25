// 世界を一周する輪を持つ面が関わる確定のうち、まだ計算できないものを断る関門（技術方針 §6.27）。
//
// 重なりの検出・直轄領の作成・土地の返しは一周の輪も計算するが、読めない輪や、計算の結果を書けない形
// （`domain/world-ring/world-land.ts` の `isCalculable` で使えない輪など）がある。そのまま確定すると、重なった面・直轄領の
// 無い上位領域・空いたままの土地が、何も言わずに残る。その結果になる確定だけを、ここで断る。
// 一周の輪を持つ面がどの年にも無い記録では、面の形を引かずに終える。

import { distinctAnchorTimes } from '../domain/persistence/consistency';
import type { DomainProject, FeatureHistory } from '../domain/persistence/serialize';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../domain/feature';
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
  /** 末端の面の土地。輪が読めなければ undefined。 */
  readonly area: (feature: LeafFeature) => WorldArea | undefined;
  /** 2 つの末端の面の重なりを計算できないか。どちらかが末端の面として居なければ偽。 */
  readonly overlapUnknown: (a: FeatureId, b: FeatureId) => boolean;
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
  const areas = new Map<FeatureId, WorldArea | undefined>();
  const areaOf = (feature: LeafFeature): WorldArea | undefined => {
    if (!areas.has(feature.id)) areas.set(feature.id, resolveWorldArea(feature.shape, verticesAt(root, time)));
    return areas.get(feature.id);
  };
  const lats = new Map<WorldArea, ReturnType<typeof worldAreaLatRange>>();
  const latsOf = (area: WorldArea): ReturnType<typeof worldAreaLatRange> => {
    if (!lats.has(area)) lats.set(area, worldAreaLatRange(area));
    return lats.get(area);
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
      if (areaA === undefined || areaB === undefined) return true;
      // 面の数も頂点の数も多い記録では、交わりの計算に時間が掛かる。緯度の離れた相手は計算しない。
      const [latsA, latsB] = [latsOf(areaA), latsOf(areaB)];
      if (latsA !== undefined && latsB !== undefined && (latsA.south >= latsB.north || latsB.south >= latsA.north)) return false;
      return worldOverlap(areaA, areaB) === undefined;
    },
  };
}

/**
 * 年 `time` に居なくなった面 `lost` の土地のうち、上位領域 `parentId` の、それより前のいちばん遅い 1 枚の面の記録の中に
 * ある所が、その年のどの面にも入らずに残っているか（返す土地の決まりは `domain/promotion/return-land.ts`）。上位領域が
 * 前に 1 枚の面の記録を持たなければ、返す土地は無い。計算できなければ真。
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
 * `before` から `after` で新しくできた、一周の輪を持つ面が関わる次の形を返す。空なら通す。
 *   - 一周の輪を持つ面と、ほかの末端の面の重なりを計算できない（計算できる重なりは、確定の途中で解決してある）。
 *   - 一周の輪が関わる面が、形を持ったまま下位領域を持つ（直轄領を作れなかった）。
 *   - 下位領域の始まりが遅くなり、空いた土地を上位領域へ返すところを、返せずに空いたままになった。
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
      // 上位領域も一緒に居なくなる年（ただ 1 つの下位領域だった国）は、その上の、まだ居る上位領域が土地を受け取る。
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
        if (now.overlapUnknown(id, other.id) && !was.overlapUnknown(id, other.id)) return refuse(feature, RING_BREAK.CirclingOverlap);
      }
    }
  }
  return [];
}
