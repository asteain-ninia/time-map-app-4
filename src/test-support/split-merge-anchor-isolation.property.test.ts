// 第50キュー: 分割・結合・競合解決でも、編集していない錨を守る。FR-55/95: 同じ境界への一直線の
// 中間頂点だけは前の錨にも入る。原則2/11/7: 対象地物のより新しい年の記録、共有する境界、明示した
// 削除対象を分けて照合する。
import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, isAreaFeature, referencedVertexIds, withAttributes, withLeafShape, withParentId, type Feature, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type ShapeToolIdPorts, type VertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { prepareSplit } from '../domain/knife/split-geometry';
import { MERGE_STATUS, parentNone, propertyNew, toMergeEditProposal } from '../domain/merge/index';
import { checkConsistency, serialize, type DomainProject, type FeatureHistory } from '../domain/persistence/index';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/default-ui-settings';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { PROCESS_STATUS, REJECTION_KIND, type ProcessResult, type Resolution } from '../domain/consistency/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as y } from '../domain/time/time-point';
import { createVertex, createVertexStore } from '../domain/vertex';
import { createShape, RING_KIND, withRingVertexIds } from '../domain/ring';
import { createLiveKnifeBinding, createLiveMergeBinding } from '../ui/consistency-binding';
import { featuresAt, verticesAt } from '../ui/live-lookup';
import { applyToEnd } from './apply-to-end';
import { mergeOnScreen, splitOnScreen } from './screen-proposals';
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
    uiSettings: DEFAULT_UI_SETTINGS,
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
/** `f` の輪に、`first` と `second` を続けて（向きは問わない）引く辺があるか。 */
const citesEdge = (f: Feature | undefined, first: VertexId, second: VertexId): boolean =>
  f?.kind === FEATURE_KIND.Leaf && f.shape.rings.some(({ vertexIds: ids }) =>
    ids.some((id, i) => {
      const next = ids[(i + 1) % ids.length];
      return (id === first && next === second) || (id === second && next === first);
    }));
const ownLeaf = (e: Entry, owner: FeatureId) => e.anchor.snapshot.features.find(f => f.id === owner);
/** 頂点 `id` が、点 `p` にあるものとして `f` の輪で `first`–`second` の途中（端は含まない）に並ぶか。 */
function citedBetween(e: Entry, owner: FeatureId, id: VertexId, p: WorldCoordinate, first: VertexId, second: VertexId): boolean {
  const f = ownLeaf(e, owner);
  if (f?.kind !== FEATURE_KIND.Leaf || !same(e.anchor.snapshot.vertices.byId.get(id)?.coordinate, p)) return false;
  return f.shape.rings.some(({ vertexIds: ids }) => {
    const [i, j, k] = [ids.indexOf(first), ids.indexOf(second), ids.indexOf(id)];
    if (i < 0 || j < 0 || k < 0) return false;
    const n = ids.length;
    // 片方の端からもう片方の端までの並びの中にあり、その間の頂点がどれも辺の上に乗る。
    return [[i, j], [j, i]].some(([from, to]) => {
      const between = Array.from({ length: (to! - from! + n) % n - 1 }, (_, s) => ids[(from! + 1 + s) % n]!);
      const [a, b] = verticesOf(e, [ids[from!]!, ids[to!]!]);
      return between.includes(id) && verticesOf(e, between).every(q => strictlyOnEdge(a!, b!, q));
    });
  });
}
/** 丸めの許しなしで、点 `p` が辺 a–b の途中（端は含まない）に乗るか。 */
function strictlyOnEdge(a: WorldCoordinate, b: WorldCoordinate, p: WorldCoordinate): boolean {
  const t = pointOn(a, b, p);
  return t !== undefined && t > 0 && t < 1 &&
    (b.lon - a.lon) * (p.lat - a.lat) === (b.lat - a.lat) * (p.lon - a.lon);
}
/**
 * 操作に関わらない地物の記録に入ってよい頂点（FR-55 の例外）を、錨ごとに集める。同じ境は年によって端の頂点の id が違うので、
 * 関わる地物と頂点を共有しない地物にも、境を共有する隣を通って入る。許すのは、次の全部を満たす頂点だけ。
 * - 操作した年に、関わる地物（`untouched` でない地物）が同じ点で引く。
 * - 入る前の辺の途中に、ずれなしで乗る。
 * - その辺を、別の地物が同じ両端の id で引いていて（ほかの年の記録でもよい）、そちらにも同じ頂点が入る。その地物を
 *   たどると、関わる地物に着く（関わらない地物どうしだけに入った頂点は許さない）。
 */
function sharedBorderVertices(before: Root, after: Root, year: number, untouched: ReadonlySet<FeatureId>): ReadonlyMap<Entry, ReadonlySet<VertexId>> {
  type Added = { owner: FeatureId; old: Entry; next: Entry; id: VertexId; p: WorldCoordinate; first: VertexId; second: VertexId };
  const nextOf = new Map(after.histories.map(h => [h.featureId, h]));
  const records = before.histories.flatMap(h => h.series.entries.flatMap(old => {
    const next = nextOf.get(h.featureId)?.series.entries.find(e => e.start.year === old.start.year);
    return next === undefined ? [] : [{ owner: h.featureId, old, next }];
  }));
  const operated = new Set(after.histories.filter(h => !untouched.has(h.featureId)).flatMap(h => h.series.entries
    .filter((e, i) => e.start.year <= year && effectiveEnd(h, i) > year)
    .flatMap(e => e.anchor.snapshot.features.flatMap(referencedVertexIds)
      .map(id => JSON.stringify([id, e.anchor.snapshot.vertices.byId.get(id)?.coordinate])))));
  const waiting: Added[] = records.filter(r => untouched.has(r.owner) && !same(r.old, r.next)).flatMap(r => {
    const [a, b] = [ownLeaf(r.old, r.owner), ownLeaf(r.next, r.owner)];
    if (a?.kind !== FEATURE_KIND.Leaf || b?.kind !== FEATURE_KIND.Leaf) return [];
    const had = new Set(referencedVertexIds(a));
    return referencedVertexIds(b).filter(id => !had.has(id)).flatMap(id => {
      const p = r.next.anchor.snapshot.vertices.byId.get(id)?.coordinate;
      if (p === undefined || !operated.has(JSON.stringify([id, p]))) return [];
      return a.shape.rings.flatMap(ring => ring.vertexIds.flatMap((first, i) => {
        const second = ring.vertexIds[(i + 1) % ring.vertexIds.length]!;
        const [x, z] = verticesOf(r.old, [first, second]);
        return strictlyOnEdge(x!, z!, p) && citedBetween(r.next, r.owner, id, p, first, second)
          ? [{ ...r, id, p, first, second }] : [];
      }));
    });
  });
  const admitted = new Map<Entry, Set<VertexId>>();
  for (let more = true; more;) {
    more = false;
    for (const x of waiting) {
      if (admitted.get(x.old)?.has(x.id) === true) continue;
      const vouched = records.some(r => r.owner !== x.owner &&
        (!untouched.has(r.owner) || admitted.get(r.old)?.has(x.id) === true) &&
        citesEdge(ownLeaf(r.old, r.owner), x.first, x.second) &&
        citedBetween(r.next, r.owner, x.id, x.p, x.first, x.second));
      if (!vouched) continue;
      admitted.set(x.old, (admitted.get(x.old) ?? new Set()).add(x.id));
      more = true;
    }
  }
  return admitted;
}
/** `next` から、許した頂点 `ids` を抜いた記録。抜いた頂点の並ぶ順と回数はここでは分からないので、{@link protectedShape} で確かめる。 */
function withoutVertices(old: Entry, next: Entry, ids: ReadonlySet<VertexId>): Entry {
  const { features, vertices } = next.anchor.snapshot;
  return { ...next, anchor: { ...next.anchor, snapshot: { ...next.anchor.snapshot,
    features: features.map(f => f.kind !== FEATURE_KIND.Leaf ? f :
      withLeafShape(f, createShape(f.shape.rings.map(ring => withRingVertexIds(ring, ring.vertexIds.filter(id => !ids.has(id))))))),
    vertices: createVertexStore([...vertices.byId.values()].filter(v => !ids.has(v.id) || old.anchor.snapshot.vertices.byId.has(v.id))),
  } } };
}
type Difference = { owner: string; start: number; kind: 'missing' | 'content' | 'end' | 'extra' | 'unrelated' };
function compareProtected(before: Root, after: Root, year: number, untouched: ReadonlySet<FeatureId>): Difference[] {
  const failures: Difference[] = [];
  const afterById = new Map(after.histories.map(h => [h.featureId, h]));
  const admitted = sharedBorderVertices(before, after, year, untouched);
  const beforeRaw = recorded(before);
  const afterRaw = recorded({ ...after, histories: after.histories.map(n => {
    const old = before.histories.find(h => h.featureId === n.featureId)?.series.entries;
    return { ...n, series: { ...n.series, entries: n.series.entries.map(e => {
      const was = old?.find(x => x.start.year === e.start.year);
      const ids = was === undefined ? undefined : admitted.get(was);
      return was === undefined || ids === undefined ? e : withoutVertices(was, e, ids);
    }) } };
  }) });
  for (const h of before.histories) {
    const n = afterById.get(h.featureId);
    if (untouched.has(h.featureId)) {
      const kept = same(beforeRaw.histories.find(x => x.featureId === h.featureId), afterRaw.histories.find(x => x.featureId === h.featureId)) &&
        h.series.entries.every((e, i) => protectedShape(e, n!.series.entries[i]!, h.featureId));
      if (!kept) {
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
type Done = { result: ProcessResult<Root>; edits: FeatureId[]; conflictLosers: Set<FeatureId>; conflictParticipants: Set<FeatureId>; adjustedRanges: Map<FeatureId, AdjustedRange[]>; rounds: number };
function settle(
  result: ProcessResult<Root>,
  applied: (choices: readonly Resolution[]) => ProcessResult<Root>,
  edits: FeatureId[],
  policy: Policy,
): Done {
  const conflictLosers = new Set<FeatureId>();
  const conflictParticipants = new Set<FeatureId>();
  const adjustedRanges = new Map<FeatureId, AdjustedRange[]>();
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
  return { result, edits, conflictLosers, conflictParticipants, adjustedRanges, rounds };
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
  const divided = prepareSplit(target, store, line).result;
  if (divided === undefined) return undefined;
  const ids = idsFor(root, step);
  const proposal = splitOnScreen(root, y(year), {
    target, store: store.byId, result: divided,
    choice: createInheritanceChoiceAt(step % 2 === 0 ? 0 : 1),
    nonInherited: { attributes: createBasicAttributes('piece-' + step, year, year), color },
    ids,
  });
  const edit = toEditProposal(proposal, y(year));
  const binding = createLiveKnifeBinding(ids);
  return settle(binding.startProcess(edit), applyToEnd(binding, edit), proposal.newFeatures.map(f => f.id), policy);
}
function merge(root: Root, targets: readonly FeatureId[], year: number, step: number, policy: Policy): Done | undefined {
  const ids = idsFor(root, step);
  const result = mergeOnScreen(root, y(year), {
    features: featuresAt(root, y(year)), vertices: verticesAt(root, y(year)), targetIds: targets,
    parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: createBasicAttributes('merge-' + step, year, year), color }),
    ids,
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
  // 頂点の id が違う年の境を通って届く頂点は、ここでは追わない（{@link sharedBorderVertices} が 1 つずつ確かめる）。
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
/**
 * 分割された錨の内容が、頂点の番号以外は元の錨と同じかどうかを判定する。座標・輪（番号と種類と頂点の
 * 並び）・名前・種別・色・所属は、含まれる全地物で同じでなければならない。頂点が増えるなど、番号の
 * 違いだけでは説明できない変更は許可しない。
 */
function sameExceptVertexIds(old: Entry, next: Entry): boolean {
  const beforeFeatures = old.anchor.snapshot.features;
  const afterFeatures = next.anchor.snapshot.features;
  if (beforeFeatures.length !== afterFeatures.length) return false;
  return beforeFeatures.every(a => {
    const b = afterFeatures.find(f => f.id === a.id);
    if (b === undefined || !same(props(a), props(b))) return false;
    if (a.kind !== FEATURE_KIND.Leaf || b.kind !== FEATURE_KIND.Leaf) return same(a, b);
    if (a.shape.rings.length !== b.shape.rings.length) return false;
    return a.shape.rings.every(r => {
      const n = b.shape.rings.find(s => s.id === r.id);
      return n !== undefined && same({ ...r, vertexIds: undefined }, { ...n, vertexIds: undefined })
        && r.vertexIds.length === n.vertexIds.length
        && same(verticesOf(old, r.vertexIds), verticesOf(next, n.vertexIds));
    });
  });
}
function unselectedLater(before: Root, after: Root, year: number, mergeTargets: ReadonlySet<FeatureId>, adjusted: ReadonlyMap<FeatureId, readonly AdjustedRange[]>, stats?: { divided: number }): Difference[] {
  const failures: Difference[] = [];
  for (const h of before.histories) {
    if (mergeTargets.has(h.featureId)) continue;
    const next = after.histories.find(n => n.featureId === h.featureId);
    h.series.entries.forEach((e, i) => {
      if (e.start.year <= year || insideAdjustedRange(h, i, adjusted)) return;
      const j = next?.series.entries.findIndex(n => n.start.year === e.start.year) ?? -1;
      const n = j < 0 ? undefined : next!.series.entries[j];
      if (n === undefined) { failures.push({ owner: h.featureId, start: e.start.year, kind: 'missing' }); return; }
      if (n.anchor.id !== e.anchor.id || !protectedShape(e, n, h.featureId) || !addedCornersJustified(before, e, n, h.featureId, after)) {
        failures.push({ owner: h.featureId, start: e.start.year, kind: 'content' });
        return;
      }
      // 主体でない地物の錨は、共有頂点の番号を保つために途中の年で分かれることがある（二次錨）。
      // その場合は、元の期間を分割後の錨が隙間なく覆い、最後の終了年が元の終了年と一致し、
      // 分割後のすべての錨の内容が頂点の番号以外は元の錨と同じであることを確認する。
      const oldEnd = effectiveEnd(h, i);
      let coveredUntil = e.start.year;
      let pieces = 0;
      for (let k = j; k < next!.series.entries.length; k++) {
        const piece = next!.series.entries[k]!;
        if (piece.start.year >= oldEnd) break;
        if (piece.start.year !== coveredUntil) {
          failures.push({ owner: h.featureId, start: e.start.year, kind: 'end' });
          return;
        }
        pieces++;
        if (k > j) {
          if (stats !== undefined) stats.divided++;
          if (!sameExceptVertexIds(e, piece)) {
            failures.push({ owner: h.featureId, start: e.start.year, kind: 'content' });
            return;
          }
        }
        coveredUntil = effectiveEnd(next!, k);
        if (coveredUntil >= oldEnd) break;
      }
      // 分割された場合は最初の錨も含め、すべての錨が頂点の番号以外は同じでなければならない
      // （分割されていない錨に許す中間頂点の追加は、分割された錨では認めない）。
      if (pieces > 1 && !sameExceptVertexIds(e, n)) {
        failures.push({ owner: h.featureId, start: e.start.year, kind: 'content' });
      }
      if (coveredUntil !== oldEnd) failures.push({ owner: h.featureId, start: e.start.year, kind: 'end' });
    });
  }
  return failures;
}
const stepArb = fc.record({
  kind: fc.constantFrom('split' as const, 'merge' as const),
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
  const counts = { split: 0, merge: 0, applied: 0, keepEdited: 0, keepOther: 0, checked: 0, laterChecked: 0, divided: 0, sharedBorder: 0, landCells: 0, rejected: 0, skipped: 0 };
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
    const laterStats = { divided: 0 };
    const late = unselectedLater(root, after, step.year, mergeTargets, done.adjustedRanges, laterStats);
    counts.divided += laterStats.divided;
    if (late.length) throw Error('later '+JSON.stringify({i,step,targets,late}));
    counts.laterChecked += root.histories.filter(h => !mergeTargets.has(h.featureId))
      .reduce((n,h) => n + h.series.entries.filter((e,i) => e.start.year > step.year && !insideAdjustedRange(h,i,done.adjustedRanges)).length, 0);
    counts.checked += root.histories.reduce((n,h) => n + h.series.entries.filter(e => untouched.has(h.featureId) || e.start.year < step.year).length, 0);
    for (const ids of sharedBorderVertices(root, after, step.year, untouched).values()) counts.sharedBorder += ids.size;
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
    const sums = { split: 0, merge: 0, applied: 0, keepEdited: 0, keepOther: 0, checked: 0, laterChecked: 0, divided: 0, sharedBorder: 0, landCells: 0, rejected: 0, skipped: 0 };
    fc.sample(fc.array(stepArb, { minLength: 5, maxLength: 15 }), { seed: fcSeed(seed), numRuns: 120 }).forEach((steps, i) => {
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

it('年の重ならない地物が同じ両端の id で引く辺にも、共有する境の頂点は入る', () => {
  // 1000 年の A と、A の終了後に結合してできた地物が、南側の同じ辺を持つ。最後の 1500 年の分割の切り口が A にも
  // 入る。操作列はリテラルで固定する（元はシード 61002 で 64 件生成したうちの 64 件目）。シードから生成する
  // 形だと FC_SEED_OFFSET で別の操作列に差し替わり、この場面に到達するかの確認にならない。
  const steps: Step[] = [
    { kind: 'merge', year: 1500, pick: 9, other: 11, horizontal: false, fraction: 0.25, policy: 'other' },
    { kind: 'split', year: 1200, pick: 15, other: 10, horizontal: true, fraction: 0.75, policy: 'other' },
    { kind: 'merge', year: 1500, pick: 9, other: 6, horizontal: true, fraction: 0.75, policy: 'edited' },
    { kind: 'split', year: 1500, pick: 10, other: 11, horizontal: true, fraction: 0.75, policy: 'edited' },
    { kind: 'merge', year: 1100, pick: 15, other: 12, horizontal: false, fraction: 0.25, policy: 'other' },
    { kind: 'split', year: 1500, pick: 1, other: 11, horizontal: false, fraction: 0.25, policy: 'other' },
    { kind: 'split', year: 1300, pick: 3, other: 10, horizontal: true, fraction: 0.75, policy: 'edited' },
    { kind: 'split', year: 1000, pick: 11, other: 0, horizontal: false, fraction: 0.5, policy: 'other' },
    { kind: 'merge', year: 1400, pick: 2, other: 0, horizontal: true, fraction: 0.25, policy: 'other' },
    { kind: 'merge', year: 1100, pick: 5, other: 6, horizontal: false, fraction: 0.25, policy: 'other' },
    { kind: 'split', year: 1300, pick: 11, other: 13, horizontal: false, fraction: 0.25, policy: 'other' },
    { kind: 'split', year: 1500, pick: 1, other: 1, horizontal: true, fraction: 0.25, policy: 'edited' },
    { kind: 'merge', year: 1300, pick: 4, other: 5, horizontal: false, fraction: 0.75, policy: 'other' },
  ];
  expect(walk(steps, true).sharedBorder).toBeGreaterThan(0);
});

function parentsWorld(): Root {
  const root = rootOf(true);
  const parented = root.histories.map(h => h.featureId === fid('Z') ? h : {
    ...h, series: { entries: h.series.entries.map(e => ({
      ...e, anchor: { ...e.anchor, snapshot: {
        ...e.anchor.snapshot, features: e.anchor.snapshot.features.map(f => {
          if (!isAreaFeature(f)) throw new Error('expected area fixture');
          return withParentId(f, fid(h.featureId === fid('C') ? 'Q' : 'P'));
        }),
      } },
    })) },
  });
  const makeParent = (id: string): FeatureHistory => ({
    featureId: fid(id),
    series: { entries: years.map(year => createAnchorEntry(anchorOf(id+'@'+year, [
      withAttributes(aggregate(id), createBasicAttributes(id+'@'+year, 0, 1)),
    ], []), y(year), null)) },
  });
  return { ...root, histories: [...parented, makeParent('P'),makeParent('Q')] };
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
});

it('主体でない地物の後年の錨が途中で分かれても、隙間なく覆い中身が頂点の番号だけ違えば通る', () => {
  const before = rootOf(false);
  // B の 1200 年の錨（1400 年まで）を 1300 年で分け、後半は頂点 1 つの番号だけを替えたものにする。
  const dividedAt = (firstEnd: number, shiftLon: number): Root => ({
    ...before,
    histories: before.histories.map(h => {
      if (h.featureId !== fid('B')) return h;
      const [first, second, third] = h.series.entries as [Entry, Entry, Entry];
      const leaf = ownLeaf(second, fid('B'));
      if (leaf?.kind !== FEATURE_KIND.Leaf) throw new Error('expected leaf');
      const ring = leaf.shape.rings[0]!;
      const renamed = createVertex(asVertexId('renamed-vertex'), (() => {
        const p = second.anchor.snapshot.vertices.byId.get(ring.vertexIds[0]!)!.coordinate;
        return createCoordinate(p.lon + shiftLon, p.lat);
      })());
      const piece: Entry = {
        ...second,
        start: y(1300),
        end: y(1400),
        anchor: anchorOf('B@1200-divided', [
          withLeafShape(leaf, createShape([withRingVertexIds(ring, [renamed.id, ...ring.vertexIds.slice(1)])])),
        ], [...second.anchor.snapshot.vertices.byId.values()].map(v => v.id === ring.vertexIds[0] ? renamed : v)),
      };
      return { ...h, series: { entries: [first, { ...second, end: y(firstEnd) }, piece, third] } };
    }),
  });
  const stats = { divided: 0 };
  expect(unselectedLater(before, dividedAt(1300, 0), 1100, new Set(), new Map(), stats)).toEqual([]);
  expect(stats.divided).toBe(1);
  // 途中に空きがある形と、分かれた片方の座標が違う形は落ちる。
  expect(unselectedLater(before, dividedAt(1250, 0), 1100, new Set(), new Map()))
    .toContainEqual({ owner: 'B', start: 1200, kind: 'end' });
  expect(unselectedLater(before, dividedAt(1300, 1), 1100, new Set(), new Map()))
    .toContainEqual({ owner: 'B', start: 1200, kind: 'content' });
});

describe('関わらない地物に入ってよいのは、共有する境の途中の頂点だけ', () => {
  // 南の S は 1000 年と 1200 年で、同じ境 (0,5)–(10,5) を別の id の頂点で持つ。北は 1200 年に N から T へ替わる。
  // 1200 年に T を縦に分けると、切り口 (5,5) は S の両方の年と、1000 年の S と境を共有する N に入る。N は T とも S の
  // 1200 年とも頂点を共有しない。
  const v = (id: string, lon: number, lat: number) => createVertex(asVertexId(id), createCoordinate(lon, lat));
  const [p0, p1, p2, p3] = [v('p0', 0, 0), v('p1', 10, 0), v('p2', 10, 5), v('p3', 0, 5)];
  const [q2, q3] = [v('q2', 10, 5), v('q3', 0, 5)];
  type Part = readonly [start: number, end: number | null, ring: readonly ReturnType<typeof v>[]];
  const history = (id: string, ...parts: readonly Part[]): FeatureHistory => {
    const tile = leafTile(id, 0, 0, 1, 1).feature as LeafFeature;
    return { featureId: fid(id), series: { entries: parts.map(([start, end, ring]) => createAnchorEntry(anchorOf(id + '@' + start, [
      withLeafShape(tile, createShape([withRingVertexIds(tile.shape.rings[0]!, ring.map(x => x.id))])),
    ], ring), y(start), end === null ? null : y(end))) } };
  };
  const before: Root = { ...rootOf(false), histories: [
    history('S', [1000, 1200, [p0, p1, p2, p3]], [1200, null, [p0, p1, q2, q3]]),
    history('N', [1000, 1200, [p3, p2, v('n2', 10, 10), v('n3', 0, 10)]]),
    history('T', [1200, null, [q3, q2, v('t2', 10, 10), v('t3', 0, 10)]]),
    // 同じ線の続きに乗るが、どの地物とも境を共有しない。
    history('Z', [1000, null, [v('z0', 40, 5), v('z1', 50, 5), v('z2', 50, 10), v('z3', 40, 10)]]),
  ] };
  const done = split(before, fid('T'), 1200, 7, false, 0.5, 'edited');
  const untouched = new Set([fid('N'), fid('Z')]);
  const after = () => confirm(before, done, 1200, untouched)!;
  const cut = () => referencedVertexIds(leafAt(after(), fid('N'), 1000)!).find(id => !referencedVertexIds(leafAt(before, fid('N'), 1000)!).includes(id))!;
  const edited = (owner: string, f: (e: Entry, leaf: LeafFeature) => Entry): Root => ({ ...after(), histories: after().histories.map(h =>
    h.featureId !== fid(owner) ? h : { ...h, series: { entries: h.series.entries.map(e =>
      e.start.year === 1000 ? f(e, ownLeaf(e, h.featureId) as LeafFeature) : e) } }) });
  const written = (e: Entry, leaf: LeafFeature, ids: readonly VertexId[], bodies = [...e.anchor.snapshot.vertices.byId.values()]): Entry => ({
    ...e, anchor: { ...e.anchor, snapshot: {
      features: [withLeafShape(leaf, createShape([withRingVertexIds(leaf.shape.rings[0]!, ids)]))], vertices: createVertexStore(bodies),
    } } });
  const failing = (broken: Root) => compareProtected(before, broken, 1200, untouched).map(d => d.owner + ':' + d.kind);

  it('年によって id の違う境を通って、共有する隣の辺に入る切り口は通す', () => {
    expect(done?.result.status).toBe(PROCESS_STATUS.Committed);
    expect(independentOwners(before, new Set([fid('T'), ...done!.edits]))).toEqual(untouched);
    expect(cut()).toBeDefined();
    for (const id of ['S', 'N']) expect(referencedVertexIds(leafAt(after(), fid(id), 1000)!)).toContain(cut());
    expect(failing(after())).toEqual([]);
  });
  const moved = (id: () => VertexId, lon: number, lat: number) => (e: Entry, leaf: LeafFeature) =>
    written(e, leaf, leaf.shape.rings[0]!.vertexIds, [...e.anchor.snapshot.vertices.byId.values()].map(x => x.id === id() ? createVertex(x.id, createCoordinate(lon, lat)) : x));
  it.each<[string, string, (e: Entry, leaf: LeafFeature) => Entry]>([
    ['入った頂点が境から目盛り 1 つずれる', 'N', moved(cut, 5, 5.0000001)],
    ['入った頂点が境に沿って目盛り 1 つずれる', 'N', moved(cut, 5.0000001, 5)],
    ['ほかの角が目盛り 1 つずれる', 'N', moved(() => asVertexId('n2'), 10, 10.0000001)],
    ['共有しない辺へ入る', 'N', (e, leaf) => written(e, leaf, [asVertexId('p3'), asVertexId('p2'), asVertexId('n2'), cut(), asVertexId('n3')])],
    ['境の途中でない順に並ぶ', 'N', (e, leaf) => written(e, leaf, [cut(), asVertexId('p3'), asVertexId('p2'), asVertexId('n2'), asVertexId('n3')])],
    ['共有しない辺にも 2 度目が並ぶ', 'N', (e, leaf) => written(e, leaf, [asVertexId('p3'), cut(), asVertexId('p2'), asVertexId('n2'), cut(), asVertexId('n3')])],
    ['境の途中に続けて 2 度並ぶ', 'N', (e, leaf) => written(e, leaf, [asVertexId('p3'), cut(), cut(), asVertexId('p2'), asVertexId('n2'), asVertexId('n3')])],
    ['ほかの角が無くなる', 'N', (e, leaf) => written(e, leaf, leaf.shape.rings[0]!.vertexIds.filter(id => id !== asVertexId('n3')))],
    ['操作した年に誰も引かない頂点も入る', 'N', (e, leaf) => written(e, leaf, [asVertexId('p3'), asVertexId('extra'), ...leaf.shape.rings[0]!.vertexIds.slice(1)], [...e.anchor.snapshot.vertices.byId.values(), v('extra', 2, 5)])],
    ['名前が変わる', 'N', (e, leaf) => ({ ...e, anchor: { ...e.anchor, snapshot: { ...e.anchor.snapshot, features: [withAttributes(leaf, { ...leaf.attributes, name: 'wrong' })] } } })],
    ['終わりが変わる', 'N', e => ({ ...e, end: y(1150) })],
    ['境を共有する相手には入らない', 'S', (e, leaf) => written(e, leaf, leaf.shape.rings[0]!.vertexIds.filter(id => id !== cut()))],
  ])('%s記録は落ちる', (_, owner, f) => {
    expect(failing(edited(owner, f))).toContain('N:unrelated');
  });
  it('境の途中に 2 つ入るとき、並ぶ順が逆なら落ちる', () => {
    const cuts = [v('k1', 3, 5), v('k2', 7, 5)];
    const put = (root: Root, owner: string, year: number, ids: readonly string[]): Root => ({ ...root, histories: root.histories.map(h => h.featureId !== fid(owner) ? h : {
      ...h, series: { entries: h.series.entries.map(e => e.start.year !== year ? e
        : written(e, ownLeaf(e, h.featureId) as LeafFeature, ids.map(asVertexId), [...e.anchor.snapshot.vertices.byId.values(), ...cuts])) } }) });
    const both = put(put(before, 'T', 1200, ['q3', 'k1', 'k2', 'q2', 't2', 't3']), 'S', 1000, ['p0', 'p1', 'p2', 'k2', 'k1', 'p3']);
    expect(failing(put(both, 'N', 1000, ['p3', 'k1', 'k2', 'p2', 'n2', 'n3']))).toEqual([]);
    expect(failing(put(both, 'N', 1000, ['p3', 'k2', 'k1', 'p2', 'n2', 'n3']))).toEqual(['N:unrelated']);
  });
  it('境を共有しない地物に、同じ線の上の頂点が入れば落ちる', () => {
    // T も同じ頂点を操作した年に引いていても、境を共有しない Z には入れない。
    const on = v('on', 45, 5);
    const into = (root: Root, owner: string, year: number) => ({ ...root, histories: root.histories.map(h => h.featureId !== fid(owner) ? h : {
      ...h, series: { entries: h.series.entries.map(e => {
        if (e.start.year !== year) return e;
        const leaf = ownLeaf(e, h.featureId) as LeafFeature;
        const [first, ...rest] = leaf.shape.rings[0]!.vertexIds;
        return written(e, leaf, [first!, on.id, ...rest], [...e.anchor.snapshot.vertices.byId.values(), on]);
      }) } }) });
    expect(failing(into(into(after(), 'Z', 1000), 'T', 1200))).toEqual(['Z:unrelated']);
  });
});
