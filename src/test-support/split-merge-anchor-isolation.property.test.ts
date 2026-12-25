// 第50キュー: 分割・結合・競合解決でも、編集していない錨を守る。
// FR-55/95: 同じ境への一直線の中間頂点だけは前の錨にも入る。
// 原則4/5/8: 本人の後年の記録、共有境、明示した削る相手を分けて照合する。
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, referencedVertexIds, withAttributes, withLeafShape, type Feature, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type ShapeToolIdPorts, type VertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoice, INHERITANCE_SIDE, toEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { buildMergeProposal, MERGE_STATUS, parentNone, propertyNew, toMergeEditProposal } from '../domain/merge/index';
import { checkConsistency, serialize, type DomainProject, type FeatureHistory } from '../domain/persistence/index';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { PROCESS_STATUS, REJECTION_KIND, type ProcessResult, type Resolution } from '../domain/consistency/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as y } from '../domain/time/time-point';
import { createVertex, createVertexStore } from '../domain/vertex';
import { createShape, RING_KIND, withRingVertexIds } from '../domain/ring';
import { createMergeVertexReuseCheck, createVertexReuseCheck } from '../domain/vertex-reuse';
import { createLiveKnifeBinding, createLiveMergeBinding } from '../ui/consistency-binding';
import { featuresAt, verticesAt } from '../ui/live-lookup';
import { applyToEnd } from './apply-to-end';
const calendar = getCalendar('gregorian');
const color = createColorInfo(false, '#123456', '#345678', '#56789a');
const years = [1000, 1200, 1400] as const;
type Root = DomainProject;
type Entry = FeatureHistory['series']['entries'][number];
type Policy = 'edited' | 'other';
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const recorded = (root: Root) => structuredClone(serialize(root));
const props = (f: Feature) => f.kind === FEATURE_KIND.Leaf
  ? { ...f, shape: undefined } : f;
function rootOf(shared: boolean, shiftedFuture = false): Root {
  const a = leafTile('A', 0, 0, 10, 10);
  const b = leafTile('B', shared ? 10 : 20, 0, 10, 10, undefined, shared ? [a] : []);
  const c = leafTile('C', shared ? 20 : 40, 0, 10, 10, undefined, shared ? [b] : []);
  const z = leafTile('Z', 100, 40, 10, 10);
  return {
    histories: [a, b, c, z].map(tile => ({
      featureId: tile.feature.id,
      series: {
        entries: years.map(year => {
          const f = withAttributes(tile.feature, { ...tile.feature.attributes, name: tile.feature.id + '@' + year });
          const vs = shiftedFuture && tile.feature.id === fid('A') && year >= 1200
            ? tile.vertices.map(v => v.coordinate.lon === 0 ? createVertex(v.id, createCoordinate(-1, v.coordinate.lat)) : v)
            : tile.vertices;
          return createAnchorEntry(anchorOf(tile.feature.id + '@' + year, [f], vs), y(year), null);
        }),
      },
    })),
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: false },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}
function idsFor(root: Root, step: number): ShapeToolIdPorts & { getRoot: () => Root } {
  let n = 0;
  return {
    getRoot: () => root,
    nextFeatureId: () => asFeatureId('q50-' + step + '-f-' + ++n),
    nextVertexId: () => asVertexId('q50-' + step + '-v-' + ++n),
    nextRingId: () => asRingId('q50-' + step + '-r-' + ++n),
  };
}
const leafAt = (root: Root, id: FeatureId, year: number): LeafFeature | undefined =>
  featuresAt(root, y(year)).find((f): f is LeafFeature => f.id === id && f.kind === FEATURE_KIND.Leaf);
/** Independent shoelace on the synthetic rectangles (not the production union). */
function leafArea(root: Root, id: FeatureId, year: number): number {
  const f = leafAt(root, id, year);
  if (!f) return 0;
  const store = verticesAt(root, y(year));
  return f.shape.rings.reduce((sum,r) => {
    const points = r.vertexIds.map(id => store.byId.get(id)!.coordinate);
    const double = points.reduce((n,p,i) => {
      const q = points[(i+1)%points.length]!;
      return n+p.lon*q.lat-q.lon*p.lat;
    },0);
    return sum+(r.kind===RING_KIND.Territory?1:-1)*Math.abs(double/2);
  },0);
}
/** For these axis-aligned synthetic materials, every open rectangle between
 * consecutive x/y boundary values has constant occupancy. Compare both
 * maps on the SAME grid; equal total area alone would miss exchanging land. */
function landRows(root: Root, year: number): WorldCoordinate[][][] {
  const store = verticesAt(root,y(year));
  return featuresAt(root,y(year)).flatMap(f => f.kind !== FEATURE_KIND.Leaf ? [] :
    [f.shape.rings.map(r=>r.vertexIds.map(id=>store.byId.get(id)!.coordinate))]);
}
function insideRing(x:number,lat:number,ring:readonly WorldCoordinate[]):boolean {
  let inside=false;
  for(let i=0;i<ring.length;i++){
    const p=ring[i]!,q=ring[(i+1)%ring.length]!;
    if ((p.lat>lat)!==(q.lat>lat) && x<(q.lon-p.lon)*(lat-p.lat)/(q.lat-p.lat)+p.lon) inside=!inside;
  }
  return inside;
}
function occupants(rows:readonly WorldCoordinate[][][],x:number,lat:number):number {
  return rows.filter(rings=>rings.filter(r=>insideRing(x,lat,r)).length%2===1).length;
}
function checkMergeLand(before:Root,after:Root,year:number):number {
  const times=new Set<number>([year]);
  for(const root of [before,after])for(const h of root.histories)for(const e of h.series.entries){
    for(const t of [e.start.year,e.end?.year])if(t!==undefined&&t>=year)times.add(t);
  }
  let cells=0;
  for(const at of times){
    const a=landRows(before,at),b=landRows(after,at);
    const rings=[...a,...b].flat();
    const points=rings.flat();
    // The scope of this independent oracle is rectilinear polygons only.
    // Fail if a material unexpectedly escapes that scope.
    for(const r of rings)for(let i=0;i<r.length;i++){
      const p=r[i]!,q=r[(i+1)%r.length]!;
      if(p.lon!==q.lon&&p.lat!==q.lat)throw Error('non-rectilinear record in rectangular material');
    }
    const xs=[...new Set(points.map(p=>p.lon))].sort((a,b)=>a-b);
    const ys=[...new Set(points.map(p=>p.lat))].sort((a,b)=>a-b);
    for(let i=1;i<xs.length;i++)for(let j=1;j<ys.length;j++){
      const x=(xs[i-1]!+xs[i]!)/2,lat=(ys[j-1]!+ys[j]!)/2;
      const old=occupants(a,x,lat),now=occupants(b,x,lat);
      cells++;
      if(old!==now)throw Error('land '+JSON.stringify({year:at,x,lat,old,now}));
    }
  }
  return cells;
}
function verticesOf(entry: Entry, ids: readonly VertexId[]): WorldCoordinate[] {
  return ids.map(id => {
    const v = entry.anchor.snapshot.vertices.byId.get(id);
    if (v === undefined) throw new Error('missing vertex in own history: ' + id);
    return v.coordinate;
  });
}
// An independent, coordinate-only check: every old corner must occur in the
// same cyclic order, only ordered straight-line intermediate points may be added.
// No polygon boolean library, no comparison to the implementation's trial shape.
function pointOn(a: WorldCoordinate, b: WorldCoordinate, p: WorldCoordinate): number | undefined {
  const dx = b.lon - a.lon, dy = b.lat - a.lat;
  const t = Math.abs(dx) >= Math.abs(dy) ? (p.lon - a.lon) / dx : (p.lat - a.lat) / dy;
  if (!Number.isFinite(t) || t < 0 || t > 1) return undefined;
  return Math.abs(a.lon + t * dx - p.lon) <= 1e-7 && Math.abs(a.lat + t * dy - p.lat) <= 1e-7 ? t : undefined;
}
function refinement(old: readonly WorldCoordinate[], next: readonly WorldCoordinate[]): boolean {
  if (old.length < 3 || next.length < old.length) return false;
  const index = next.findIndex(p => same(p, old[0]));
  if (index < 0) return false;
  const rotated = [...next.slice(index), ...next.slice(0, index), next[index]!];
  let j = 0;
  for (let i = 0; i < old.length; i++) {
    const a = old[i]!, b = old[(i + 1) % old.length]!;
    if (!same(rotated[j], a)) return false;
    let previous = 0;
    for (j++; j < rotated.length && !same(rotated[j], b); j++) {
      const t = pointOn(a, b, rotated[j]!);
      if (t === undefined || t <= previous || t >= 1) return false;
      previous = t;
    }
    if (j >= rotated.length) return false;
  }
  return j === next.length;
}
function protectedShape(old: Entry, next: Entry, owner: FeatureId): boolean {
  const a = old.anchor.snapshot.features.find(f => f.id === owner);
  const b = next.anchor.snapshot.features.find(f => f.id === owner);
  if (a === undefined || b === undefined || !same(props(a), props(b))) return false;
  if (a.kind !== FEATURE_KIND.Leaf || b.kind !== FEATURE_KIND.Leaf) return same(a, b);
  if (a.shape.rings.length !== b.shape.rings.length) return false;
  return a.shape.rings.every(r => {
    const n = b.shape.rings.find(s => s.id === r.id);
    return n !== undefined && same({ ...r, vertexIds: undefined }, { ...n, vertexIds: undefined })
      && refinement(verticesOf(old, r.vertexIds), verticesOf(next, n.vertexIds));
  });
}
/** FR-55/95 permits the same boundary in other eras, even when the two
 * owners do not live in the same year (e.g. a prior owner and its successor).
 * Require evidence beyond collinearity: the point is cited across owners,
 * or the old edge was cited by a different owner somewhere in its history.
 * The refinement check above separately proves the old shape did not move. */
function addedCornersJustified(before: Root, old: Entry, next: Entry, owner: FeatureId, after: Root): boolean {
  const a = old.anchor.snapshot.features.find(f => f.id === owner);
  const b = next.anchor.snapshot.features.find(f => f.id === owner);
  if (a?.kind !== FEATURE_KIND.Leaf || b?.kind !== FEATURE_KIND.Leaf) return true;
  const prior = verticesOf(old, referencedVertexIds(a));
  for (const id of referencedVertexIds(b)) {
    const p = next.anchor.snapshot.vertices.byId.get(id)?.coordinate;
    if (p === undefined) return false;
    if (prior.some(q => same(p, q))) continue;
    const otherCitation = after.histories.some(h => h.featureId !== owner && h.series.entries.some(e =>
      e.anchor.snapshot.features.some(f => f.kind === FEATURE_KIND.Leaf && referencedVertexIds(f).includes(id) &&
        same(e.anchor.snapshot.vertices.byId.get(id)?.coordinate, p))));
    if (otherCitation) continue;
    const sharedOldEdge = a.shape.rings.some(r => r.vertexIds.some((first, i) => {
      const second = r.vertexIds[(i + 1) % r.vertexIds.length]!;
      const [x,z] = verticesOf(old,[first,second]);
      const t = pointOn(x!,z!,p);
      if (t === undefined || t <= 0 || t >= 1) return false;
      return before.histories.some(h => h.featureId !== owner && h.series.entries.some(e =>
        e.anchor.snapshot.features.some(f => f.kind === FEATURE_KIND.Leaf && f.shape.rings.some(ring =>
          ring.vertexIds.some((v,k) => {
            const w = ring.vertexIds[(k+1)%ring.vertexIds.length];
            if (!((v===first && w===second)||(v===second && w===first))) return false;
            const [a,b]=verticesOf(e,[first,second]);
            const pos=pointOn(a!,b!,p);
            return pos !== undefined && pos > 0 && pos < 1;
          })))));
    }));
    if (!sharedOldEdge) return false;
  }
  return true;
}
function effectiveEnd(h: FeatureHistory, index: number): number {
  return Math.min(h.series.entries[index]!.end?.year ?? Infinity, h.series.entries[index + 1]?.start.year ?? Infinity);
}
type Difference = { owner: string; start: number; kind: 'missing' | 'content' | 'end' | 'extra' | 'unrelated' };
function compareProtected(before: Root, after: Root, year: number, untouched: ReadonlySet<FeatureId>): Difference[] {
  const failures: Difference[] = [];
  const afterById = new Map(after.histories.map(h => [h.featureId, h]));
  const beforeRaw = recorded(before);
  const afterRaw = recorded(after);
  for (const h of before.histories) {
    const n = afterById.get(h.featureId);
    if (untouched.has(h.featureId)) {
      if (!same(beforeRaw.histories.find(x => x.featureId === h.featureId), afterRaw.histories.find(x => x.featureId === h.featureId))) {
        failures.push({ owner: h.featureId, start: h.series.entries[0]!.start.year, kind: 'unrelated' });
      }
      continue;
    }
    // Every earlier anchor is preserved, even for the two merge subjects or
    // the explicitly selected conflict loser. Only the effective end after
    // the operation year may change.
    h.series.entries.forEach((e, index) => {
      if (e.start.year >= year) return;
      const j = n?.series.entries.findIndex(x => x.start.year === e.start.year) ?? -1;
      const entry = j < 0 ? undefined : n!.series.entries[j];
      if (entry === undefined) failures.push({ owner: h.featureId, start: e.start.year, kind: 'missing' });
      else if (entry.anchor.id !== e.anchor.id || !protectedShape(e, entry, h.featureId) || !addedCornersJustified(before, e, entry, h.featureId, after)) {
        failures.push({ owner: h.featureId, start: e.start.year, kind: 'content' });
      } else if (Math.min(effectiveEnd(h, index), year) !== Math.min(effectiveEnd(n!, j), year)) {
        failures.push({ owner: h.featureId, start: e.start.year, kind: 'end' });
      }
    });
    for (const e of n?.series.entries ?? []) {
      if (e.start.year < year && !h.series.entries.some(x => x.start.year === e.start.year)) {
        failures.push({ owner: h.featureId, start: e.start.year, kind: 'extra' });
      }
    }
  }
  for (const h of after.histories) {
    if (before.histories.some(x => x.featureId === h.featureId)) continue;
    for (const e of h.series.entries) if (e.start.year < year) failures.push({ owner: h.featureId, start: e.start.year, kind: 'extra' });
  }
  return failures;
}
type AdjustedRange = { from: number; until: number | null };
type Done = { result: ProcessResult<Root>; edits: FeatureId[]; conflictLosers: Set<FeatureId>; conflictParticipants: Set<FeatureId>; adjustedRanges: Map<FeatureId, AdjustedRange[]>; keptSliceYears: Map<FeatureId, Set<number>>; rounds: number };
function settle(
  result: ProcessResult<Root>,
  applied: (choices: readonly Resolution[]) => ProcessResult<Root>,
  edits: FeatureId[],
  policy: Policy,
): Done {
  const conflictLosers = new Set<FeatureId>();
  const conflictParticipants = new Set<FeatureId>();
  const adjustedRanges = new Map<FeatureId, AdjustedRange[]>();
  // 残す側に選んだ地物ごとの、その重なりの検出の切れ目の年（下の keptSplitAtSlice が使う）。
  const keptSliceYears = new Map<FeatureId, Set<number>>();
  let rounds = 0;
  while (result.status === PROCESS_STATUS.ConflictsPending && rounds < 8) {
    rounds++;
    const trial = result.trialState;
    result = applied(result.conflicts.map(c => {
      // Prefer an edited/new face, or its counterpart. Stable fallback when
      // both are edited; exercise both choices instead of silently auto-accept.
      conflictParticipants.add(c.a.featureId);
      conflictParticipants.add(c.b.featureId);
      const aEdited = edits.includes(c.a.featureId);
      const bEdited = edits.includes(c.b.featureId);
      const aWins = aEdited === bEdited ? policy === 'edited'
        : policy === 'edited' ? aEdited : !aEdited;
      const priorityFeatureId = aWins ? c.a.featureId : c.b.featureId;
      const adjustFeatureId = aWins ? c.b.featureId : c.a.featureId;
      conflictLosers.add(adjustFeatureId);
      const sliceYears = keptSliceYears.get(priorityFeatureId) ?? new Set<number>();
      for (const t of c.slices ?? []) sliceYears.add(t.year);
      keptSliceYears.set(priorityFeatureId, sliceYears);
      const range = adjustedRanges.get(adjustFeatureId) ?? [];
      if (c.time.kind === 'range') range.push(...c.time.spans.map(s => ({ from: s.from.year, until: s.until?.year ?? null })));
      else {
        // Point conflicts at a year can change the record effective at that
        // year, until its original next boundary.
        const h = trial.histories.find(h => h.featureId === adjustFeatureId);
        const at = c.time.at.year;
        const i = h === undefined ? -1 : h.series.entries.filter(e => e.start.year <= at).length - 1;
        const end = h !== undefined && i >= 0 ? effectiveEnd(h, i) : Infinity;
        range.push({ from: at, until: Number.isFinite(end) ? end : null });
      }
      adjustedRanges.set(adjustFeatureId, range);
      return { conflictId: c.id, priorityFeatureId, adjustFeatureId };
    }));
  }
  return { result, edits, conflictLosers, conflictParticipants, adjustedRanges, keptSliceYears, rounds };
}
function split(root: Root, id: FeatureId, year: number, step: number, horizontal: boolean, fraction: number, policy: Policy): Done | undefined {
  const target = leafAt(root, id, year);
  if (!target) return undefined;
  const store = verticesAt(root, y(year));
  const coords = referencedVertexIds(target).map(v => store.byId.get(v)!.coordinate);
  const [lo, hi] = [Math.min(...coords.map(p => horizontal ? p.lat : p.lon)), Math.max(...coords.map(p => horizontal ? p.lat : p.lon))];
  const cutting = lo + (hi - lo) * fraction;
  const min = Math.min(...coords.map(p => horizontal ? p.lon : p.lat)) - 1;
  const max = Math.max(...coords.map(p => horizontal ? p.lon : p.lat)) + 1;
  const line = createOpenKnifeLine(horizontal
    ? [createCoordinate(min, cutting), createCoordinate(max, cutting)]
    : [createCoordinate(cutting, min), createCoordinate(cutting, max)]);
  const divided = executeSplit(target, store, line);
  if (divided === undefined) return undefined;
  const ids = idsFor(root, step);
  const proposal = assembleSplitProposal({
    target, store: store.byId, result: divided,
    choice: createInheritanceChoice(step % 2 === 0 ? INHERITANCE_SIDE.A : INHERITANCE_SIDE.B),
    nonInherited: { attributes: createBasicAttributes('piece-' + step, year, year), color },
    ids, reusable: createVertexReuseCheck(root.histories, y(year), calendar, root.snapMarks),
  });
  const edit = toEditProposal(proposal, y(year));
  const binding = createLiveKnifeBinding(ids);
  return settle(binding.startProcess(edit), applyToEnd(binding, edit), proposal.newFeatures.map(f => f.id), policy);
}
function merge(root: Root, targets: readonly FeatureId[], year: number, step: number, policy: Policy): Done | undefined {
  const ids = idsFor(root, step);
  const result = buildMergeProposal({
    features: featuresAt(root, y(year)), vertices: verticesAt(root, y(year)), targetIds: targets,
    parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: createBasicAttributes('merge-' + step, year, year), color }),
    ids, reusable: createMergeVertexReuseCheck(root.histories, y(year), calendar),
  });
  if (result.status !== MERGE_STATUS.Proposal) return undefined;
  const edit = toMergeEditProposal(result.proposal, y(year));
  const binding = createLiveMergeBinding(ids);
  return settle(binding.startProcess(edit), applyToEnd(binding, edit), [result.proposal.resultFeatureId], policy);
}
function confirm(root: Root, done: Done | undefined, year: number, untouched: ReadonlySet<FeatureId>): Root | undefined {
  if (!done) return undefined;
  if (done.result.status === PROCESS_STATUS.Rejected && done.result.kind === REJECTION_KIND.Internal) throw Error(done.result.message);
  if (done.result.status !== PROCESS_STATUS.Committed) return undefined;
  const after = done.result.command.execute(root).state;
  expect(recorded(after)).toEqual(recorded(done.result.state));
  const diff = compareProtected(root, after, year, untouched);
  if (diff.length) throw Error('past ' + JSON.stringify(diff));
  expect(recorded(done.result.command.undo(after).state)).toEqual(recorded(root));
  expect(recorded(done.result.command.redo(root).state)).toEqual(recorded(after));
  return after;
}
describe('分割・結合の年より前と離れた錨', () => {
  it.each([false, true])('共有=%s: 分割の前の錨と別地物の記録', shared => {
    const before = rootOf(shared);
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    const copy = recorded(before);
    const done = split(before, fid('A'), 1100, 1, true, 0.5, 'edited');
    expect(done?.result.status).toBe(PROCESS_STATUS.Committed);
    const untouched = new Set([fid('C'), fid('Z'), ...(shared ? [] : [fid('B')])]);
    const after = confirm(before, done, 1100, untouched)!;
    expect(after).toBeDefined();
    expect(recorded(before)).toEqual(copy);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    const bBefore = before.histories.find(h => h.featureId === fid('B'))!;
    const bAfter = after.histories.find(h => h.featureId === fid('B'))!;
    expect(bAfter.series.entries.map(e => e.start.year)).toEqual(years);
    for (let i = 0; i < years.length; i++) {
      expect(protectedShape(bBefore.series.entries[i]!, bAfter.series.entries[i]!, fid('B'))).toBe(true);
    }
    const oldA = before.histories.find(h => h.featureId === fid('A'))!;
    const laterA = after.histories.find(h => h.featureId === fid('A'))!;
    for (const year of [1200,1400]) {
      expect(protectedShape(oldA.series.entries.find(e=>e.start.year===year)!, laterA.series.entries.find(e=>e.start.year===year)!,fid('A'))).toBe(true);
    }
    const piece = done!.edits[0]!;
    expect(leafAt(after,piece,1100)).toBeDefined();
    expect(leafAt(after,piece,1200)).toBeUndefined(); // FR-44: same shape, authored future anchor.
    if (shared) {
      const atCut = verticesAt(after,y(1100));
      const mid = referencedVertexIds(leafAt(after,fid('B'),1100)!).find(id => same(atCut.byId.get(id)?.coordinate,createCoordinate(10,5)));
      expect(mid).toBeDefined();
      expect(referencedVertexIds(leafAt(after,fid('A'),1100)!)).toContain(mid);
      expect(referencedVertexIds(leafAt(after,piece,1100)!)).toContain(mid);
      for (const e of bAfter.series.entries) {
        expect(e.anchor.snapshot.features.some(f=>referencedVertexIds(f).includes(mid!))).toBe(true);
      }
    }
  });
  it.each([false, true])('共有=%s: 主体の後年の変化を引き継いでも前・別地物を守る', shared => {
    const before = rootOf(shared, true);
    const copy = recorded(before);
    const done = merge(before, [fid('A'), fid('B')], 1100, 2, 'edited');
    expect(done?.result.status).toBe(PROCESS_STATUS.Committed);
    expect(done?.rounds).toBe(0);
    const after = confirm(before, done, 1100, new Set([fid('Z'), ...(shared ? [] : [fid('C')])]))!;
    expect(recorded(before)).toEqual(copy);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(checkBeforeSave(after, calendar)).toEqual([]);
    expect(leafAt(after, fid('A'), 1200)).toBeUndefined();
    expect(leafAt(after, fid('B'), 1200)).toBeUndefined();
    const resultId = done!.edits[0]!;
    expect(leafArea(after, resultId, 1100)).toBeCloseTo(200, 6);
    expect(leafArea(after, resultId, 1200)).toBeCloseTo(210, 6);
    expect(checkMergeLand(before,after,1100)).toBeGreaterThan(0);
    expect(leafAt(after,resultId,1400)?.attributes.name).toBe('merge-2');
    expect(unselectedLater(before,after,1100,new Set([fid('A'),fid('B')]),done!.adjustedRanges)).toEqual([]);
  });
});

describe('後年の錨と重なりで選んだ相手を区別する', () => {
  it.each(['edited', 'other'] as const)('分割の後の異なる形: %s を残す', policy => {
    const before = rootOf(true, true);
    const copy = recorded(before);
    const done = split(before, fid('A'), 1100, 3, true, 0.5, policy);
    expect(done?.result.status).toBe(PROCESS_STATUS.Committed);
    expect(done?.rounds).toBeGreaterThan(0);
    const after = confirm(before, done, 1100, new Set([fid('C'), fid('Z')]))!;
    expect(recorded(before)).toEqual(copy);
    const original = before.histories.find(h => h.featureId === fid('A'))!;
    const current = after.histories.find(h => h.featureId === fid('A'))!;
    const future = original.series.entries[1]!;
    const updated = current.series.entries.find(e => e.start.year === 1200)!;
    expect(updated).toBeDefined();
    if (policy === 'other') {
      expect(done!.conflictLosers.has(done!.edits[0]!)).toBe(true);
      expect(protectedShape(future, updated, fid('A'))).toBe(true);
    } else {
      expect(done!.conflictLosers.has(fid('A'))).toBe(true);
      // The explicitly chosen loser may change shape, but not the name.
      expect(updated.anchor.snapshot.features[0]?.attributes.name).toBe(future.anchor.snapshot.features[0]?.attributes.name);
      expect(protectedShape(future, updated, fid('A'))).toBe(false);
    }
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });
  it('消えた主体は時間的飛び地を越えず、戻った錨の名前と形をそのまま残す', () => {
    // A grows one degree at 1200 and ends 1500; B ends 1150 and returns
    // at 1400. Its returned record is not a later state of the result.
    const initial = rootOf(false, true);
    const before: Root = {
      ...initial, histories: initial.histories.map(h => h.featureId === fid('B')
        ? { ...h, series: { entries: [
          { ...h.series.entries[0]!, end: y(1150) },
          h.series.entries[2]!,
        ] } }
        : h.featureId === fid('A') ? { ...h, series: { entries: h.series.entries.map(e => e.start.year === 1400 ? { ...e, end: y(1500) } : e) } } : h),
    };
    const copy = recorded(before);
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    const done = merge(before, [fid('A'), fid('B')], 1100, 5, 'edited');
    expect(done?.result.status).toBe(PROCESS_STATUS.Committed);
    expect(done?.rounds).toBe(0);
    const after = confirm(before, done, 1100, new Set([fid('C'),fid('Z')]))!;
    const result = done!.edits[0]!;
    expect([1100,1150,1200,1400,1500].map(year=>leafArea(after,result,year))).toEqual([200,100,110,110,0]);
    expect(checkMergeLand(before,after,1100)).toBeGreaterThan(0);
    expect(leafAt(after, fid('B'), 1200)).toBeUndefined();
    const original = before.histories.find(h => h.featureId === fid('B'))!;
    const current = after.histories.find(h => h.featureId === fid('B'))!;
    expect(protectedShape(original.series.entries[1]!,current.series.entries.find(e=>e.start.year===1400)!,fid('B'))).toBe(true);
    expect(leafAt(after,fid('B'),1400)?.attributes.name).toBe('B@1400');
    expect(leafAt(after,result,1400)?.attributes.name).toBe('merge-5');
    expect(recorded(before)).toEqual(copy);
    expect(checkConsistency(after,calendar).inconsistencies).toEqual([]);
    expect(checkBeforeSave(after,calendar)).toEqual([]);
  });
});

function independentOwners(root: Root, participants: ReadonlySet<FeatureId>): Set<FeatureId> {
  const cited = new Set<VertexId>();
  for (const h of root.histories) if (participants.has(h.featureId)) {
    for (const e of h.series.entries) for (const f of e.anchor.snapshot.features)
      for (const id of referencedVertexIds(f)) cited.add(id);
  }
  // A prior merge can give the same corner a new ID (#242); raw same-ID
  // checks alone would label its old holder "unrelated". Follow only the
  // persisted name-change records, not ordinary snap-to-different-corner
  // marks. This is a conservative scope filter across all eras, NOT proof
  // that any geometry or authored property change is allowed.
  let more = true;
  while (more) {
    more = false;
    for (const mark of root.snapMarks ?? []) {
      if (mark.trackedBefore === undefined) continue;
      if (cited.has(mark.from) || cited.has(mark.to)) {
        if (!cited.has(mark.from)) { cited.add(mark.from); more = true; }
        if (!cited.has(mark.to)) { cited.add(mark.to); more = true; }
      }
    }
  }
  // Fixtures are independent top-level leaves; relations are shared
  // vertex names or the explicit conflict participants (not new geometry).
  return new Set(root.histories.filter(h => !participants.has(h.featureId) &&
    h.series.entries.every(e => e.anchor.snapshot.features.every(f =>
      referencedVertexIds(f).every(id => !cited.has(id))))).map(h => h.featureId));
}
function insideAdjustedRange(h: FeatureHistory, i: number, adjusted: ReadonlyMap<FeatureId, readonly AdjustedRange[]>): boolean {
  const start = h.series.entries[i]!.start.year;
  const end = effectiveEnd(h, i);
  return adjusted.get(h.featureId)?.some(r => start < (r.until ?? Infinity) && r.from < end) ?? false;
}
/** 重なりの解決で残した地物の記録が、検出の切れ目の年で、形を変えずに 2 本以上へ割れただけか。
 *
 * 削りは、削った面の新しい角を、残した面の辺の途中へ一直線の頂点として入れる。前の年の記録にも入れると
 * その年に新しい T 字ができるときは、削った年に残した面の歴史の錨を立てて入れる（`shared-edge-insert.ts` の
 * `insertVertexIntoAreaEdge` が、形を変えない部品に `earlierTJunction` などで断られたときの書き方）。割れた
 * 記録は、同じ点の頂点の番号が年で替わるだけで、形・名前・所属は元の記録と同じである。この書き方を続けるかは
 * 所有者の判断を待っている（`docs/現状.md` の B668）。決まるまで、この形だけを通す。
 *
 * 許すのは次を全部満たす割れだけ。どれか 1 つでも外れれば `end` のまま落とす。
 * - その地物を残す側に選んだ重なりの、検出の切れ目の年に始まる記録だけが増えている。
 * - 最初の記録は元の歴史の錨のまま（呼び手が id・形・角を確かめた後で呼ぶ）。
 * - 増えた記録はどれも、元の記録と形が同じ（一直線の頂点が、共有の根拠つきで増えるだけ）。
 * - 最後の記録の終わりが、元の記録の終わりと同じ。 */
function keptSplitAtSlice(before: Root, after: Root, h: FeatureHistory, i: number, next: FeatureHistory, j: number, sliceYears: ReadonlySet<number> | undefined): boolean {
  if (sliceYears === undefined) return false;
  const original = h.series.entries[i]!;
  const originalEnd = effectiveEnd(h, i);
  let k = j;
  while (effectiveEnd(next, k) < originalEnd) {
    const piece = next.series.entries[k + 1];
    if (piece === undefined || piece.start.year !== effectiveEnd(next, k) || !sliceYears.has(piece.start.year)) return false;
    if (!protectedShape(original, piece, h.featureId) || !addedCornersJustified(before, original, piece, h.featureId, after)) return false;
    k++;
  }
  return k > j && effectiveEnd(next, k) === originalEnd;
}
function unselectedLater(before: Root, after: Root, year: number, mergeTargets: ReadonlySet<FeatureId>, adjusted: ReadonlyMap<FeatureId, readonly AdjustedRange[]>, keptSliceYears: ReadonlyMap<FeatureId, ReadonlySet<number>> = new Map()): Difference[] {
  const failures: Difference[] = [];
  for (const h of before.histories) {
    if (mergeTargets.has(h.featureId)) continue;
    const next = after.histories.find(n => n.featureId === h.featureId);
    h.series.entries.forEach((e, i) => {
      if (e.start.year <= year || insideAdjustedRange(h, i, adjusted)) return;
      const j = next?.series.entries.findIndex(n => n.start.year === e.start.year) ?? -1;
      const n = j < 0 ? undefined : next!.series.entries[j];
      if (n === undefined) failures.push({ owner: h.featureId, start: e.start.year, kind: 'missing' });
      else if (n.anchor.id !== e.anchor.id || !protectedShape(e, n, h.featureId) || !addedCornersJustified(before, e, n, h.featureId, after)) {
        failures.push({ owner: h.featureId, start: e.start.year, kind: 'content' });
      } else if (effectiveEnd(h, i) !== effectiveEnd(next!, j) && !keptSplitAtSlice(before, after, h, i, next!, j, keptSliceYears.get(h.featureId))) {
        failures.push({ owner: h.featureId, start: e.start.year, kind: 'end' });
      }
    });
  }
  return failures;
}
const stepArb = fc.record({
  kind: fc.constantFrom('split', 'merge'),
  year: fc.constantFrom(1000, 1050, 1100, 1200, 1300, 1400, 1500),
  pick: fc.nat({ max: 15 }),
  other: fc.nat({ max: 15 }),
  horizontal: fc.boolean(),
  fraction: fc.constantFrom(0.25, 0.5, 0.75),
  policy: fc.constantFrom('edited', 'other') as fc.Arbitrary<Policy>,
});
type Step = typeof stepArb extends fc.Arbitrary<infer T> ? T : never;
function walk(steps: readonly Step[], shared: boolean) {
  let root = rootOf(shared, true);
  const counts = { split: 0, merge: 0, applied: 0, keepEdited: 0, keepOther: 0, checked: 0, laterChecked: 0, landCells: 0, rejected: 0, skipped: 0 };
  for (const [i, step] of steps.entries()) {
    const choices = featuresAt(root, y(step.year)).filter(f => f.kind === FEATURE_KIND.Leaf && f.id !== fid('Z'));
    const target = choices[step.pick % choices.length];
    if (target === undefined) { counts.skipped++; continue; }
    const others = choices.filter(f => f.id !== target.id);
    const neighbor = others[step.other % others.length];
    if (step.kind === 'merge' && neighbor === undefined || step.kind === 'split' && choices.length > 7) { counts.skipped++; continue; }
    const targets = step.kind === 'merge' ? [target.id, neighbor!.id] : [target.id];
    const prior = recorded(root);
    const done = step.kind === 'split'
      ? split(root, target.id, step.year, i + 10, step.horizontal, step.fraction, step.policy)
      : merge(root, targets, step.year, i + 10, step.policy);
    expect(recorded(root)).toEqual(prior);
    if (done === undefined) { counts.skipped++; continue; }
    if (done.result.status === PROCESS_STATUS.Rejected && done.result.kind === REJECTION_KIND.Internal) throw Error(JSON.stringify({ step, result: done.result }));
    if (done.result.status !== PROCESS_STATUS.Committed) { counts.rejected++; continue; }
    const participants = new Set([...targets, ...done.edits, ...done.conflictParticipants]);
    const untouched = independentOwners(root, participants);
    expect(untouched.has(fid('Z'))).toBe(true);
    const after = confirm(root, done, step.year, untouched)!;
    // A merge subject's continuous run is absorbed and a genuine gap may
    // return as the former owner (covered in concrete tests). For split
    // subjects and all other owners, only the actual losing
    // time span can excuse a geometry difference, not the entire history.
    const mergeTargets = new Set(step.kind === 'merge' ? targets : []);
    const late = unselectedLater(root, after, step.year, mergeTargets, done.adjustedRanges, done.keptSliceYears);
    if (late.length) throw Error('later '+JSON.stringify({i,step,targets,late}));
    counts.laterChecked += root.histories.filter(h => !mergeTargets.has(h.featureId))
      .reduce((n,h) => n + h.series.entries.filter((e,i) => e.start.year > step.year && !insideAdjustedRange(h,i,done.adjustedRanges)).length, 0);
    counts.checked += root.histories.reduce((n,h) => n + h.series.entries.filter(e => untouched.has(h.featureId) || e.start.year < step.year).length, 0);
    counts[step.kind]++;
    if (step.kind==='merge') counts.landCells += checkMergeLand(root,after,step.year);
    if (done.rounds) {
      counts.applied++;
      if (step.policy === 'edited') counts.keepEdited++; else counts.keepOther++;
    }
    expect(recorded(root)).toEqual(prior);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(checkBeforeSave(after, calendar)).toEqual([]);
    root = after;
  }
  return counts;
}
function minimizeFailure(steps: readonly Step[], shared: boolean, failure: unknown): Step[] {
  // Deletion-only reduction: accept only the same category of failure, never
  // replace a protection failure with an unrelated exception.
  const fingerprint = (e: unknown) => String(e).match(/^(?:Error: )?(past|later|land) /)?.[1] ?? String(e).split('\n')[0];
  const target = fingerprint(failure);
  let current = [...steps];
  for (let i = 0; i < current.length;) {
    const candidate = current.filter((_, j) => i !== j);
    try { walk(candidate, shared); i++; }
    catch (e) {
      if (fingerprint(e) === target) { current = candidate; i = 0; } else i++;
    }
  }
  return current;
}
describe('実際の分割・結合を前後する年に行う列', () => {
  it.each([false, true])('共有=%s: 固定種の操作列の照合', shared => {
    const seed = shared ? 50002 : 50001;
    const sums = { split: 0, merge: 0, applied: 0, keepEdited: 0, keepOther: 0, checked: 0, laterChecked: 0, landCells: 0, rejected: 0, skipped: 0 };
    fc.sample(fc.array(stepArb, { minLength: 5, maxLength: 15 }), { seed, numRuns: 120 }).forEach((steps, i) => {
      try {
        const result = walk(steps, shared);
        for (const key of Object.keys(sums) as (keyof typeof sums)[]) sums[key] += result[key];
      } catch (e) {
        const minimal = minimizeFailure(steps, shared, e);
        throw new Error(JSON.stringify({ seed, index: i, steps, minimal }) + '\n' + String(e));
      }
    });
    expect(sums.split).toBeGreaterThan(0);
    expect(sums.merge).toBeGreaterThan(0);
    expect(sums.keepEdited).toBeGreaterThan(0);
    expect(sums.keepOther).toBeGreaterThan(0);
    expect(sums.checked).toBeGreaterThan(0);
    expect(sums.laterChecked).toBeGreaterThan(0);
    expect(sums.landCells).toBeGreaterThan(0);
    console.log(JSON.stringify({seed,...sums}));
  }, 120000);
});

function parentsWorld(): Root {
  const root = rootOf(true);
  const parented = root.histories.map(h => h.featureId === fid('Z') ? h : {
    ...h, series: { entries: h.series.entries.map(e => ({
      ...e, anchor: { ...e.anchor, snapshot: {
        ...e.anchor.snapshot, features: e.anchor.snapshot.features.map(f => ({
          ...f, parentId: fid(h.featureId === fid('C') ? 'Q' : 'P'),
        })),
      } },
    })) },
  });
  const makeParent = (id: string, children: string[]): FeatureHistory => ({
    featureId: fid(id),
    series: { entries: years.map(year => createAnchorEntry(anchorOf(id+'@'+year, [
      withAttributes(aggregate(id, children), createBasicAttributes(id+'@'+year, 0, 1)),
    ], []), y(year), null)) },
  });
  return { ...root, histories: [...parented, makeParent('P',['A','B']),makeParent('Q',['C'])] };
}
describe('集約を含む結合でも過去の所属と後年の名前を残す', () => {
  it.each([false,true])('混在=%s', mixed => {
    const before = parentsWorld();
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    const copy = recorded(before);
    const done = merge(before, [fid('P'), fid(mixed ? 'C' : 'Q')], 1100, 30, 'edited');
    expect(done?.result.status).toBe(PROCESS_STATUS.Committed);
    const after = confirm(before, done, 1100, new Set([fid('Z')]))!;
    expect(recorded(before)).toEqual(copy);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    const resultId = done!.edits[0]!;
    for (const id of ['A','B','C']) {
      expect(leafAt(after, fid(id), 1000)?.parentId).toBe(fid(id === 'C' ? 'Q' : 'P'));
      for (const year of [1100, 1200, 1400]) {
        const f = leafAt(after, fid(id), year);
        expect(f?.parentId).toBe(resultId);
        expect(f?.attributes.name).toBe(id+'@'+Math.max(...years.filter(y => y <= year)));
      }
    }
  });
});

it('照合器が未編集の錨の消失・改名・中間頂点の誤追加・終わりの短縮を検出する', () => {
  const before = rootOf(false);
  const done = split(before, fid('A'), 1100, 6, false, 0.5, 'edited');
  const after = confirm(before, done, 1100, new Set([fid('Z')]))!;
  const mutate = (owner: FeatureId, year: number, f: (e: Entry) => Entry): Root => ({
    ...after,
    histories: after.histories.map(h => h.featureId !== owner ? h : {
      ...h, series: { entries: h.series.entries.map(e => e.start.year !== year ? e : f(e)) },
    }),
  });
  const badName = mutate(fid('A'), 1000, e => ({
    ...e, anchor: { ...e.anchor, snapshot: { ...e.anchor.snapshot,
      features: e.anchor.snapshot.features.map(f => withAttributes(f, { ...f.attributes, name: 'wrong' })),
    } },
  }));
  expect(compareProtected(before, badName, 1100, new Set([fid('Z')]))).toContainEqual({owner:'A',start:1000,kind:'content'});
  const badEnd = mutate(fid('A'), 1000, e => ({...e,end:y(1050)}));
  expect(compareProtected(before, badEnd, 1100, new Set([fid('Z')]))).toContainEqual({owner:'A',start:1000,kind:'end'});
  const extra = mutate(fid('B'),1000,e=>{
    const f=e.anchor.snapshot.features[0];
    if(f?.kind!==FEATURE_KIND.Leaf)throw Error('not a leaf');
    const ring=f.shape.rings[0]!;
    const [a,b]=verticesOf(e,ring.vertexIds.slice(0,2));
    const mid=createVertex(asVertexId('false-midpoint'),createCoordinate((a!.lon+b!.lon)/2,(a!.lat+b!.lat)/2));
    return {...e,anchor:{...e.anchor,snapshot:{
      features:[withLeafShape(f,createShape([withRingVertexIds(ring,[ring.vertexIds[0]!,mid.id,...ring.vertexIds.slice(1)])]))],
      vertices:createVertexStore([...e.anchor.snapshot.vertices.byId.values(),mid])
    }}};
  });
  // Collinearity alone is insufficient: B is isolated and no shared cut exists.
  expect(compareProtected(before, extra, 1100, new Set([fid('Z')]))).toContainEqual({owner:'B',start:1000,kind:'content'});
  const dropped = { ...after, histories: after.histories.map(h=>h.featureId!==fid('A')?h:{
    ...h,series:{entries:h.series.entries.filter(e=>e.start.year!==1000)}
  }) };
  expect(compareProtected(before,dropped,1100,new Set([fid('Z')]))).toContainEqual({owner:'A',start:1000,kind:'missing'});
  const futureName = mutate(fid('B'),1400,e=>({...e,anchor:{...e.anchor,snapshot:{...e.anchor.snapshot,
    features:e.anchor.snapshot.features.map(f=>withAttributes(f,{...f.attributes,name:'wrong'}))
  }}}));
  // A's operation or a choice against B at an earlier time does not authorize
  // loss of B's independently authored anchor beyond the end of that conflict.
  expect(unselectedLater(before,futureName,1100,new Set(),new Map([[fid('B'),[{from:1100,until:1200}]]])))
    .toContainEqual({owner:'B',start:1400,kind:'content'});
  // 残した側の記録が割れる形（keptSplitAtSlice）: 残す側に選ばれた地物が、切れ目の年に、同じ形で割れたときだけ通す。
  const splitB = (change: (piece: Entry) => Entry = piece => piece): Root => ({
    ...before,
    histories: before.histories.map(h => h.featureId !== fid('B') ? h : {
      ...h, series: { entries: h.series.entries.flatMap(e => e.start.year !== 1200 ? [e] : [e, change(createAnchorEntry(
        anchorOf('B@1300', e.anchor.snapshot.features, [...e.anchor.snapshot.vertices.byId.values()]), y(1300), null))]) },
    }),
  });
  const keptAt1300 = new Map([[fid('B'), new Set([1300])]]);
  const splitEnd = {owner:'B',start:1200,kind:'end'};
  expect(unselectedLater(before,splitB(),1100,new Set(),new Map(),keptAt1300)).toEqual([]);
  // 重なりで残す側に選ばれていない地物の割れ。
  expect(unselectedLater(before,splitB(),1100,new Set(),new Map())).toContainEqual(splitEnd);
  expect(unselectedLater(before,splitB(),1100,new Set(),new Map(),new Map([[fid('C'), new Set([1300])]]))).toContainEqual(splitEnd);
  // 切れ目の年ではない年の割れ。
  expect(unselectedLater(before,splitB(),1100,new Set(),new Map(),new Map([[fid('B'), new Set([1250])]]))).toContainEqual(splitEnd);
  // 割れた後ろの記録の名前・形・終わりが元の記録と違う。
  const renamedPiece = splitB(piece => ({...piece,anchor:{...piece.anchor,snapshot:{...piece.anchor.snapshot,
    features:piece.anchor.snapshot.features.map(f=>withAttributes(f,{...f.attributes,name:'wrong'}))
  }}}));
  expect(unselectedLater(before,renamedPiece,1100,new Set(),new Map(),keptAt1300)).toContainEqual(splitEnd);
  const movedPiece = splitB(piece => ({...piece,anchor:{...piece.anchor,snapshot:{...piece.anchor.snapshot,
    vertices:createVertexStore([...piece.anchor.snapshot.vertices.byId.values()].map((v,k)=>k===1?createVertex(v.id,createCoordinate(v.coordinate.lon+1,v.coordinate.lat)):v))
  }}}));
  expect(unselectedLater(before,movedPiece,1100,new Set(),new Map(),keptAt1300)).toContainEqual(splitEnd);
  const endedPiece = splitB(piece => ({...piece,end:y(1350)}));
  expect(unselectedLater(before,endedPiece,1100,new Set(),new Map(),keptAt1300)).toContainEqual(splitEnd);
});
