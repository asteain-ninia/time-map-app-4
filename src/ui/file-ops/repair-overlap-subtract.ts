// 読み込みの重なりを、選んだ期間に限って既存の競合解決で削る。試し当ては全部成功するまで返さない。
import { CONFLICT_KIND, type Conflict, type Resolution } from '../../domain/consistency/index';
import { asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { createIdGeneratorState, nextRawId } from '../../domain/id-generator';
import { collectRawIds, effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { detectTerminalOverlaps } from '../../domain/spatial/index';
import { distinctAnchorTimes } from '../../domain/persistence/consistency';
import { referencedVertexBodies, isDirectDomainLeaf } from '../../domain/feature';
import { sameLandAcrossSeam, subtractAcrossSeam } from '../../domain/promotion/subtract-across-seam';
import type { DomainProject, Inconsistency } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';
import { compare, sortUniqueTimes } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { sameSnapMark } from '../../domain/snap-mark';
import { featuresAt, verticesAt } from '../live-lookup';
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

export function conflictShapesFor(conflict: Conflict, root: DomainProject): ConflictShapes {
  const time = conflict.time.kind === 'range' ? conflict.time.from : conflict.time.at;
  const features = featuresAt(root, time);
  const vertices = verticesAt(root, time);
  const shape = (id: FeatureId) => {
    const f = features.find(f => f.id === id);
    return f?.kind === 'leaf' ? resolveLeafShape(f.shape, vertices) ?? [] : [];
  };
  return { aFeatureId: conflict.a.featureId, bFeatureId: conflict.b.featureId, aShape: shape(conflict.a.featureId), bShape: shape(conflict.b.featureId) };
}

export function repairConflict(root: DomainProject, inc: Inconsistency, id: string): Conflict | undefined {
  const range = inc.timeRange;
  const [a, b] = inc.featureIds;
  if (!isSpatialOverlap(inc) || range === undefined || a === undefined || b === undefined || a === b || inc.featureIds.length !== 2) return undefined;
  const conflict: Conflict = { id, kind: CONFLICT_KIND.TerminalOverlap, time: { kind: 'range', from: range.start, spans: [{ from: range.start, until: range.end }] }, a: { featureId: a, displayName: inc.featureNames[0] ?? '' }, b: { featureId: b, displayName: inc.featureNames[1] ?? '' }, overlap: [] };
  const { aShape, bShape } = conflictShapesFor(conflict, root);
  return { ...conflict, overlap: detectTerminalOverlaps([{ id: a, shape: aShape }, { id: b, shape: bShape }])[0]?.overlap ?? [] };
}

export function initialRepairPriority(conflict: Conflict, root: DomainProject): FeatureId | undefined {
  const time = conflict.time.kind === 'range' ? conflict.time.from : conflict.time.at;
  const end = conflict.time.kind === 'range' ? conflict.time.spans[0]?.until ?? null : time;
  const times = [time, ...distinctAnchorTimes(root.histories, liveCalendar).filter(t => compare(t, time, liveCalendar) > 0 && (end === null || compare(t, end, liveCalendar) < 0))];
  let priority: FeatureId | undefined;
  for (const t of times) {
    const features = featuresAt(root, t);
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

/** 残す側が先になる順。ある時点で優先が輪を作るときは順を勝手に決めない。 */
function ordered(conflicts: readonly { conflict: Conflict; resolution: Resolution }[]) {
  const pending = [...conflicts];
  const out: typeof pending = [];
  while (pending.length > 0) {
    const index = pending.findIndex(({ resolution }) => !pending.some(other => other.resolution.adjustFeatureId === resolution.priorityFeatureId));
    if (index < 0) return undefined;
    out.push(pending.splice(index, 1)[0]!);
  }
  return out;
}

/** 期間外の記録の内容・頂点の引用・座標を守る。錨を割ったこと自体は違いとしない。 */
function sameRecordsAt(a: DomainProject, b: DomainProject, time: TimePoint, calendar: Calendar): boolean {
  const key = (root: DomainProject) => {
    const { features, store } = effectiveStateAt(root, time, calendar);
    return JSON.stringify(features.map(f => [f, referencedVertexBodies(f, store)]));
  };
  return key(a) === key(b);
}

/** 削ると選んだ地物以外の土地を変えない。削る側も元に無い土地を得ない。 */
function preservesLandAt(before: DomainProject, after: DomainProject, time: TimePoint, adjusted: ReadonlySet<FeatureId>): boolean {
  const a = featuresAt(before, time), b = featuresAt(after, time);
  const av = verticesAt(before, time), bv = verticesAt(after, time);
  if (a.length !== b.length) return false;
  const byId = new Map(b.map(f => [f.id, f]));
  for (const f of a) {
    const next = byId.get(f.id);
    if (next === undefined || next.kind !== f.kind) return false;
    if (f === next && JSON.stringify(referencedVertexBodies(f, av)) === JSON.stringify(referencedVertexBodies(next, bv))) continue;
    if (f.kind !== 'leaf' || next.kind !== 'leaf') return false;
    const priorShape = resolveLeafShape(f.shape, av), nextShape = resolveLeafShape(next.shape, bv);
    if (priorShape === undefined || nextShape === undefined) return false;
    if (adjusted.has(f.id)) {
      if (subtractAcrossSeam(nextShape, priorShape, []).kind !== 'empty') return false;
    } else if (!sameLandAcrossSeam(priorShape, nextShape)) return false;
    // 形以外の欄は変更しない。
    if (JSON.stringify({ ...f, shape: null }) !== JSON.stringify({ ...next, shape: null })) return false;
  }
  return true;
}

export function subtractRepairPeriods(root: DomainProject, requests: readonly SubtractRequest[], calendar: Calendar): DomainProject | undefined {
  if (requests.length === 0) return root;
  const all = requests.map(({ inconsistency, choice }, i) => {
    const conflict = repairConflict(root, inconsistency, String(i));
    if (conflict === undefined || !inconsistency.featureIds.includes(choice.adjust)) return undefined;
    const priority = conflict.a.featureId === choice.adjust ? conflict.b.featureId : conflict.a.featureId;
    return { conflict, resolution: { conflictId: conflict.id, adjustFeatureId: choice.adjust, priorityFeatureId: priority } };
  });
  if (all.some(v => v === undefined)) return undefined;
  const valid = all.filter(v => v !== undefined);
  const times = sortUniqueTimes([...distinctAnchorTimes(root.histories, calendar), ...requests.flatMap(({ inconsistency }) => inconsistency.timeRange === undefined ? [] : [inconsistency.timeRange.start, ...(inconsistency.timeRange.end === null ? [] : [inconsistency.timeRange.end])])], calendar);
  const steps = times.map(time => ordered(valid.filter((_, i) => active(requests[i]!, time, calendar))));
  if (steps.some(step => step === undefined)) return undefined;
  const taken = collectRawIds(root);
  let ids = createIdGeneratorState();
  const mint = (prefix: string) => {
    const next = nextRawId(prefix, ids, () => 0, taken);
    ids = next.state;
    taken.add(next.value);
    return next.value;
  };
  let work = root;
  for (let i = 0; i < times.length; i++) {
    const time = times[i]!;
    const until = times[i + 1] ?? null;
    for (const { conflict, resolution } of steps[i] ?? []) {
      const scoped: Conflict = { ...conflict, time: { kind: 'range', from: time, spans: [{ from: time, until }] }, slices: [time] };
      const { aShape, bShape } = conflictShapesFor(scoped, work);
      if (detectTerminalOverlaps([{ id: conflict.a.featureId, shape: aShape }, { id: conflict.b.featureId, shape: bShape }]).length === 0) continue;
      const next = applyResolutionAt({ getRoot: () => work, nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) }, time)(work, scoped, resolution);
      if (next === undefined) return undefined;
      work = next;
    }
  }
  // 吸着の書き置きは期限を持たない。期間の決まった削りでそれを作ると、後から置く地物の後追いが
  // 選んでいない期間にも及ぶ。期限付きの書き置きを定義するまではその組の削りを断る。
  const oldMarks = root.snapMarks ?? [], newMarks = work.snapMarks ?? [];
  if (oldMarks.some(mark => !newMarks.some(next => sameSnapMark(mark, next, calendar)))) return undefined;
  if (newMarks.some(mark => !oldMarks.some(old => sameSnapMark(old, mark, calendar)) &&
      (!requests.some(request => active(request, mark.at, calendar)) || requests.some(request => active(request, mark.at, calendar) && request.inconsistency.timeRange?.end !== null)))) return undefined;
  const resultingTimes = sortUniqueTimes([...times, ...distinctAnchorTimes(work.histories, calendar)], calendar);
  for (const time of resultingTimes) {
    if (!requests.some(request => active(request, time, calendar))) {
      if (!sameRecordsAt(root, work, time, calendar)) return undefined;
      continue;
    }
    const adjusted = new Set(requests.filter(request => active(request, time, calendar)).map(request => request.choice.adjust));
    if (!preservesLandAt(root, work, time, adjusted)) return undefined;
    for (let i = 0; i < requests.length; i++) {
      if (!active(requests[i]!, time, calendar)) continue;
      const conflict = valid[i]!.conflict;
      const scoped = { ...conflict, time: { kind: 'point' as const, at: time } };
      const { aShape, bShape } = conflictShapesFor(scoped, work);
      if (detectTerminalOverlaps([{ id: conflict.a.featureId, shape: aShape }, { id: conflict.b.featureId, shape: bShape }]).length !== 0) return undefined;
    }
  }
  return work;
}
