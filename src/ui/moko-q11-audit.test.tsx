import { describe, expect, it } from 'vitest';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { applySplitProposal } from '../domain/editing/apply-carve-proposal';
import { createVertexReuseCheck } from '../domain/vertex-reuse';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { executeSplit, largestPieceIndex } from '../domain/knife/split-geometry';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { freshIdPorts } from '../domain/knife/fixtures';
import { createGeoParams } from '../domain/geo/geo-params';
import { createEditProposal, PROCESS_STATUS, type Resolution } from '../domain/consistency/index';
import { type FeatureSnapshot, vertexRenamesOfSnapshot } from '../domain/editing/edit-flow';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createLeafFeature, referencedVertexIds, withLeafShape, withAttributes, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { addEnclave, addHole, deleteHoleRing, deleteTerritoryRing, RING_COMMAND_STATUS, RING_DELETE_OUTCOME } from '../domain/ring-edit/commands';
import { snapshotForLeaf } from '../domain/ring-edit/confirm';
import { intersection, difference, isOk, multiPolygonFromRing } from '../domain/geometry/index';
import { createCoordinate } from '../domain/coordinate';
import { createShape, createTerritoryRing, withRingVertexIds, RING_KIND } from '../domain/ring';
import { createVertex } from '../domain/vertex';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createHistory, execute, undo, redo } from '../domain/command/index';
import { createIdGeneratorState } from '../domain/id-generator';
import { checkVertexCoordinateInvariant } from '../domain/vertex-coordinate-invariant';
import { serialize, manifestToProject, projectsEqual, parseManifest, PARSE_OUTCOME } from '../domain/persistence/index';
import { type DomainRoot } from './consistency-context';
import { createLiveShapeEditBinding, createVertexDeleteBinding, createLiveKnifeBinding } from './consistency-binding';
import { featureByIdAt, verticesAt } from './live-lookup';
import { createLiveExistenceResolver } from './live-existence';
import { buildUnsharePlan } from './live-unshare';
import { buildVertexDeletePlan } from './vertex-delete';
import type { RingId } from '../domain/ids';
import { createSessionStore, TIME_CHANGE_SOURCE } from './state/store';
import { createRedoPreferenceRegistry } from './state/redo-preference';
import { EDIT_MODE } from './state/session';
import { TOOL_ID } from './shell/tools';
import { UI_COMMAND_LABEL } from './shell/command-result';

const cal = getCalendar('gregorian');
const color = createColorInfo(true, '#101010', '#202020', '#303030');
const y = timePointYear;
const f = asFeatureId;
const v = asVertexId;
const empty = (): DomainRoot => ({
  histories: [],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
});
type Point = readonly [number, number];
function add(root: DomainRoot, name: string, points: readonly Point[], ids = points.map((_, i) => name + String(i))) {
  const vertices = points.map(([lon, lat], i) => createVertex(v(ids[i]!), { lon, lat }));
  const feature = createLeafFeature(f(name), createBasicAttributes(name, 0, 9999), color,
    createShape([createTerritoryRing(asRingId(name + '-r'), vertices.map(b => b.id))]));
  return applyAddProposal(root, createEditProposal(feature.id, y(0), { feature, vertices, sharedCandidateIds: new Map() }), cal);
}
function snapProposal(root: DomainRoot, owner: string, year: number, from: string, to: string) {
  const feature = featureByIdAt(root, y(year), f(owner))!;
  const body = verticesAt(root, y(year)).byId.get(v(to))!;
  return createEditProposal(f(owner), y(year), {
    feature, vertices: [createVertex(v(from), body.coordinate)], sharePair: { dragged: v(from), target: v(to) },
  } satisfies FeatureSnapshot);
}
function binding(root: DomainRoot) {
  let n = 0;
  const reserved = new Set(root.histories.flatMap(h => h.series.entries.flatMap(e => [...e.anchor.snapshot.vertices.byId.keys()])));
  return createLiveShapeEditBinding({ getRoot: () => root, nextVertexId: () => {
    let id = v('audit-v-' + String(++n));
    while (reserved.has(id)) id = v('audit-v-' + String(++n));
    return id;
  }, nextRingId: () => asRingId('audit-r-' + String(++n)) }, UI_COMMAND_LABEL.Edit);
}
function storeAt(root: DomainRoot, year: number) {
  const store: ReturnType<typeof createSessionStore<DomainRoot>> = createSessionStore<DomainRoot>({
    initialDomain: root, initial: { currentTime: y(year), mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditVertex },
    existence: createLiveExistenceResolver(() => store.getState().domain),
  });
  return store;
}
function reload(root: DomainRoot) {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('parse refused: ' + parsed.outcome);
  return manifestToProject(parsed.manifest);
}

describe('第11キュー独立調査', () => {
  it('B464: 吸着元・吸着先の所有者別に、同じ操作の取り消しを比較する', () => {
    const base = add(add(empty(), 'A', [[0, 0], [4, 0], [0, 4]]), 'B', [[6, 0], [10, 0], [10, 4]]);
    const proposal = snapProposal(base, 'A', 1000, 'A1', 'B0');
    const result = binding(base).startProcess(proposal);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const preference = { featureId: f('A'), vertexRenames: vertexRenamesOfSnapshot(proposal.snapshot)! };
    const registry = createRedoPreferenceRegistry<DomainRoot>();
    registry.remember(result.command, preference);
    const history = execute(createHistory(base), result.command).history;
    const undone = undo(history);
    for (const owner of ['A', 'B']) {
      const store = storeAt(result.state, 1000);
      store.getState().replaceVertexSelection(f(owner), [v('B0')]);
      expect([...store.getState().selection.vertexIds]).toEqual([v('B0')]);
      store.getState().applyUndoRedoResult(undone.history.state, undone.result, registry.preferenceForNextUndo(history));
      // B464 の未解決の挙動は手動の調査出力とし、誤った動作を合格条件にしない。
      if (owner === 'A') expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
      else if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('B464 neighbor after undo', [...store.getState().selection.vertexIds]);
      expect(referencedVertexIds(featureByIdAt(undone.history.state, y(1000), f(owner))!))
        .toContain(v(owner === 'A' ? 'A1' : 'B0'));
    }
  });

  it('B465: 共有解除の実プランで番号だけ変わった頂点を両方向で年替えする', () => {
    const root = add(add(empty(), 'A', [[0, 0], [4, 0], [0, 4]]), 'B', [[4, 0], [8, 0], [8, 4]], ['A1', 'B1', 'B2']);
    const intent = { ownerFeatureId: f('A'), vertexIds: new Set([v('A1')]) };
    const plan = buildUnsharePlan({
      getRoot: () => root, getTime: () => y(1000), idState: createIdGeneratorState(),
      now: () => 123, reservedVertexIds: new Set<string>(),
    }, intent)!;
    expect(plan.createdVertexIds).toHaveLength(1);
    const newId = plan.createdVertexIds[0]!;
    let after = root;
    for (const row of plan.snapshots) {
      after = applyEditProposal(after, createEditProposal(row.featureId, y(1000), row.snapshot), cal);
    }
    if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('B465 marks', after.snapMarks);
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
    expect(projectsEqual(after, reload(after))).toBe(true);
    for (const [from, to, id] of [[500, 1500, v('A1')], [1500, 500, newId]] as const) {
      const store = storeAt(after, from);
      store.getState().replaceVertexSelection(f('A'), [id]);
      expect([...store.getState().selection.vertexIds]).toEqual([id]);
      store.getState().setCurrentTime(y(to), TIME_CHANGE_SOURCE.Slider);
      if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('B465 timeline', from, to, [...store.getState().selection.vertexIds]);
      // Control: neighbour's stable id is retained across the same transition.
      store.getState().setCurrentTime(y(from), TIME_CHANGE_SOURCE.Slider);
      store.getState().replaceVertexSelection(f('B'), [v('A1')]);
      store.getState().setCurrentTime(y(to), TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    }
  });

  it('B465: 後ろの錨が元番号を引く面を分けた時の選択の追従を観測する', () => {
    let root = add(empty(),'A',[[0,0],[10,0],[10,10],[0,10]]);
    const original = featureByIdAt(root,y(2000),f('A'))!;
    root = applyEditProposal(root,createEditProposal(f('A'),y(2000),{
      feature:withAttributes(original,createBasicAttributes('改名',0,9999)),vertices:[],
    }),cal);
    const feature = featureByIdAt(root,y(1000),f('A')) as LeafFeature;
    const store = verticesAt(root,y(1000));
    const cut = executeSplit(feature,store,createOpenKnifeLine([createCoordinate(-1,7),createCoordinate(11,7)]));
    if (cut === undefined) throw new Error('分けられない');
    const proposal = assembleSplitProposal({ target:feature,store:store.byId,result:cut,
      choice:createInheritanceChoiceAt(largestPieceIndex(cut,createGeoParams(40075,0))),
      nonInherited:{attributes:createBasicAttributes('片',1000,9999),color}, ids:freshIdPorts(),
      reusable:createVertexReuseCheck(root.histories,y(1000),cal,root.snapMarks),
    });
    const split = applySplitProposal(root,toEditProposal(proposal,y(1000)),cal);
    const nextId = proposal.vertexRemap.get(v('A0'))!;
    expect(nextId).not.toBe(v('A0'));
    expect(referencedVertexIds(featureByIdAt(split,y(1000),f('A'))!)).toContain(v('A0'));
    expect(checkVertexCoordinateInvariant(split.histories).divergences).toEqual([]);
    expect(projectsEqual(split,reload(split))).toBe(true);
    const ui = storeAt(split,500);
    ui.getState().replaceVertexSelection(f('A'),[v('A0')]);
    expect([...ui.getState().selection.vertexIds]).toEqual([v('A0')]);
    ui.getState().setCurrentTime(y(1000),TIME_CHANGE_SOURCE.Slider);
    if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('B465 split ordinary control', nextId, split.snapMarks, [...ui.getState().selection.vertexIds]);
    expect([...ui.getState().selection.vertexIds]).toEqual([v('A0')]);
  });

  it('B465: 共有辺を持つ面を古い年で分割した場合の反証（番号が過去も揃う）', () => {
    let root = add(add(empty(),'A',[[0,0],[10,0],[10,10],[0,10]]),
      'B',[[10,0],[20,0],[20,10],[10,10]],['A1','B1','B2','A2']);
    for (const owner of ['A','B']) {
      root = applyEditProposal(root,createEditProposal(f(owner),y(2000),{
        feature:withAttributes(featureByIdAt(root,y(2000),f(owner))!,createBasicAttributes('後の改名',0,9999)),
        vertices:[],
      }),cal);
    }
    const feature = featureByIdAt(root,y(1000),f('A')) as LeafFeature;
    const store = verticesAt(root,y(1000));
    const cut = executeSplit(feature,store,createOpenKnifeLine([createCoordinate(3,-1),createCoordinate(3,11)]));
    if (cut === undefined) throw new Error('分けられない');
    for (const inheritIndex of [0,1]) {
      const proposal = assembleSplitProposal({ target:feature,store:store.byId,result:cut,
        choice:createInheritanceChoiceAt(inheritIndex),
        nonInherited:{attributes:createBasicAttributes('片',1000,9999),color}, ids:freshIdPorts(),
        reusable:createVertexReuseCheck(root.histories,y(1000),cal,root.snapMarks),
      });
      const split = applySplitProposal(root,toEditProposal(proposal,y(1000)),cal);
      // 隣 B の角は、番号が替わる選び方でも以前の錨から同じ番号に揃う。
      const idsAt = (year:number) => referencedVertexIds(featureByIdAt(split,y(year),f('B'))!);
      for (const id of [idsAt(500)[0]!,idsAt(500)[3]!]) {
        expect(idsAt(1000)).toContain(id);
        expect(idsAt(2000)).toContain(id);
        const ui = storeAt(split,500);
        ui.getState().replaceVertexSelection(f('B'),[id]);
        for (const year of [1000,2000,500]) {
          ui.getState().setCurrentTime(y(year),TIME_CHANGE_SOURCE.Slider);
          expect([...ui.getState().selection.vertexIds]).toEqual([id]);
        }
      }
      if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('B465 split stable control',inheritIndex,idsAt(500),idsAt(1000),idsAt(2000));
      expect(checkVertexCoordinateInvariant(split.histories).divergences).toEqual([]);
    }
  });

  it('B463: 目盛りより細いという理由だけで全ての重なりを見送れない対照', () => {
    const triangle = multiPolygonFromRing([createCoordinate(-10,20),
      createCoordinate(-4.2105263,15.037594), createCoordinate(-6.3157895,16.8421053)]);
    const common = intersection(triangle, triangle);
    expect(isOk(common)).toBe(true);
    if (isOk(common)) expect(common.result).toHaveLength(1);
    const cut = difference(triangle, triangle);
    expect(isOk(cut)).toBe(true);
    if (isOk(cut)) expect(cut.result).toHaveLength(0);
  });

  it('B463: 3回の吸着と優先選択8通りの観測', () => {
    const root = add(add(add(empty(), 'T01', [[-20,10],[-10,10],[-10,20],[-20,20]]),
      'T11', [[-10,10],[0,10],[0,20],[-10,20]], ['T011','T111','T112','T012']),
      'D', [[4,0],[12,0],[12,8],[4,8]]);
    const steps = [['D',2500,'D0','T012'], ['T01',3000,'T013','T112'], ['T11',1500,'T112','D3']] as const;
    for (let mask = 0; mask < 8; mask++) {
      let current = root;
      const trace: string[] = [];
      for (const [i,[owner,year,from,to]] of steps.entries()) {
        const b = binding(current);
        const proposal = snapProposal(current, owner, year, from, to);
        let result = b.startProcess(proposal);
        const choices = new Map<string, Resolution>();
        for (let round = 0; round < 6 && result.status === PROCESS_STATUS.ConflictsPending; round++) {
          for (const conflict of result.conflicts) {
            const [p,a] = (mask & (1 << i)) === 0 ? [conflict.a,conflict.b] : [conflict.b,conflict.a];
            choices.set(String(conflict.id), { conflictId: conflict.id, priorityFeatureId:p.featureId, adjustFeatureId:a.featureId });
          }
          result = b.applyResolutionsFor(proposal)([...choices.values()]);
        }
        trace.push(result.status + (result.status === PROCESS_STATUS.Rejected ? ':' + result.message + JSON.stringify(result.detail) : ''));
        if (result.status !== PROCESS_STATUS.Committed) break;
        current = result.state;
      }
      if (mask === 3 || mask === 7) expect(trace).toEqual(['committed', 'committed', 'committed']);
      if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('B463', mask, trace);
    }
  });
});

describe('同じ年の大きな面の繰り返し移動（純粋確定経路の測定）', () => {
  it('400・1600頂点の面を同一年に8回移動して番号・書き置きを検査する', () => {
    for (const size of [400, 1600]) {
      const points: Point[] = Array.from({ length: size }, (_, i) => {
        const angle = 2 * Math.PI * i / size;
        return [Math.round(10 * Math.cos(angle) * 1e7) / 1e7,
          Math.round(10 * Math.sin(angle) * 1e7) / 1e7] as const;
      });
      const original = add(empty(), 'P', points);
      const samples: number[][] = [];
      for (let trial = 0; trial < 4; trial++) {
        let root = original;
        const times: number[] = [];
        for (let step = 1; step <= 8; step++) {
          const old = featureByIdAt(root, y(1000), f('P'))!;
          const source = verticesAt(root, y(1000));
          const renames = new Map(referencedVertexIds(old).map((id, i) => [id, v('p-' + String(step) + '-' + String(i))]));
          const vertices = [...renames].map(([from,to]) => {
            const c = source.byId.get(from)!.coordinate;
            return createVertex(to, { lon: Math.round((c.lon + 0.125) * 1e7) / 1e7, lat: c.lat });
          });
          const proposal = createEditProposal(f('P'), y(1000), { feature: old, vertices, movedVertexRenames: renames });
          const start = performance.now();
          root = applyEditProposal(root, proposal, cal);
          times.push(performance.now() - start);
          expect(root.snapMarks).toHaveLength(size);
          expect(referencedVertexIds(featureByIdAt(root, y(1000), f('P'))!)).toEqual([...renames.values()]);
        }
        expect(checkVertexCoordinateInvariant(root.histories).divergences).toEqual([]);
        expect(projectsEqual(root, reload(root))).toBe(true);
        samples.push(times);
      }
      if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('q11 performance', size, JSON.stringify(samples));
    }
  }, 120000);
});

describe('輪の編集を実際の整合維持の束ねで検証', () => {
  it('穴・穴内の飛び地・外の飛び地を追加して順に削除、年・保存・undo/redoを検査する', () => {
    let root = add(empty(), 'A', [[0,0],[20,0],[20,20],[0,20]]);
    let history = createHistory(root);
    let n = 0;
    const ids = { nextVertexId: () => v('ring-v-' + String(++n)), nextRingId: () => asRingId('ring-r-' + String(++n)) };
    const face = (year: number): LeafFeature => featureByIdAt(root, y(year), f('A')) as LeafFeature;
    const coords = (root: DomainRoot) => new Map(root.histories.flatMap(h => h.series.entries.flatMap(e =>
      [...e.anchor.snapshot.vertices.byId].map(([id,b]) => [id, b.coordinate] as const))));
    const commit = (snapshot: FeatureSnapshot, year: number) => {
      const before = root;
      const live = snapshot.vertexDelete === undefined ? binding(root) : createVertexDeleteBinding({ getRoot: () => root });
      const result = live.startProcess(createEditProposal(f('A'), y(year), snapshot));
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
      history = execute(history, result.command).history;
      root = history.state;
      const a = coords(root);
      for (const [id, coordinate] of coords(before)) expect(a.get(id)).toEqual(coordinate);
      expect(checkVertexCoordinateInvariant(root.histories).divergences).toEqual([]);
      expect(projectsEqual(root, reload(root))).toBe(true);
      const undone = undo(history).history;
      expect(projectsEqual(undone.state, before)).toBe(true);
      expect(projectsEqual(redo(undone).history.state, root)).toBe(true);
    };
    const addAndRemoveMidpoint = (ringId: RingId, at: number) => {
      const before = face(at);
      const ring = before.shape.rings.find(r => r.id === ringId)!;
      const [start,end] = ring.vertexIds;
      const vertexStore = verticesAt(root,y(at));
      const a = vertexStore.byId.get(start!)!.coordinate;
      const b = vertexStore.byId.get(end!)!.coordinate;
      const mid = createVertex(ids.nextVertexId(), { lon:(a.lon+b.lon)/2,lat:(a.lat+b.lat)/2 });
      const newRing = withRingVertexIds(ring, [start!, mid.id, ...ring.vertexIds.slice(1)]);
      const reshaped = withLeafShape(before,createShape(before.shape.rings.map(r => r.id === ringId ? newRing : r)));
      commit({feature:reshaped,vertices:[mid],edgeInsert:{startVertexId:start!,endVertexId:end!,vertexId:mid.id}},at);
      expect(referencedVertexIds(face(at))).toContain(mid.id);
      const plan = buildVertexDeletePlan({ getRoot: () => root, getTime: () => y(at+25) },
        {ownerFeatureId:f('A'),vertexIds:new Set([mid.id])});
      if (plan?.kind !== 'survive') throw new Error(plan?.kind ?? 'no-op');
      commit(plan.snapshot,at+25);
      expect(referencedVertexIds(face(at+25))).not.toContain(mid.id);
      expect(referencedVertexIds(face(at))).toContain(mid.id);
    };
    const points = (p: readonly Point[]) => p.map(([lon,lat]) => createCoordinate(lon,lat));
    const hole = addHole(face(1000), points([[3,3],[17,3],[17,17],[3,17]]), verticesAt(root,y(1000)), ids);
    if (hole.status !== RING_COMMAND_STATUS.Ok) throw new Error(hole.status);
    commit(snapshotForLeaf(hole.feature,hole.vertices),1000);
    const holeId = face(1000).shape.rings.find(r => r.kind === RING_KIND.Hole)!.id;
    addAndRemoveMidpoint(holeId,1100);
    const inside = addEnclave(face(1200), points([[6,6],[9,6],[6,9]]), ids, verticesAt(root,y(1200)));
    if (inside.status !== RING_COMMAND_STATUS.Ok) throw new Error(inside.status);
    commit(snapshotForLeaf(inside.feature,inside.vertices),1200);
    const innerId = face(1200).shape.rings.find(r => r.kind === RING_KIND.Territory && r.id !== asRingId('A-r'))!.id;
    const outside = addEnclave(face(1300), points([[25,25],[28,25],[25,28]]), ids, verticesAt(root,y(1300)));
    if (outside.status !== RING_COMMAND_STATUS.Ok) throw new Error(outside.status);
    commit(snapshotForLeaf(outside.feature,outside.vertices),1300);
    const outsideId = face(1300).shape.rings.find(r => r.kind === RING_KIND.Territory && r.id !== asRingId('A-r') && r.id !== innerId)!.id;
    addAndRemoveMidpoint(outsideId,1350);
    const delInside = deleteTerritoryRing(face(1500),innerId,verticesAt(root,y(1500)));
    if (delInside.kind !== RING_DELETE_OUTCOME.FeatureSurvives) throw new Error(delInside.kind);
    commit(snapshotForLeaf(delInside.feature,[]),1500);
    const delHole = deleteHoleRing(face(1600),holeId,verticesAt(root,y(1600)));
    if (delHole.kind !== RING_DELETE_OUTCOME.FeatureSurvives) throw new Error(delHole.kind);
    commit(snapshotForLeaf(delHole.feature,[]),1600);
    const delOutside = deleteTerritoryRing(face(1700),outsideId,verticesAt(root,y(1700)));
    if (delOutside.kind !== RING_DELETE_OUTCOME.FeatureSurvives) throw new Error(delOutside.kind);
    commit(snapshotForLeaf(delOutside.feature,[]),1700);
    expect([0,1000,1200,1300,1500,1600,1700].map(year => face(year).shape.rings.length)).toEqual([1,2,3,4,3,2,1]);
    expect(history.undoStack).toHaveLength(10);
  });
});

describe('動かしてから同年の吸着を行った角の古い年での分割', () => {
  it('新しい片が後の吸着に付いて行き、隣の角と番号を共有する', () => {
    let root = add(add(empty(), 'A', [[0,0],[10,0],[10,10],[0,10]]),
      'B', [[-5,15],[-9,15],[-8,20]]);
    root = applyEditProposal(root, createEditProposal(f('A'), y(2000), {
      feature: featureByIdAt(root,y(2000),f('A'))!,
      vertices: [createVertex(v('A3m'),{lon:-1,lat:11})],
      movedVertexRenames: new Map([[v('A3'),v('A3m')]]),
    }), cal);
    const snap = binding(root).startProcess(snapProposal(root,'A',2000,'A3m','B0'));
    if (snap.status !== PROCESS_STATUS.Committed) throw new Error(snap.status);
    root = snap.state;
    const feature = featureByIdAt(root,y(1000),f('A')) as LeafFeature;
    const store = verticesAt(root,y(1000));
    const cut = executeSplit(feature,store,createOpenKnifeLine([createCoordinate(-1,7),createCoordinate(11,7)]));
    if (cut === undefined) throw new Error('分けられない');
    const proposal = assembleSplitProposal({
      target: feature, store: store.byId, result: cut,
      choice: createInheritanceChoiceAt(largestPieceIndex(cut,createGeoParams(40075,0))),
      nonInherited: { attributes: createBasicAttributes('片',1000,9999), color },
      ids: freshIdPorts(),
      reusable: createVertexReuseCheck(root.histories,y(1000),cal,root.snapMarks),
    });
    const newPiece = proposal.newFeature.id;
    const edit = toEditProposal(proposal,y(1000));
    for (const mode of ['new','old']) {
      let n = 0;
      const live = createLiveKnifeBinding({getRoot:()=>root,nextVertexId:()=>v('kn-audit-'+String(++n)),nextRingId:()=>asRingId('kn-r-'+String(++n))});
      let check = live.startProcess(edit);
      const policies = new Map<string, Resolution>();
      for(let i=0;i<6 && check.status===PROCESS_STATUS.ConflictsPending;i++) {
        if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('split conflict', mode, check.conflicts.map(c=>[c.a.featureId,c.b.featureId,c.time]));
        for(const c of check.conflicts) {
          const priority = mode==='new' ? newPiece : f('A');
          expect([c.a.featureId,c.b.featureId]).toContain(priority);
          const [p,a] = c.a.featureId===priority ? [c.a,c.b] : [c.b,c.a];
          policies.set(String(c.id),{conflictId:c.id,priorityFeatureId:p.featureId,adjustFeatureId:a.featureId});
        }
        check = live.applyResolutionsFor(edit)([...policies.values()]);
      }
      if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('split final',mode,check.status,check.status===PROCESS_STATUS.Rejected ? check.detail : '');
      expect(check.status).toBe(PROCESS_STATUS.Committed);
      if (check.status !== PROCESS_STATUS.Committed) throw new Error(check.status);
      const after = featureByIdAt(check.state,y(2000),newPiece);
      if (mode === 'new') {
        expect(after).toBeDefined();
        expect(referencedVertexIds(after!)).toContain(v('B0'));
      } else {
        expect(after).toBeUndefined();
      }
      expect(checkVertexCoordinateInvariant(check.state.histories).divergences).toEqual([]);
      expect(projectsEqual(check.state,reload(check.state))).toBe(true);
    }
    const split = applySplitProposal(root,edit,cal);
    expect(referencedVertexIds(featureByIdAt(split,y(1000),newPiece)!)).toContain(v('A3'));
    expect(referencedVertexIds(featureByIdAt(split,y(2000),newPiece)!)).toContain(v('B0'));
    expect(referencedVertexIds(featureByIdAt(split,y(2000),f('B'))!)).toContain(v('B0'));
    expect(checkVertexCoordinateInvariant(split.histories).divergences).toEqual([]);
    expect(projectsEqual(split,reload(split))).toBe(true);
  });
});
