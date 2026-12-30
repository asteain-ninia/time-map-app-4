// 読み込み時の重なりを、選択した期間に限って既存の競合解決で削る。試行適用はすべて成功するまで
// 結果を返さない。
import { CONFLICT_KIND, orderByPriority, type Conflict } from '../../domain/consistency/index';
import { asRingId, asVertexId, type FeatureId, type VertexId } from '../../domain/ids';
import { createIdGeneratorState, nextRawId } from '../../domain/id-generator';
import { collectRawIds, effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { detectTerminalOverlaps, terminalShapeOf, type OverlapPair, type TerminalShape } from '../../domain/spatial/index';
import { distinctAnchorTimes } from '../../domain/persistence/consistency';
import { referencedVertexBodies, referencedVertexIds, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { wayOfShortRingEdge } from '../../domain/editing/edge-way';
import { liesMidWay } from '../../domain/editing/shape-neutral-vertex';
import type { Ring } from '../../domain/ring';
import type { VertexStore } from '../../domain/vertex';
import { landOfShape, landWithin, sameLand } from '../../domain/promotion/land';
import { oneTurnRings } from '../../domain/world-ring/world-ring';
import type { DomainProject, Inconsistency } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';
import { compare, sortUniqueTimes } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { sameSnapMark } from '../../domain/snap-mark';
import { existingFeaturesAt, verticesAt } from '../live-lookup';
import { calendar as liveCalendar } from '../consistency-context';
import { applyResolutionAt } from '../consistency-resolution';
import type { ConflictShapes } from '../conflict/preview';
import { isSpatialOverlap } from './repair-overlap-periods';

export interface SubtractChoice {
  readonly adjust: FeatureId;
}
export interface SubtractRequest {
  readonly inconsistency: Inconsistency;
  readonly choice: SubtractChoice;
}

/** 差し引きを断る理由。板の文は理由ごとに選ぶ。 */
export const SUBTRACT_REJECTION = {
  InvalidRequest: 'invalid-request',
  PriorityCycle: 'priority-cycle',
  ResolutionFailed: 'resolution-failed',
  SnapMark: 'snap-mark',
  OutsidePeriodChanged: 'outside-period-changed',
  FeatureGone: 'feature-gone',
  LandChanged: 'land-changed',
  OverlapRemains: 'overlap-remains',
} as const;
export type SubtractRejection = (typeof SUBTRACT_REJECTION)[keyof typeof SUBTRACT_REJECTION];
export type SubtractRepairResult =
  | { readonly kind: 'ok'; readonly project: DomainProject }
  | { readonly kind: 'rejected'; readonly reason: SubtractRejection };

/** 重なりの組の 2 つの面の、重なりを調べる形。その年に面として居なければ空。 */
function participantsAt(conflict: Conflict, root: DomainProject): readonly [TerminalShape, TerminalShape] {
  const time = conflict.time.kind === 'range' ? conflict.time.from : conflict.time.at;
  const features = existingFeaturesAt(root, time);
  const vertices = verticesAt(root, time);
  const terminal = (id: FeatureId): TerminalShape => {
    const f = features.find(f => f.id === id);
    return { id, ...((f?.kind === 'leaf' ? terminalShapeOf(f.shape, vertices) : undefined) ?? { shape: [] }) };
  };
  return [terminal(conflict.a.featureId), terminal(conflict.b.featureId)];
}

const overlapsAt = (conflict: Conflict, root: DomainProject): readonly OverlapPair[] =>
  detectTerminalOverlaps(participantsAt(conflict, root));

export function conflictShapesFor(conflict: Conflict, root: DomainProject): ConflictShapes {
  const [a, b] = participantsAt(conflict, root);
  return {
    aFeatureId: a.id,
    ...(a.world === undefined ? { aShape: a.shape } : { aShape: oneTurnRings(a.world), aWorld: a.world }),
    bFeatureId: b.id,
    ...(b.world === undefined ? { bShape: b.shape } : { bShape: oneTurnRings(b.world), bWorld: b.world }),
  };
}

export function repairConflict(root: DomainProject, inc: Inconsistency, id: string): Conflict | undefined {
  const range = inc.timeRange;
  const [a, b] = inc.featureIds;
  if (!isSpatialOverlap(inc) || range === undefined || a === undefined || b === undefined || a === b || inc.featureIds.length !== 2) return undefined;
  const conflict: Conflict = { id, kind: CONFLICT_KIND.TerminalOverlap, time: { kind: 'range', from: range.start, spans: [{ from: range.start, until: range.end }] }, a: { featureId: a, displayName: inc.featureNames[0] ?? '' }, b: { featureId: b, displayName: inc.featureNames[1] ?? '' }, overlap: [] };
  return { ...conflict, overlap: overlapsAt(conflict, root)[0]?.overlap ?? [] };
}

export function initialRepairPriority(conflict: Conflict, root: DomainProject): FeatureId | undefined {
  const time = conflict.time.kind === 'range' ? conflict.time.from : conflict.time.at;
  const end = conflict.time.kind === 'range' ? conflict.time.spans[0]?.until ?? null : time;
  const times = [time, ...distinctAnchorTimes(root.histories, liveCalendar).filter(t => compare(t, time, liveCalendar) > 0 && (end === null || compare(t, end, liveCalendar) < 0))];
  let priority: FeatureId | undefined;
  for (const t of times) {
    const features = existingFeaturesAt(root, t);
    const a = features.find(f => f.id === conflict.a.featureId);
    const b = features.find(f => f.id === conflict.b.featureId);
    if (a === undefined || b === undefined) return undefined;
    const ad = isDirectDomainLeaf(a), bd = isDirectDomainLeaf(b);
    if (ad === bd) return undefined;
    const next = ad ? b.id : a.id;
    if (priority !== undefined && priority !== next) return undefined;
    priority = next;
  }
  return priority;
}

function active(request: SubtractRequest, time: TimePoint, calendar: Calendar): boolean {
  const range = request.inconsistency.timeRange;
  return range !== undefined && compare(range.start, time, calendar) <= 0 && (range.end === null || compare(time, range.end, calendar) < 0);
}

/**
 * 輪に追加された頂点が、元の辺の途中にあるものだけかを判定する。元の頂点は元の順序のまま全部残り、その体も
 * 変わらないこと。削除・置き換え・並び替えは許さない。辺の上にあるかは、共有頂点を追加する側と同じ許容幅
 * （`liesMidWay`）で判定する。丸めた角は元の辺から目盛り未満ずれるため、厳密な一直線の判定では通らない。1〜2
 * 点で世界を一周する輪の辺は、輪の向きにたどる（半周以上の辺を割った点も、元の辺の途中にある）。
 */
function ringOnlyGainedMidEdgeVertices(ring: Ring, after: readonly VertexId[], beforeStore: VertexStore, afterStore: VertexStore): boolean {
  const before = ring.vertexIds;
  if (before.length === 0) return after.length === 0;
  const beforeIds = new Set(before);
  for (const id of before) {
    const x = beforeStore.byId.get(id), y = afterStore.byId.get(id);
    if (x === undefined || y === undefined || JSON.stringify(x.coordinate) !== JSON.stringify(y.coordinate)) return false;
  }
  let next = 0;
  for (const id of after) {
    if (next < before.length && id === before[next]) { next += 1; continue; }
    if (beforeIds.has(id)) return false;
    const edge = (next - 1 + before.length) % before.length;
    const prev = afterStore.byId.get(before[edge]!);
    const following = afterStore.byId.get(before[next % before.length]!);
    const added = afterStore.byId.get(id);
    if (prev === undefined || following === undefined || added === undefined) return false;
    if (!liesMidWay(added.coordinate, prev.coordinate, following.coordinate, wayOfShortRingEdge(ring, edge, beforeStore))) return false;
  }
  return next === before.length;
}

/**
 * 期間外の記録の内容・頂点の参照・座標が変わらないことを保証する。錨を分割したこと自体は差分として
 * 扱わない。削った角を優先側の辺へ共有頂点として追加する形では、その辺を参照するすべての錨に
 * 一直線上の頂点が増えるので、その追加だけは許容する。
 */
function sameRecordsAt(a: DomainProject, b: DomainProject, time: TimePoint, calendar: Calendar): boolean {
  const before = effectiveStateAt(a, time, calendar);
  const after = effectiveStateAt(b, time, calendar);
  if (before.features.length !== after.features.length) return false;
  return before.features.every((f, i) => sameFeatureRecord(f, before.store, after.features[i]!, after.store));
}

function sameFeatureRecord(f: Feature, beforeStore: VertexStore, g: Feature, afterStore: VertexStore): boolean {
  if (f.kind !== 'leaf' || g.kind !== 'leaf') {
    return JSON.stringify([f, referencedVertexBodies(f, beforeStore)]) === JSON.stringify([g, referencedVertexBodies(g, afterStore)]);
  }
  if (JSON.stringify({ ...f, shape: null }) !== JSON.stringify({ ...g, shape: null })) return false;
  if (f.shape.rings.length !== g.shape.rings.length) return false;
  // 元から引いていた頂点の体は全部そのまま。
  for (const id of referencedVertexIds(f)) {
    const x = beforeStore.byId.get(id), y = afterStore.byId.get(id);
    if ((x === undefined) !== (y === undefined)) return false;
    if (x !== undefined && y !== undefined && JSON.stringify(x.coordinate) !== JSON.stringify(y.coordinate)) return false;
  }
  return f.shape.rings.every((ring, i) => {
    const next = g.shape.rings[i]!;
    return JSON.stringify({ ...ring, vertexIds: null }) === JSON.stringify({ ...next, vertexIds: null }) &&
      ringOnlyGainedMidEdgeVertices(ring, next.vertexIds, beforeStore, afterStore);
  });
}

/**
 * 削ると選んだ地物以外の土地を変えない。削る側も元に無い土地が増えないこと。問題があれば理由を
 * 返し、無ければ undefined を返す。削る側のはみ出しは、座標の丸めによる細片までは許容する（斜めの
 * 切り口の角は目盛りへ丸められて元の範囲外へ細片分はみ出す）。
 */
function preservesLandAt(before: DomainProject, after: DomainProject, time: TimePoint, adjusted: ReadonlySet<FeatureId>): SubtractRejection | undefined {
  const a = existingFeaturesAt(before, time), b = existingFeaturesAt(after, time);
  const av = verticesAt(before, time), bv = verticesAt(after, time);
  if (a.length !== b.length) return SUBTRACT_REJECTION.FeatureGone;
  const byId = new Map(b.map(f => [f.id, f]));
  for (const f of a) {
    const next = byId.get(f.id);
    if (next === undefined || next.kind !== f.kind) return SUBTRACT_REJECTION.FeatureGone;
    if (f === next && JSON.stringify(referencedVertexBodies(f, av)) === JSON.stringify(referencedVertexBodies(next, bv))) continue;
    if (f.kind !== 'leaf' || next.kind !== 'leaf') return SUBTRACT_REJECTION.FeatureGone;
    const priorShape = landOfShape(f.shape, av), nextShape = landOfShape(next.shape, bv);
    if (priorShape === undefined || nextShape === undefined) return SUBTRACT_REJECTION.FeatureGone;
    if (adjusted.has(f.id)) {
      if (!landWithin(nextShape, priorShape)) return SUBTRACT_REJECTION.LandChanged;
    } else if (!sameLand(priorShape, nextShape) &&
        // 差分が退化して計算できない形状では、面積と頂点の距離による判定を両方向に適用して代替する。
        !(landWithin(priorShape, nextShape) && landWithin(nextShape, priorShape))) {
      return SUBTRACT_REJECTION.LandChanged;
    }
    // 形以外の欄は変更しない。
    if (JSON.stringify({ ...f, shape: null }) !== JSON.stringify({ ...next, shape: null })) return SUBTRACT_REJECTION.LandChanged;
  }
  return undefined;
}

export function subtractRepairPeriods(root: DomainProject, requests: readonly SubtractRequest[], calendar: Calendar): SubtractRepairResult {
  const rejected = (reason: SubtractRejection): SubtractRepairResult => ({ kind: 'rejected', reason });
  if (requests.length === 0) return { kind: 'ok', project: root };
  const all = requests.map(({ inconsistency, choice }, i) => {
    const conflict = repairConflict(root, inconsistency, String(i));
    if (conflict === undefined || !inconsistency.featureIds.includes(choice.adjust)) return undefined;
    const priority = conflict.a.featureId === choice.adjust ? conflict.b.featureId : conflict.a.featureId;
    return { conflict, resolution: { conflictId: conflict.id, adjustFeatureId: choice.adjust, priorityFeatureId: priority } };
  });
  if (all.some(v => v === undefined)) return rejected(SUBTRACT_REJECTION.InvalidRequest);
  const valid = all.filter(v => v !== undefined);
  const times = sortUniqueTimes([...distinctAnchorTimes(root.histories, calendar), ...requests.flatMap(({ inconsistency }) => inconsistency.timeRange === undefined ? [] : [inconsistency.timeRange.start, ...(inconsistency.timeRange.end === null ? [] : [inconsistency.timeRange.end])])], calendar);
  // 残す側が先になる順序（編集の確定と同じ処理）。ある時点で優先関係が循環するときは、順序を自動で
  // 決めずに拒否する。
  const steps = times.map(time => orderByPriority(valid.filter((_, i) => active(requests[i]!, time, calendar)), row => row.resolution));
  if (steps.some(step => step.cyclic)) return rejected(SUBTRACT_REJECTION.PriorityCycle);
  const stepList = steps.map(step => step.order);
  const taken = collectRawIds(root);
  let ids = createIdGeneratorState();
  const mint = (prefix: string) => {
    const next = nextRawId(prefix, ids, () => 0, taken);
    ids = next.state;
    taken.add(next.value);
    return next.value;
  };
  // 同じ解決が続く時点は1期間にまとめて1回だけ削る。時点ごとに削ると、そのたびに期間の終わりで
  // 削る側の錨が割れて、関係ない地物の錨の数だけ錨が増える。まとめるのは、解決の並びが同じで、
  // 関わる地物の実効記録が変わらない連続した時点だけ。優先側の形が途中で変わる時点では切る
  // （1回だけの削りは変わった後の形に追随しないため）。
  const recordsAt = times.map((time, i) => {
    if (stepList[i]!.length === 0) return undefined;
    const { features, store } = effectiveStateAt(root, time, calendar);
    return new Map(features.map(f => [f.id, JSON.stringify([f, referencedVertexBodies(f, store)])]));
  });
  const sameStep = (i: number, j: number): boolean => {
    const a = stepList[i]!, b = stepList[j]!;
    return a.length === b.length && a.every((step, k) =>
      step.resolution.adjustFeatureId === b[k]!.resolution.adjustFeatureId &&
      step.resolution.priorityFeatureId === b[k]!.resolution.priorityFeatureId);
  };
  const involvedUnchanged = (i: number, j: number): boolean => {
    const involved = new Set(stepList[j]!.flatMap(step => [step.resolution.adjustFeatureId, step.resolution.priorityFeatureId]));
    return [...involved].every(id => recordsAt[i]?.get(id) === recordsAt[j]?.get(id));
  };
  let work = root;
  for (let i = 0; i < times.length;) {
    let end = i + 1;
    while (end < times.length && stepList[end]!.length > 0 && sameStep(end - 1, end) && involvedUnchanged(end - 1, end)) end += 1;
    const time = times[i]!;
    const until = times[end] ?? null;
    for (const { conflict, resolution } of stepList[i]!) {
      const scoped: Conflict = { ...conflict, time: { kind: 'range', from: time, spans: [{ from: time, until }] }, slices: [time] };
      if (overlapsAt(scoped, work).length === 0) continue;
      const next = applyResolutionAt({ getRoot: () => work, nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) }, time)(work, scoped, resolution);
      if (next === undefined) return rejected(SUBTRACT_REJECTION.ResolutionFailed);
      work = next;
    }
    i = end;
  }
  // 吸着の書き置きは期限を持たない。期間の決まった削りでそれを作ると、後から置く地物の後追いが
  // 選んでいない期間にも及ぶ。期限付きの書き置きを定義するまではその組の削りを断る。
  const oldMarks = root.snapMarks ?? [], newMarks = work.snapMarks ?? [];
  if (oldMarks.some(mark => !newMarks.some(next => sameSnapMark(mark, next, calendar)))) return rejected(SUBTRACT_REJECTION.SnapMark);
  if (newMarks.some(mark => !oldMarks.some(old => sameSnapMark(old, mark, calendar)) &&
      (!requests.some(request => active(request, mark.at, calendar)) || requests.some(request => active(request, mark.at, calendar) && request.inconsistency.timeRange?.end !== null)))) return rejected(SUBTRACT_REJECTION.SnapMark);
  const resultingTimes = sortUniqueTimes([...times, ...distinctAnchorTimes(work.histories, calendar)], calendar);
  // 形が残らない差し引きは、その理由で拒否する。消えた上位領域への参照を外す処理が、選択した
  // 期間外の記録にも及ぶ場合は、期間外のチェックが先に実行されて理由が変わってしまう。
  for (const time of resultingTimes) {
    if (!requests.some(request => active(request, time, calendar))) continue;
    const adjusted = new Set(requests.filter(request => active(request, time, calendar)).map(request => request.choice.adjust));
    const landProblem = preservesLandAt(root, work, time, adjusted);
    if (landProblem !== undefined) return rejected(landProblem);
  }
  for (const time of resultingTimes) {
    if (!requests.some(request => active(request, time, calendar))) {
      if (!sameRecordsAt(root, work, time, calendar)) return rejected(SUBTRACT_REJECTION.OutsidePeriodChanged);
      continue;
    }
    const adjusted = new Set(requests.filter(request => active(request, time, calendar)).map(request => request.choice.adjust));
    const landProblem = preservesLandAt(root, work, time, adjusted);
    if (landProblem !== undefined) return rejected(landProblem);
    for (let i = 0; i < requests.length; i++) {
      if (!active(requests[i]!, time, calendar)) continue;
      const conflict = valid[i]!.conflict;
      const scoped = { ...conflict, time: { kind: 'point' as const, at: time } };
      // 座標の目盛りより細い重なりは、削っても丸めによって残る。読み込み検査で検出されない重なりなので、残っていても
      // 拒否しない。
      const counted = (state: DomainProject): boolean => overlapsAt(scoped, state).some(pair => pair.belowGrid !== true);
      if (counted(work)) return rejected(SUBTRACT_REJECTION.OverlapRemains);
      // 共通部分を計算できない形状では、重なりが残っていても上記のチェックでは「重なり無し」と
      // 判定される。元の記録で重なっていた年に削る側の形が元のままなら、削れていないため拒否する。
      const adjustAt = (state: DomainProject) => participantsAt(scoped, state).find(({ id }) => id === requests[i]!.choice.adjust);
      if (JSON.stringify(adjustAt(root)) === JSON.stringify(adjustAt(work)) && counted(root)) {
        return rejected(SUBTRACT_REJECTION.OverlapRemains);
      }
    }
  }
  return { kind: 'ok', project: work };
}
