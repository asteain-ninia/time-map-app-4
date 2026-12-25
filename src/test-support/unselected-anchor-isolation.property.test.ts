// Q45: Q16 の実確定の組み合わせを基に、各確定の編集外の錨を独立に照合する。
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parentCreate, parentNone } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createHistory, execute, type Command } from '../domain/command/index';
import { createEditProposal, PROCESS_STATUS, REJECTION_KIND, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { createLeafFeature, FEATURE_KIND, referencedVertexIds, withAttributes, withLeafShape, type LeafFeature, type Feature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { serialize, checkConsistency } from '../domain/persistence/index';
import { addHole, deleteHoleRing, RING_COMMAND_STATUS, RING_DELETE_OUTCOME } from '../domain/ring-edit/commands';
import { snapshotForLeaf } from '../domain/ring-edit/confirm';
import { createShape, createTerritoryRing, RING_KIND, withRingVertexIds } from '../domain/ring';
import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../domain/anchor-series';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore } from '../domain/vertex';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveEditBinding, createLiveShapeEditBinding, createVertexDeleteBinding } from '../ui/consistency-binding';
import { createLiveIntervalBinding } from '../ui/consistency-interval-binding';
import type { DomainRoot } from '../ui/consistency-context';
import { tryCreateDeleteFeatureCommandForRoot } from '../ui/delete-feature-command';
import { featuresAt, verticesAt } from '../ui/live-lookup';
import { buildChangeStartIntent, buildDeleteAnchorIntent, buildEndHereIntent, buildSetEndIntent } from '../ui/property/index';
import { UI_COMMAND_LABEL } from '../ui/shell/command-result';
import { buildVertexDeletePlan } from '../ui/vertex-delete';

const y = timePointYear;
const color = createColorInfo(false, '#101010', '#202020', '#303030');
const kinds = ['add', 'rename', 'move', 'insert', 'deleteVertex', 'hole', 'deleteHole', 'extend', 'changeStart', 'deleteAnchor', 'endHere', 'group', 'detach', 'deleteFeature'] as const;
type Kind = typeof kinds[number];
type Op = { kind: Kind; target: number; year: number };
const opArb = fc.record({
  kind: fc.constantFrom(...kinds),
  target: fc.nat({ max: 15 }),
  year: fc.constantFrom(995, 1000, 1005, 1010, 1015, 1020, 1025, 1030, 1035, 1040),
});
const empty = (): DomainRoot => ({
  histories: [],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: false },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
});
type Snapshot = ReturnType<typeof serialize>;
// Serialize makes a copy; clone separately so the test would detect mutation of
// the returned manifest or of the retained pre-edit project, not just compare aliases.
const recorded = (root: DomainRoot): Snapshot => structuredClone(serialize(root));
function equalRecord(root: DomainRoot, expected: Snapshot) {
  expect(serialize(root)).toEqual(expected);
}
function access(root: DomainRoot, step: number) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`q45-${step}-v-${++n}`),
    nextRingId: () => asRingId(`q45-${step}-r-${++n}`),
  };
}

type Prepared = { command: Command<DomainRoot>; preview?: DomainRoot };
function committed(result: ProcessResult<DomainRoot>): Prepared | undefined {
  if (result.status === PROCESS_STATUS.Rejected && result.kind === REJECTION_KIND.Internal) {
    throw new Error(`unexpected internal rejection: ${result.message}`);
  }
  if (result.status !== PROCESS_STATUS.Committed) return undefined;
  return { command: result.command, preview: result.state };
}
function add(root: DomainRoot, step: number, year: number): Prepared | undefined {
  const id = asFeatureId(`q45-face-${step}`);
  // Each add has a private 12-degree cell. No hidden collision resolver or
  // generated random GUID is involved; all generated IDs are step-qualified.
  const x = -150 + (step % 24) * 12;
  const lat = step < 24 ? -50 : -20;
  const ids = access(root, step);
  const vertices = [[x, lat], [x + 8, lat], [x + 8, lat + 8], [x, lat + 8]].map(([lon, phi]) =>
    createVertex(ids.nextVertexId(), createCoordinate(lon!, phi!)));
  const feature = createLeafFeature(id, createBasicAttributes(id, year, year), color,
    createShape([createTerritoryRing(ids.nextRingId(), vertices.map(v => v.id))]));
  return committed(createLiveAddBinding(ids).startProcess(createEditProposal(id, y(year), {
    feature, vertices, sharedCandidateIds: new Map(),
  })));
}

function prepare(root: DomainRoot, op: Op, step: number): Prepared | undefined {
  if (op.kind === 'add') return add(root, step, op.year);
  const choices = featuresAt(root, y(op.year)).filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf);
  const feature = choices[op.target % choices.length];
  if (feature === undefined) return undefined;
  const ids = access(root, step);
  const store = verticesAt(root, y(op.year));
  const ring = feature.shape.rings.find(r => r.kind === RING_KIND.Territory)!;
  const edit = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.Edit);
  const proposal = (snapshot: Parameters<typeof edit.startProcess>[0]['snapshot']) =>
    createEditProposal(feature.id, y(op.year), snapshot);
  switch (op.kind) {
    case 'rename': {
      const attrs = { ...feature.attributes, name: `q45-name-${step}` };
      return committed(createLiveEditBinding(ids, UI_COMMAND_LABEL.Edit).startProcess(proposal({
        feature: withAttributes(feature, attrs), vertices: [],
      })));
    }
    case 'move': {
      const from = ring.vertexIds[0]!;
      const c = store.byId.get(from)!.coordinate;
      const next = createVertex(ids.nextVertexId(), createCoordinate(c.lon + 0.01, c.lat + 0.01));
      return committed(edit.startProcess(proposal({
        feature, vertices: [next], movedVertexRenames: new Map([[from, next.id]]),
      })));
    }
    case 'insert': {
      const [start, end] = ring.vertexIds;
      const a = store.byId.get(start!)!.coordinate;
      const b = store.byId.get(end!)!.coordinate;
      const mid = createVertex(ids.nextVertexId(), createCoordinate((a.lon + b.lon) / 2, (a.lat + b.lat) / 2));
      const nextRing = withRingVertexIds(ring, [start!, mid.id, ...ring.vertexIds.slice(1)]);
      return committed(edit.startProcess(proposal({
        feature: withLeafShape(feature, createShape(feature.shape.rings.map(r => r.id === ring.id ? nextRing : r))),
        vertices: [mid], edgeInsert: { startVertexId: start!, endVertexId: end!, vertexId: mid.id },
      })));
    }
    case 'deleteVertex': {
      if (ring.vertexIds.length <= 4) return undefined;
      const plan = buildVertexDeletePlan({ getRoot: () => root, getTime: () => y(op.year) },
        { ownerFeatureId: feature.id, vertexIds: new Set([ring.vertexIds[1]!]) });
      return plan?.kind === 'survive'
        ? committed(createVertexDeleteBinding(ids).startProcess(proposal(plan.snapshot))) : undefined;
    }
    case 'hole': {
      if (feature.shape.rings.some(r => r.kind === RING_KIND.Hole)) return undefined;
      const coordinates = ring.vertexIds.map(id => store.byId.get(id)!.coordinate);
      const x = Math.min(...coordinates.map(c => c.lon)) + 2;
      const lat = Math.min(...coordinates.map(c => c.lat)) + 2;
      const hole = addHole(feature, [[x, lat], [x + 2, lat], [x + 2, lat + 2], [x, lat + 2]]
        .map(([lon, phi]) => createCoordinate(lon!, phi!)), store, ids);
      return hole.status === RING_COMMAND_STATUS.Ok
        ? committed(edit.startProcess(proposal(snapshotForLeaf(hole.feature, hole.vertices)))) : undefined;
    }
    case 'deleteHole': {
      const hole = feature.shape.rings.find(r => r.kind === RING_KIND.Hole);
      if (hole === undefined) return undefined;
      const result = deleteHoleRing(feature, hole.id, store);
      return result.kind === RING_DELETE_OUTCOME.FeatureSurvives
        ? committed(edit.startProcess(proposal(snapshotForLeaf(result.feature, [])))) : undefined;
    }
    case 'changeStart':
    case 'deleteAnchor':
    case 'endHere': {
      const h = root.histories.find(h => h.featureId === feature.id)!;
      const r = resolveAt(h.series, y(op.year), getCalendar('gregorian'));
      if (r.kind !== 'present') return undefined;
      const id = r.entry.anchor.id;
      const intent = op.kind === 'changeStart' ? buildChangeStartIntent(feature.id, id, y(op.year + (step % 2 ? 2 : -2))) :
        op.kind === 'deleteAnchor' ? buildDeleteAnchorIntent(feature.id, id) : buildEndHereIntent(feature.id, id, y(op.year));
      const result = createLiveIntervalBinding(ids).start(intent);
      return result.ok ? committed(result.result) : undefined;
    }
    case 'extend': {
      const history = root.histories.find(h => h.featureId === feature.id)!;
      const last = history.series.entries.at(-1)!;
      const result = createLiveIntervalBinding(ids).start(buildSetEndIntent(feature.id, last.anchor.id, y(1040 + step)));
      return result.ok ? committed(result.result) : undefined;
    }
    case 'group':
    case 'detach': {
      const other = choices.find(f => f.id !== feature.id && f.parentId === undefined);
      if (op.kind === 'group' && (other === undefined || feature.parentId !== undefined)) return undefined;
      if (op.kind === 'detach' && feature.parentId === undefined) return undefined;
      const planned = buildAffiliationProposalForTargets(
        featuresAt(root, y(op.year)),
        op.kind === 'group' ? [feature.id, other!.id] : [feature.id],
        op.kind === 'group' ? parentCreate({ name: `q45-group-${step}` }, parentNone) : parentNone,
        { idState: createIdGeneratorState(step, 0), now: () => step, vertexStore: store },
      );
      if (planned.status !== 'proposal') return undefined;
      return committed(createLiveAffiliationBinding(ids).startProcess(toAffiliationEditProposal(planned.proposal, y(op.year))));
    }
    case 'deleteFeature': {
      const result = tryCreateDeleteFeatureCommandForRoot(root, feature.id);
      if (result.kind === 'refused') throw new Error(`delete command unexpectedly refused: ${result.message}`);
      return result.kind === 'ready' ? { command: result.command } : undefined;
    }
  }
}

// 年だけを生成するので、比較は年の大小で行う。月日・他の暦は別の検査の対象。
// 頂点表の余分な体ではなく、錨の地物が実際に引く体を独立の写しにする。
type RawEntry = {
  owner: FeatureId;
  id: string;
  start: number;
  end: number | null;
  feature: Feature;
  corners: { id: VertexId; coordinate: WorldCoordinate | undefined }[];
  physical: unknown;
};
function rawEntries(root: DomainRoot): RawEntry[] {
  return root.histories.flatMap(h => h.series.entries.map(entry => {
    const feature = entry.anchor.snapshot.features.find(f => f.id === h.featureId);
    if (!feature) throw new Error('missing owner in own anchor');
    const vertex = (id: Parameters<typeof entry.anchor.snapshot.vertices.byId.get>[0]) =>
      entry.anchor.snapshot.vertices.byId.get(id)?.coordinate;
    return structuredClone({
      owner: h.featureId, id: entry.anchor.id, start: entry.start.year, end: entry.end?.year ?? null,
      feature, corners: referencedVertexIds(feature).map(id => ({ id, coordinate: vertex(id) })),
      physical: physicalOf(feature, id => vertex(id)),
    });
  }));
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function physicalOf(feature: Feature, vertex: (id: VertexId) => WorldCoordinate | undefined) {
  return feature.kind === FEATURE_KIND.Leaf
    ? { ...feature, shape: feature.shape.rings.map(r => ({ kind: r.kind, id: r.id, coordinates: r.vertexIds.map(vertex) })) }
    : feature;
}
function coordinateOf(e: RawEntry, id: VertexId) {
  return e.corners.find(c => c.id === id)?.coordinate;
}
function atYear(entries: readonly RawEntry[], id: FeatureId, year: number) {
  const entry = entries.filter(e => e.owner === id && e.start <= year).at(-1);
  return entry && (entry.end === null || year < entry.end) ? entry : undefined;
}
function expectedFuture(old: RawEntry[], active: RawEntry, future: RawEntry, op: Op, step: number) {
  // 原則4: 元の値の写しを引き継ぐ。意図的に変えた値で止まる。
  const between = old.filter(e => e.owner === active.owner && e.start > op.year && e.start <= future.start);
  if (op.kind === 'rename' && between.every(e => e.feature.attributes.name === active.feature.attributes.name)) {
    return { category: 'name-carry', physical: physicalOf(withAttributes(future.feature, { ...future.feature.attributes, name: `q45-name-${step}` }), id => coordinateOf(future, id)) };
  }
  if (active.feature.kind !== FEATURE_KIND.Leaf || future.feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const ring = active.feature.shape.rings.find(r => r.kind === RING_KIND.Territory)!;
  const [a, b] = ring.vertexIds;
  const p = coordinateOf(active, a!)!;
  const q = coordinateOf(active, b!)!;
  if (op.kind === 'move' && coordinateOf(future, a!) && between.every(e => {
    const c = coordinateOf(e, a!);
    return c === undefined || same(c, p);
  })) {
    return { category: 'vertex-carry', physical: physicalOf(future.feature, id => id === a
      ? createCoordinate(p.lon + 0.01, p.lat + 0.01) : coordinateOf(future, id)) };
  }
  // README (B150): 同じ辺が同じ座標にある錨へ入れる。端が動いた錨には入れない。
  if (op.kind === 'insert' && same(coordinateOf(future, a!), p) && same(coordinateOf(future, b!), q)) {
    const midpoint = createCoordinate((p.lon + q.lon) / 2, (p.lat + q.lat) / 2);
    let inserted = false;
    const shape = future.feature.shape.rings.map(r => {
      const coordinates: (WorldCoordinate | undefined)[] = [];
      r.vertexIds.forEach((id, i) => {
        coordinates.push(coordinateOf(future, id));
        const next = r.vertexIds[(i + 1) % r.vertexIds.length];
        if ((id === a && next === b) || (id === b && next === a)) {
          coordinates.push(midpoint);
          inserted = true;
        }
      });
      return { kind: r.kind, id: r.id, coordinates };
    });
    if (inserted) return { category: 'edge-carry', physical: { ...future.feature, shape } };
  }
  // 技術方針 §6.22（B654）: 削除した頂点を、同じ位置に持つ写しからも外す。その頂点を別の位置に持つ錨と、
  // 外すと輪が 3 点未満になる錨から先は止まる。頂点を引いていない錨は飛ばす。
  if (op.kind === 'deleteVertex' && same(coordinateOf(future, b!), q)) {
    const ringOf = (e: RawEntry) => e.feature.kind === FEATURE_KIND.Leaf
      ? e.feature.shape.rings.find(r => r.id === ring.id && r.vertexIds.includes(b!)) : undefined;
    const stops = (e: RawEntry) => {
      const c = coordinateOf(e, b!);
      if (c === undefined) return false;
      return !same(c, q) || (ringOf(e)?.vertexIds.length ?? Infinity) <= 3;
    };
    if (ringOf(future) !== undefined && !between.some(stops)) {
      const shape = future.feature.shape.rings.map(r => ({
        kind: r.kind, id: r.id,
        coordinates: (r.id === ring.id ? r.vertexIds.filter(id => id !== b) : r.vertexIds).map(id => coordinateOf(future, id)),
      }));
      return { category: 'delete-carry', physical: { ...future.feature, shape } };
    }
  }
  return undefined;
}
type Change = { kind: Kind; owner: string; start: number; category: string };
function inspect(before: DomainRoot, after: DomainRoot, old: RawEntry[], op: Op, step: number): Change[] {
  const updated = rawEntries(after);
  const afterByStart = new Map(updated.map(e => [JSON.stringify([e.owner, e.start]), e]));
  const local = ['rename', 'move', 'insert', 'deleteVertex', 'hole', 'deleteHole'].includes(op.kind);
  const structural = ['group', 'detach', 'extend', 'changeStart', 'deleteAnchor', 'endHere', 'deleteFeature'].includes(op.kind);
  const choices = featuresAt(before, y(op.year)).filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf);
  const chosen = choices[op.target % choices.length];
  const selected = new Set<FeatureId>();
  if (op.kind !== 'add' && chosen) {
    selected.add(chosen.id);
    if (op.kind === 'group') {
      const other = choices.find(f => f.id !== chosen.id && f.parentId === undefined);
      if (other) selected.add(other.id);
    }
  }
  // 所属・期間・削除では関係する上位領域は記録変更の対象となりうる。
  // どの年の上位でもたどる（過去と将来の親が異なることがある）。
  const related = new Set(selected);
  if (structural) {
    for (let changed = true; changed;) {
      changed = false;
      for (const entry of old) {
        if (!related.has(entry.owner)) continue;
        const feature = before.histories.find(h => h.featureId === entry.owner)?.series.entries
          .find(e => e.anchor.id === entry.id)?.anchor.snapshot.features.find(f => f.id === entry.owner);
        if (feature?.parentId !== undefined && !related.has(feature.parentId)) {
          related.add(feature.parentId); changed = true;
        }
      }
    }
  }
  const differences: Change[] = [];
  const addChange = (entry: RawEntry, category: string) => differences.push({ kind: op.kind, owner: entry.owner, start: entry.start, category });
  for (const e of old) {
    // Direct target in a structural operation is not a protected record; its intervals
    // and parent may change. Ancestors can change membership or disappear.
    if (structural && related.has(e.owner)) continue;
    const n = afterByStart.get(JSON.stringify([e.owner, e.start]));
    const nextStart = old.find(other => other.owner === e.owner && other.start > e.start)?.start ?? Infinity;
    const active = selected.has(e.owner) && e.start <= op.year && op.year < Math.min(e.end ?? Infinity, nextStart);
    if (local && active && e.start === op.year) continue;
    if (!n) { addChange(e, 'lost'); continue; }
    if (e.id !== n.id) addChange(e, 'anchor-id');
    const end = local && active ? op.year : e.end;
    if (n.end !== end) {
      const following = updated.find(other => other.owner === e.owner && other.start > n.start)?.start ?? Infinity;
      if (Math.min(n.end ?? Infinity, following) !== Math.min(end ?? Infinity, nextStart)) addChange(e, 'end');
      else addChange(e, 'end-spelling');
    }
    const origin = local && selected.has(e.owner) && e.start > op.year ? atYear(old, e.owner, op.year) : undefined;
    const expected = origin ? expectedFuture(old, origin, e, op, step) : undefined;
    if (expected && same(expected.physical, n.physical)) addChange(e, expected.category);
    else if (!same(e.physical, n.physical)) addChange(e, 'content');
    else if (expected && !same(expected.physical, e.physical)) addChange(e, 'missing-carry');
    else if (!same(e.feature, n.feature) || !same(e.corners, n.corners)) addChange(e, 'vertex-id-only');
  }
  // For selected leaves in structural edits, compare all original snapshots outside
  // the operation's actual interval. Only the membership fields may change on
  // a group/detach; only the selected dates may change in an interval edit.
  // Aggregates on the ancestry are deliberately not asserted as unchanged.
  const origin = chosen ? atYear(old, chosen.id, op.year) : undefined;
  const selectedEntries = old.filter(e => e.owner === chosen?.id);
  const selectedLast = selectedEntries.at(-1);
  let runEnd = origin ? Math.min(origin.end ?? Infinity, selectedEntries.find(e => e.start > origin.start)?.start ?? Infinity) : Infinity;
  if (origin && op.kind === 'endHere') {
    for (const e of selectedEntries.filter(e => e.start > origin.start)) {
      if (e.start !== runEnd) break;
      runEnd = Math.min(e.end ?? Infinity, selectedEntries.find(other => other.start > e.start)?.start ?? Infinity);
    }
  }
  function withoutMembership(physical: unknown) {
    const copy = { ...(physical as Record<string, unknown>) };
    delete copy.parentId;
    delete copy.topLevelByUser;
    return copy;
  }
  if (structural && op.kind !== 'deleteFeature') for (const e of old.filter(e => selected.has(e.owner))) {
    const n = afterByStart.get(JSON.stringify([e.owner, e.start]));
    if (op.kind === 'group' || op.kind === 'detach') {
      // A new membership can split an old interval, but cannot change a leaf's
      // name, coordinates, rings or colors. At earlier starts even membership
      // itself is protected (principles 4 and 5).
      if (!n) {
        // 2026-12-13 裁定: 所属変更後、すぐ前と同じ中身になった錨は消す。
        // The old anchor may disappear only if its replacement covers the same
        // interval and already contains exactly its recorded state.
        const inherited = atYear(updated, e.owner, e.start);
        const oldNext = old.find(x => x.owner === e.owner && x.start > e.start)?.start ?? Infinity;
        const newNext = inherited ? updated.find(x => x.owner === e.owner && x.start > inherited.start)?.start ?? Infinity : -Infinity;
        // 所属変更の前から、すぐ前の錨と所属も含めて同じ中身だった錨（同じ頂点を 1040 年・1030 年の順に削除してから
        // 1035 年に所属変更する形）は、所属変更の年から先なので新しい所属の写しになり、所属変更の年の錨と同じ中身に
        // なって消える。この錨だけは、所属の外の中身（名前・座標・輪・色）で比べる。利用者が別の所属を書いた錨は、
        // すぐ前の錨と所属が違うので、今までどおり所属も含めて比べる（消えたら structural-lost）。
        const prior = old.filter(x => x.owner === e.owner && x.start < e.start).at(-1);
        const repeated = prior !== undefined && same(e.physical, prior.physical);
        const sameContent = inherited !== undefined && (repeated
          ? same(withoutMembership(e.physical), withoutMembership(inherited.physical))
          : same(e.physical, inherited.physical));
        if (e.start >= op.year && inherited && sameContent &&
            Math.min(inherited.end ?? Infinity, newNext) >= Math.min(e.end ?? Infinity, oldNext)) {
          addChange(e, 'redundant-anchor');
        } else addChange(e, 'structural-lost');
      }
      else if (!same(withoutMembership(e.physical), withoutMembership(n.physical))) addChange(e, 'structural-content');
      else if (e.start < op.year && !same(e.physical, n.physical)) addChange(e, 'past-affiliation');
      continue;
    }
    if (!origin) continue;
    const prior = selectedEntries.findIndex(x => x.id === e.id) === selectedEntries.findIndex(x => x.id === origin.id) - 1;
    if (op.kind === 'deleteAnchor' && e.id === origin.id) continue;
    if (op.kind === 'endHere' && e.start >= op.year && e.start < runEnd) continue;
    const byId = updated.find(x => x.owner === e.owner && x.id === e.id);
    // Moving the chosen start retains its content, including coordinates.
    if (op.kind === 'changeStart' && e.id === origin.id) {
      if (!byId || !same(e.physical, byId.physical)) addChange(e, 'moved-anchor-content');
      continue;
    }
    if (!n) { addChange(e, 'structural-lost'); continue; }
    if (!same(e.physical, n.physical)) {
      // Removing the final reference to an aggregate can remove the entire
      // aggregate record. No path may leave a raw reference to that missing
      // feature; all other fields of the surviving leaf must stay intact.
      const parent = e.feature.parentId;
      if (parent && !after.histories.some(h => h.featureId === parent) &&
        n.feature.parentId === undefined && same(withoutMembership(e.physical), withoutMembership(n.physical))) addChange(e, 'removed-parent');
      else addChange(e, 'structural-content');
    }
    if (n.id !== e.id) addChange(e, 'structural-id');
    const mayChangeEnd = (op.kind === 'extend' && e.id === selectedLast?.id) ||
      ((op.kind === 'deleteAnchor' || op.kind === 'changeStart') && prior) ||
      (op.kind === 'endHere' && e.id === origin.id);
    if (!mayChangeEnd && n.end !== e.end) {
      const oldNext = selectedEntries.find(x => x.start > e.start)?.start ?? Infinity;
      const newNext = updated.find(x => x.owner === e.owner && x.start > n.start)?.start ?? Infinity;
      if (Math.min(n.end ?? Infinity, newNext) !== Math.min(e.end ?? Infinity, oldNext)) addChange(e, 'structural-end');
      else addChange(e, 'end-spelling');
    }
  }
  // New anchors of unselected unrelated owners are also not allowed; unrelated
  // old anchors can appear unchanged even when a spurious later anchor is added.
  const beforeKeys = new Set(old.map(e => JSON.stringify([e.owner, e.start])));
  const beforeOwners = new Set(old.map(e => e.owner));
  for (const n of updated) {
    if (!beforeOwners.has(n.owner) || beforeKeys.has(JSON.stringify([n.owner, n.start]))) continue;
    if (structural && related.has(n.owner)) continue;
    if (local && selected.has(n.owner) && n.start === op.year) continue;
    addChange(n, 'new-anchor');
  }
  return differences;
}
function runSequence(ops: readonly Op[]) {
  let initial = empty();
  for (const step of [0, 1, 2]) {
    const added = add(initial, step, 1000);
    if (!added) throw new Error('initial face rejected');
    initial = added.command.execute(initial).state;
  }
  // Initial anchors in the past and future are real commits, and each has distinct
  // names. This prevents a future anchor from accidentally comparing equal.
  for (const [i, year] of [1010, 1030].entries()) {
    for (const target of [0, 1, 2]) {
      const renamed = prepare(initial, { kind: 'rename', target, year }, 3 + i * 3 + target);
      if (!renamed) throw new Error('initial future anchor rejected');
      initial = renamed.command.execute(initial).state;
    }
  }
  let history = createHistory(initial, ops.length + 1);
  const accepted = new Map<Kind, number>();
  const differences: { step: number; op: Op; diff: Change[] }[] = [];
  let comparisons = 0;
  for (const [i, op] of ops.entries()) {
    const before = history.state;
    const beforeRecord = recorded(before);
    const old = rawEntries(before);
    const result = prepare(before, op, i + 10);
    equalRecord(before, beforeRecord);
    if (!result) continue;
    const next = execute(history, result.command).history;
    if (result.preview !== undefined) equalRecord(next.state, recorded(result.preview));
    if (JSON.stringify(serialize(next.state)) === JSON.stringify(beforeRecord)) continue;
    history = next;
    accepted.set(op.kind, (accepted.get(op.kind) ?? 0) + 1);
    comparisons += old.length;
    const diff = inspect(before, next.state, old, op, i + 10);
    if (diff.length) differences.push({ step: i, op, diff });
    equalRecord(before, beforeRecord);
  }
  return { differences, accepted, comparisons, root: history.state };
}
// Each exception is narrowly characterized above, rather than letting all
// changes made by a particular command through.
const allowed = new Set(['end-spelling', 'name-carry', 'vertex-carry', 'edge-carry', 'delete-carry', 'removed-parent', 'redundant-anchor']);
function unexpected(result: ReturnType<typeof runSequence>) {
  return result.differences.flatMap(d => d.diff.filter(c => !allowed.has(c.category)));
}
function deletionMinimal(ops: readonly Op[], fails: (candidate: readonly Op[]) => boolean): Op[] {
  let current = [...ops];
  for (let i = 0; i < current.length;) {
    const next = current.filter((_, j) => i !== j);
    if (fails(next)) { current = next; i = 0; } else i++;
  }
  return current;
}
function assertSequence(ops: Op[], seed: number, index: number) {
  const r = runSequence(ops);
  const failures = unexpected(r);
  if (failures.length) {
    const fingerprint = failures[0]!.kind + ':' + failures[0]!.category;
    const minimal = deletionMinimal(ops, candidate => {
      try { return unexpected(runSequence(candidate)).some(c => c.kind + ':' + c.category === fingerprint); }
      catch { return false; }
    });
    throw new Error(JSON.stringify({ seed, index, fingerprint, minimal, differences: unexpected(runSequence(minimal)) }));
  }
  return r;
}
describe('編集していない歴史の錨（重ならない末端地物から始める）', () => {
  it.each([45, 464, 465, 17316])('種 %i の14種類の操作列', seed => {
    const coverage = new Map<Kind, number>();
    const classified = new Map<string, number>();
    let comparisons = 0;
    fc.sample(fc.array(opArb, { minLength: 8, maxLength: 30 }), { seed, numRuns: 160 }).forEach((ops, index) => {
      const result = assertSequence(ops, seed, index);
      comparisons += result.comparisons;
      for (const [kind, count] of result.accepted) coverage.set(kind, (coverage.get(kind) ?? 0) + count);
      for (const step of result.differences) for (const d of step.diff) {
        classified.set(d.category, (classified.get(d.category) ?? 0) + 1);
      }
    });
    expect([...coverage.keys()].sort()).toEqual([...kinds].sort());
    expect(comparisons).toBeGreaterThan(0);
    if (seed === 464) expect(classified.get('removed-parent') ?? 0).toBeGreaterThan(0);
    if (seed === 465 || seed === 17316) expect(classified.get('redundant-anchor') ?? 0).toBeGreaterThan(0);
    for (const category of ['name-carry', 'vertex-carry', 'edge-carry', 'delete-carry', 'end-spelling']) {
      expect(classified.get(category) ?? 0).toBeGreaterThan(0);
    }
    console.log(JSON.stringify({ seed, visits: comparisons, accepted: Object.fromEntries(coverage), classified: Object.fromEntries(classified) }));
  }, 120000);
  // A user-authored independent name is a barrier even if the next shape
  // record still copies the old coordinates (principle 4).
  it('前の角の移動と辺への追加は写しに届き、別の名前を書いた錨では改名が止まる', () => {
    for (const kind of ['insert', 'move', 'rename'] as const) {
      const result = assertSequence([{ kind, target: 0, year: 1010 }], 0, 0);
      expect(result.accepted.get(kind)).toBe(1);
      expect(result.differences.flatMap(d => d.diff.map(c => c.category))).toEqual(
        kind === 'insert' ? ['edge-carry'] : kind === 'move' ? ['vertex-carry'] : [],
      );
    }
  });
});

// Explicit edits on a shared edge must affect the connected neighbour, never
// a third independent face. Future anchors with genuine edits protect the new
// coordinate, while a returning edge may receive an insertion again (B150).
const sharedYears = [1000, 1200, 1300, 1400];
function sharedRoot(): DomainRoot {
  const make = (id: string, year: number) => {
    const x = year === 1300 ? 11 : 10;
    const points: [string, number, number][] = id === 'A'
      ? [['s0', x, 0], ['s1', x, 10], ['a3', 0, 10], ['a0', 0, 0]]
      : id === 'B' ? [['s0', x, 0], ['b1', 20, 0], ['b2', 20, 10], ['s1', x, 10]]
      : [['c0', 30, 0], ['c1', 40, 0], ['c2', 40, 10], ['c3', 30, 10]];
    const vertices = points.map(([v, lon, lat]) => createVertex(asVertexId(v), createCoordinate(lon, lat)));
    const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(`${id}@${year}`, 0, 0), color,
      createShape([createTerritoryRing(asRingId(`ring-${id}`), vertices.map(v => v.id))]));
    return createAnchorEntry(createAnchor(asAnchorId(`${id}@${year}`), createAnchorSnapshot([feature], createVertexStore(vertices))), y(year));
  };
  return { ...empty(), histories: ['A', 'B', 'C'].map(id => ({ featureId: asFeatureId(id),
    series: normalizeSeries(sharedYears.map(year => make(id, year)), getCalendar('gregorian')) })) };
}
function polygonAt(root: DomainRoot, id: string, year: number) {
  const e = atYear(rawEntries(root), asFeatureId(id), year)!;
  if (e.feature.kind !== FEATURE_KIND.Leaf) throw new Error('not a face');
  return e.feature.shape.rings[0]!.vertexIds.map(v => coordinateOf(e, v)!);
}
describe('共有辺の既存の錨と意図した引き継ぎ', () => {
  it.each(['move', 'insert'] as const)('%s: 前の錨と離れた地物を保ち、明示の後の座標を壊さない', kind => {
    const before = sharedRoot();
    const raw = rawEntries(before);
    expect(checkConsistency(before, getCalendar('gregorian')).inconsistencies).toEqual([]);
    const result = prepare(before, { kind, target: 0, year: 1100 }, 100);
    expect(result).toBeDefined();
    const after = result!.command.execute(before).state;
    expect(rawEntries(after).filter(e => e.owner === 'C')).toEqual(raw.filter(e => e.owner === 'C'));
    for (const id of ['A', 'B']) {
      expect(polygonAt(after, id, 1000)).toEqual(polygonAt(before, id, 1000));
      const original = polygonAt(before, id, 1100);
      const moved = kind === 'move' ? original.map(p => p.lon === 10 && p.lat === 0 ? createCoordinate(10.01, 0.01) : p)
        : id === 'A' ? [original[0], createCoordinate(10, 5), ...original.slice(1)]
          : [...original, createCoordinate(10, 5)];
      expect(polygonAt(after, id, 1100)).toEqual(moved);
      expect(polygonAt(after, id, 1200)).toEqual(moved);
      expect(polygonAt(after, id, 1300)).toEqual(polygonAt(before, id, 1300));
      expect(polygonAt(after, id, 1400)).toEqual(kind === 'move' ? polygonAt(before, id, 1400) : moved);
      for (const year of sharedYears) expect(atYear(rawEntries(after), asFeatureId(id), year)?.feature.attributes.name).toBe(`${id}@${year}`);
    }
    expect(checkConsistency(after, getCalendar('gregorian')).inconsistencies).toEqual([]);
    expect(rawEntries(before)).toEqual(raw);
  });
});

const sharedOpArb = fc.record({
  kind: fc.constantFrom('rename', 'move', 'insert', 'deleteVertex', 'hole', 'deleteHole') as fc.Arbitrary<Kind>,
  target: fc.nat({ max: 1 }),
  year: fc.constantFrom(1000, 1050, 1100, 1200, 1250, 1300, 1350, 1400),
});
function sharedSequence(ops: readonly Op[]) {
  let root = sharedRoot();
  const coverage = new Map<Kind, number>();
  const changes: Change[] = [];
  for (const [i, op] of ops.entries()) {
    const old = rawEntries(root);
    const result = prepare(root, op, i + 100);
    if (!result) continue;
    const next = result.command.execute(root).state;
    if (same(serialize(next), serialize(root))) continue;
    const after = rawEntries(next);
    coverage.set(op.kind, (coverage.get(op.kind) ?? 0) + 1);
    for (const e of old) {
      if (e.owner !== 'C' && e.start >= op.year) continue;
      const matched = after.find(n => n.owner === e.owner && n.start === e.start);
      if (!matched || matched.id !== e.id || !same(e.physical, matched.physical) ||
          !same(e.corners, matched.corners) || (e.owner === 'C' && e.end !== matched.end)) {
        changes.push({kind: op.kind, owner:e.owner, start:e.start, category: 'shared-past-or-unrelated'});
      } else if (e.owner !== 'C') {
        const oldEnd = Math.min(e.end ?? Infinity, old.find(n => n.owner === e.owner && n.start > e.start)?.start ?? Infinity);
        const newEnd = Math.min(matched.end ?? Infinity, after.find(n => n.owner === e.owner && n.start > matched.start)?.start ?? Infinity);
        if (newEnd !== oldEnd && (newEnd !== op.year || oldEnd < op.year)) {
          changes.push({kind: op.kind, owner: e.owner, start: e.start, category: 'shared-past-end'});
        }
      }
    }
    for (const e of after) {
      if ((e.owner === 'C' || e.start < op.year) && !old.some(n => n.owner === e.owner && n.start === e.start)) {
        changes.push({kind:op.kind,owner:e.owner,start:e.start,category:'shared-past-new'});
      }
    }
    // Prior root may not be rewritten; compare raw snapshot copies.
    expect(rawEntries(root)).toEqual(old);
    root = next;
  }
  return { changes, coverage };
}
it.each([4500, 4501, 4502])('共有境界の時系列操作列（種 %i）', seed => {
  const coverage = new Map<Kind, number>();
  fc.sample(fc.array(sharedOpArb, { minLength: 8, maxLength: 24 }), { seed, numRuns: 100 }).forEach((ops, index) => {
    const r = sharedSequence(ops);
    for (const [kind, count] of r.coverage) coverage.set(kind, (coverage.get(kind) ?? 0) + count);
    if (r.changes.length) {
      const fingerprint = r.changes[0]!.kind + ':' + r.changes[0]!.category;
      const minimal = deletionMinimal(ops, candidate => {
        try { return sharedSequence(candidate).changes.some(c => c.kind + ':' + c.category === fingerprint); }
        catch { return false; }
      });
      throw new Error(JSON.stringify({ seed, index, minimal, changes: sharedSequence(minimal).changes }));
    }
  });
  expect([...coverage.keys()].sort()).toEqual(['deleteHole', 'deleteVertex', 'hole', 'insert', 'move', 'rename']);
  console.log(JSON.stringify({ seed, accepted: Object.fromEntries(coverage) }));
}, 120000);

it('照合器は護る錨の改名・角の移動・余分な錨を見逃さない（故障を合成）', () => {
  const before = sharedRoot();
  const op: Op = { kind: 'rename', target: 0, year: 1100 };
  const committed = prepare(before, op, 100)!;
  const after = committed.command.execute(before).state;
  const old = rawEntries(before);
  expect(inspect(before, after, old, op, 100).filter(d => !allowed.has(d.category))).toEqual([]);
  // Change only a later name the user had explicitly set. The new root uses
  // the real returned state; only the test injects the following defects.
  const replaceEntry = (owner: string, start: number, replace: (e: DomainRoot['histories'][number]['series']['entries'][number]) => DomainRoot['histories'][number]['series']['entries'][number]): DomainRoot => ({
    ...after, histories: after.histories.map(h => h.featureId !== owner ? h : {
      ...h, series: { entries: h.series.entries.map(e => e.start.year === start ? replace(e) : e) },
    }),
  });
  const wrongName = replaceEntry('A', 1200, e => ({
    ...e, anchor: { ...e.anchor, snapshot: { ...e.anchor.snapshot,
      features: e.anchor.snapshot.features.map(f => withAttributes(f, { ...f.attributes, name: 'q45-name-100' })),
    } },
  }));
  expect(inspect(before, wrongName, old, op, 100)).toContainEqual({ kind: 'rename', owner: 'A', start: 1200, category: 'content' });
  const wrongCorner = replaceEntry('C', 1000, e => ({
    ...e, anchor: { ...e.anchor, snapshot: { ...e.anchor.snapshot,
      vertices: createVertexStore([...e.anchor.snapshot.vertices.byId.values()].map(v =>
        v.id === 'c0' ? createVertex(v.id, createCoordinate(31, 0)) : v)),
    } },
  }));
  expect(inspect(before, wrongCorner, old, op, 100)).toContainEqual({ kind: 'rename', owner: 'C', start: 1000, category: 'content' });
  const extra: DomainRoot = { ...after, histories: after.histories.map(h => h.featureId !== 'C' ? h : {
    ...h, series: normalizeSeries([
      ...h.series.entries,
      createAnchorEntry(createAnchor(asAnchorId('unrequested'), h.series.entries[0]!.anchor.snapshot), y(1150)),
    ], getCalendar('gregorian')),
  }) };
  expect(inspect(before, extra, old, op, 100)).toContainEqual({ kind: 'rename', owner: 'C', start: 1150, category: 'new-anchor' });
});

it('照合器は、所属変更で消えた、別の所属を書いた錨を見逃さない（故障を合成）', () => {
  // A の 1200 年の錨は、1000 年の錨と形も名前も同じで、利用者が最上位にした印だけが違う。
  const base = sharedRoot();
  const before: DomainRoot = { ...base, histories: base.histories.map(h => {
    if (h.featureId !== 'A') return h;
    const first = h.series.entries[0]!;
    const snapshot = first.anchor.snapshot;
    const independent = createAnchorSnapshot(
      snapshot.features.map(f => ({ ...f, topLevelByUser: true })), snapshot.vertices);
    return { ...h, series: { entries: [first, createAnchorEntry(createAnchor(asAnchorId('A@1200'), independent), y(1200))] } };
  }) };
  const op: Op = { kind: 'group', target: 0, year: 1100 };
  const committed = prepare(before, op, 100)!;
  const after = committed.command.execute(before).state;
  const old = rawEntries(before);
  expect(inspect(before, after, old, op, 100).filter(d => !allowed.has(d.category))).toEqual([]);
  expect(rawEntries(after).filter(e => e.owner === 'A').map(e => e.start)).toEqual([1000, 1100, 1200]);
  // 1200 年の錨だけを消す。所属の外の中身は 1100 年の錨と同じだが、所属は利用者が書いた違いである。
  const lost: DomainRoot = { ...after, histories: after.histories.map(h => h.featureId !== 'A' ? h : {
    ...h, series: { entries: h.series.entries.filter(e => e.start.year !== 1200) },
  }) };
  expect(inspect(before, lost, old, op, 100)).toContainEqual({ kind: 'group', owner: 'A', start: 1200, category: 'structural-lost' });
});
