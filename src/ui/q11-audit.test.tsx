import { describe, expect, it } from 'vitest';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { changeStart } from '../domain/anchor-series';
import { editFeatureInterval } from '../domain/affiliation/interval-edit';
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
import { intersection, difference, isOk, multiPolygonFromRing, QUANTIZE_SCALE } from '../domain/geometry/index';
import { detectTerminalOverlaps } from '../domain/spatial/index';
import { subtractAcrossSeam } from '../domain/promotion/subtract-across-seam';
import { createCoordinate } from '../domain/coordinate';
import { createShape, createTerritoryRing, withRingVertexIds, RING_KIND } from '../domain/ring';
import { createVertex } from '../domain/vertex';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createHistory, execute, undo, redo, createStateSwapCommand, defineCommandKind, createCommandResult, type Command } from '../domain/command/index';
import { createIdGeneratorState } from '../domain/id-generator';
import { checkVertexCoordinateInvariant } from '../domain/vertex-coordinate-invariant';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { serialize, manifestToProject, projectsEqual, parseManifest, PARSE_OUTCOME, checkConsistency } from '../domain/persistence/index';
import { type DomainRoot } from './consistency-context';
import { createLiveShapeEditBinding, createVertexDeleteBinding, createLiveKnifeBinding } from './consistency-binding';
import { featureByIdAt, verticesAt } from './live-lookup';
import { createLiveExistenceResolver } from './live-existence';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { buildChangeStartIntent } from './property/index';
import { buildUnsharePlan, runUnshare } from './live-unshare';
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
    existenceForDomain: (domain) => createLiveExistenceResolver(() => domain),
  });
  return store;
}
function reload(root: DomainRoot) {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('parse refused: ' + parsed.outcome);
  return manifestToProject(parsed.manifest);
}

describe('B463〜B465の原因と対照', () => {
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
      const published: string[][] = [];
      const unlisten=store.subscribe(state => {
        if(state.domain === undone.history.state) published.push([...state.selection.vertexIds]);
      });
      store.getState().applyUndoRedoResult(undone.history.state, undone.result, registry.preferenceForNextUndo(history));
      unlisten();
      // 吸着元は旧番号へ、吸着先の隣の面は同じ番号のまま。店の購読も途中の別番号を見ない。
      const expected=[v(owner === 'A' ? 'A1' : 'B0')];
      expect([...store.getState().selection.vertexIds]).toEqual(expected);
      expect(published.length).toBeGreaterThan(0);
      expect(published.every(ids=>JSON.stringify(ids)===JSON.stringify(expected))).toBe(true);
      expect(referencedVertexIds(featureByIdAt(undone.history.state, y(1000), f(owner))!))
        .toContain(v(owner === 'A' ? 'A1' : 'B0'));
    }
  });

  it('B464: 同じ先への複数の付け替えは持ち主の引用だけで一意に戻す', () => {
    const before = add(add(add(empty(), 'A', [[0, 0], [4, 0], [0, 4]]),
      'B', [[6, 0], [10, 0], [10, 4]]), 'C', [[12, 0], [14, 0], [14, 4]]);
    // 複数の元を持つ結果を組み立て、履歴・ストアの境界を通す。
    const afterA = applyEditProposal(before, snapProposal(before,'A',1000,'A1','B0'),cal);
    const after = applyEditProposal(afterA, snapProposal(afterA,'C',1000,'C0','B0'),cal);
    const command = createStateSwapCommand(defineCommandKind('audit-many-to-one'), 'test',
      before, after, createCommandResult({survived:[f('A'),f('B'),f('C')]}));
    const registry = createRedoPreferenceRegistry<DomainRoot>();
    registry.remember(command, { vertexRenames: new Map([[v('A1'),v('B0')],[v('C0'),v('B0')]]) });
    const history = execute(createHistory(before), command).history;
    const step = undo(history);
    for (const [owner, wanted] of [['A','A1'],['B','B0'],['C','C0']]) {
      const store = storeAt(after,1000);
      store.getState().replaceVertexSelection(f(owner!),[v('B0')]);
      expect([...store.getState().selection.vertexIds]).toEqual([v('B0')]);
      store.getState().applyUndoRedoResult(step.history.state,step.result,registry.preferenceForNextUndo(history));
      expect([...store.getState().selection.vertexIds]).toEqual([v(wanted!)]);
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
    const result = runUnshare(intent, {
      getRoot: () => after, getTime: () => y(1000), getIdState: createIdGeneratorState,
      now: () => 123, getReservedVertexIds: () => new Set<string>(),
      applyProposal: (state, proposal) => applyEditProposal(state, proposal, cal),
      recordCommit: (command) => { after = execute(createHistory(after), command).history.state; },
    });
    expect(result).not.toBeNull();
    expect(after.snapMarks ?? []).toEqual(root.snapMarks ?? []);
    if (process.env.DOT_Q11_DIAGNOSTICS === '1') console.log('B465 marks', after.snapMarks);
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
    expect(projectsEqual(after, reload(after))).toBe(true);
    for (const [from, to, id] of [[500, 1500, v('A1')], [1500, 500, newId]] as const) {
      const store = storeAt(reload(after), from);
      store.getState().replaceVertexSelection(f('A'), [id]);
      expect([...store.getState().selection.vertexIds]).toEqual([id]);
      store.getState().setCurrentTime(y(to), TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([from === 500 ? newId : v('A1')]);
      // 対照: 隣の面の変わらない番号は同じ年替えで選択が残る。
      store.getState().setCurrentTime(y(from), TIME_CHANGE_SOURCE.Slider);
      store.getState().replaceVertexSelection(f('B'), [v('A1')]);
      store.getState().setCurrentTime(y(to), TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    }
  });

  it('B465: 共有解除で作った錨の開始年を動かした後も選択の対応を持ち主に限る', () => {
    const base=add(add(empty(),'A',[[0,0],[4,0],[0,4]]),
      'B',[[4,0],[8,0],[8,4]],['A1','B1','B2']);
    let root=base;
    const result=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
      getRoot:()=>root,getTime:()=>y(1000),getIdState:createIdGeneratorState,
      now:()=>1000,getReservedVertexIds:()=>collectRawIds(root),
      applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
      recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
    });
    expect(result).not.toBeNull();
    const mark=root.selectionRenames![0]!;
    const anchor=root.histories.find(h=>h.featureId===f('A'))!.series.entries.find(e=>e.start.year===1000)!.anchor.id;
    const changed=editFeatureInterval(root.histories,f('A'),
      series=>changeStart(series,anchor,y(1200),cal),cal);
    if(!changed.ok)throw new Error(JSON.stringify(changed.reason));
    root={...root,histories:changed.histories};
    expect(referencedVertexIds(featureByIdAt(root,y(1100),f('A'))!)).toContain(v('A1'));
    expect(referencedVertexIds(featureByIdAt(root,y(1300),f('A'))!)).toContain(mark.to);
    for(const [owner,later] of [['A',mark.to],['B',v('A1')]] as const){
      const store=storeAt(root,1100);
      store.getState().replaceVertexSelection(f(owner),[v('A1')]);
      store.getState().setCurrentTime(y(1300),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([later]);
      store.getState().setCurrentTime(y(1100),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    }
  });

  it('B464: 元の持ち主に複数の番号があれば別の角を決め打ちしない', () => {
    const before = add(empty(), 'A', [[0,0],[4,0],[4,4],[0,4]]);
    const old = featureByIdAt(before,y(1000),f('A')) as LeafFeature;
    const after = applyEditProposal(before,createEditProposal(f('A'),y(1000),{
      feature:withLeafShape(old,createShape([withRingVertexIds(old.shape.rings[0]!,[v('A0'),v('new'),v('A3')])])),
      vertices:[createVertex(v('new'),{lon:4,lat:2})],
    }),cal);
    const command = createStateSwapCommand(defineCommandKind('audit-ambiguous'), 'test', before,after,
      createCommandResult({survived:[f('A')],created:[v('new')]}));
    const history = execute(createHistory(before),command).history;
    for (const originals of [['A1','A2'],['A2','A1'],['none','unknown']]) {
      const registry = createRedoPreferenceRegistry<DomainRoot>();
      registry.remember(command,{vertexRenames:new Map(originals.map(id=>[v(id),v('new')]))});
      const store = storeAt(after,1000);
      store.getState().replaceVertexSelection(f('A'),[v('new'),v('A0')]);
      const step = undo(history);
      store.getState().applyUndoRedoResult(step.history.state,step.result,registry.preferenceForNextUndo(history));
      expect([...store.getState().selection.vertexIds]).toEqual([v('A0')]);
    }
  });

  it('B465: 同じ元番号を別々に共有解除しても、所有者・年・保存後を混同しない', () => {
    const base = add(add(add(empty(),'A',[[0,0],[4,0],[0,4]]),
      'B',[[4,0],[8,0],[8,4]],['A1','B1','B2']),
      'C',[[4,0],[6,-4],[2,-4]],['A1','C1','C2']);
    let root = base;
    const commands: Command<DomainRoot>[] = [];
    for (const [owner,year] of [['A',1000],['B',2000]] as const) {
      const res = runUnshare({ownerFeatureId:f(owner),vertexIds:new Set([v('A1')])},{
        getRoot:()=>root,getTime:()=>y(year),getIdState:createIdGeneratorState,
        now:()=>year,getReservedVertexIds:()=>collectRawIds(root),
        applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
        recordCommit:(command)=>{commands.push(command);root=execute(createHistory(root),command).history.state;},
      });
      expect(res).not.toBeNull();
    }
    const marks=root.selectionRenames!;
    expect(marks.map(m=>m.ownerFeatureId)).toEqual([f('A'),f('B')]);
    expect(root.snapMarks ?? []).toEqual(base.snapMarks ?? []);
    const restored=reload(root);
    expect(restored.selectionRenames).toEqual(marks);
    expect(checkVertexCoordinateInvariant(restored.histories).divergences).toEqual([]);
    for (const [owner,newId,start] of [['A',marks[0]!.to,1000],['B',marks[1]!.to,2000],['C',v('A1'),9999]] as const) {
      const store=storeAt(restored,500);
      store.getState().replaceVertexSelection(f(owner),[v('A1')]);
      for (const year of [1500,2500,1500,500,2500,500]) {
        store.getState().setCurrentTime(y(year),TIME_CHANGE_SOURCE.Slider);
        expect([...store.getState().selection.vertexIds]).toEqual([year>=start?newId:v('A1')]);
      }
    }
    expect(projectsEqual(restored,{...restored,selectionRenames:[]})).toBe(false);
    expect(projectsEqual(undo(execute(createHistory(base),commands[0]!).history).history.state,base)).toBe(true);
    expect(collectRawIds({...restored,histories:[]})).toEqual(new Set(['A','B','A1',marks[0]!.to,marks[1]!.to]));
  });

  it('B465: 共有解除の年にその角を動かしても隣の面へ吸着し直さない', () => {
    const base=add(add(empty(),'A',[[0,0],[4,0],[0,4]]),
      'B',[[4,0],[8,0],[8,4]],['A1','B1','B2']);
    let root=base;
    const result=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
      getRoot:()=>root,getTime:()=>y(1000),getIdState:createIdGeneratorState,
      now:()=>1000,getReservedVertexIds:()=>collectRawIds(root),
      applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
      recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
    });
    expect(result).not.toBeNull();
    const detached=root.selectionRenames![0]!.to;
    const old=featureByIdAt(root,y(1000),f('A'))!;
    root=applyEditProposal(root,createEditProposal(f('A'),y(1000),{
      feature:old,vertices:[createVertex(v('moved-detached'),{lon:3,lat:0})],
      movedVertexRenames:new Map([[detached,v('moved-detached')]]),
    }),cal);
    expect(verticesAt(root,y(1500)).byId.get(v('A1'))?.coordinate).toEqual({lon:4,lat:0});
    expect(referencedVertexIds(featureByIdAt(root,y(1500),f('B'))!)).toContain(v('A1'));
    const restored=reload(root);
    for (const [owner,later] of [['A','moved-detached'],['B','A1']] as const) {
      const store=storeAt(restored,500);
      store.getState().replaceVertexSelection(f(owner),[v('A1')]);
      store.getState().setCurrentTime(y(1500),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([v(later)]);
      store.getState().setCurrentTime(y(500),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    }
  });

  it('Q17: 後年の吸着が先に記録された角を、その前の年で共有解除しても選択を追う', () => {
    const base = add(add(add(empty(), 'A', [[0,0],[4,0],[0,4]]),
      'B', [[4,0],[8,0],[8,4]], ['A1','B1','B2']),
      'C', [[3,-3],[5,-3],[4,-1]]);
    const joined = binding(base).startProcess(snapProposal(base,'A',2500,'A1','C2'));
    if (joined.status !== PROCESS_STATUS.Committed) throw new Error(joined.status);
    let root = joined.state;
    const result = runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
      getRoot:()=>root,getTime:()=>y(2000),getIdState:createIdGeneratorState,
      now:()=>2000,getReservedVertexIds:()=>collectRawIds(root),
      applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
      recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
    });
    if (result === null) throw new Error('unshare refused');
    root = reload(root);
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(referencedVertexIds(featureByIdAt(root,y(2700),f('A'))!)).toContain(v('C2'));
    if (process.env.DOT_Q17_DIAGNOSTICS === '1') {
      const read = createLiveExistenceResolver(()=>root);
      console.log(JSON.stringify({selection:root.selectionRenames,snap:root.snapMarks,
        years:[1000,2000,2500,2700].map(year=>[year,referencedVertexIds(featureByIdAt(root,y(year),f('A'))!)]),
        route:read.ownerCornerForTimeMove?.(f('A'),v('A1'),y(1000),y(2700))}));
    }
    const store = storeAt(root,1000);
    store.getState().replaceVertexSelection(f('A'),[v('A1')]);
    store.getState().setCurrentTime(y(2700),TIME_CHANGE_SOURCE.Slider);
    expect([...store.getState().selection.vertexIds]).toEqual([v('C2')]);
    store.getState().setCurrentTime(y(1000),TIME_CHANGE_SOURCE.Slider);
    expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
  });

  it('Q17: 後年の吸着先を消して別角が同年にその番号へ吸着したら、古い角の選択は外す', () => {
    const base = add(add(add(empty(), 'A', [[0,0],[4,0],[4,4],[0,4]]),
      'B', [[4,0],[8,0],[8,4]], ['A1','B1','B2']),
      'C', [[3,-3],[5,-3],[4,-1]]);
    const joined = binding(base).startProcess(snapProposal(base,'A',2500,'A1','C2'));
    if (joined.status !== PROCESS_STATUS.Committed) throw new Error(joined.status);
    let root=joined.state;
    const unshared=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
      getRoot:()=>root,getTime:()=>y(2000),getIdState:createIdGeneratorState,
      now:()=>2000,getReservedVertexIds:()=>collectRawIds(root),
      applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
      recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
    });
    if(unshared===null)throw new Error('unshare refused');
    const plan=buildVertexDeletePlan({getRoot:()=>root,getTime:()=>y(2500)},
      {ownerFeatureId:f('A'),vertexIds:new Set([v('C2')])});
    if(plan?.kind!=='survive')throw new Error(plan?.kind??'no plan');
    const deleted=createVertexDeleteBinding({getRoot:()=>root}).startProcess(createEditProposal(f('A'),y(2500),plan.snapshot));
    if(deleted.status!==PROCESS_STATUS.Committed)throw new Error(deleted.status);
    root=deleted.state;
    const snapped=binding(root).startProcess(snapProposal(root,'A',2500,'A2','C2'));
    if(snapped.status!==PROCESS_STATUS.Committed)throw new Error(snapped.status);
    root=reload(snapped.state);
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(referencedVertexIds(featureByIdAt(root,y(2700),f('A'))!)).toEqual(['A0','C2','A3']);
    for(const [from,to,old,next] of [
      [1000,2700,'A1',[]],[1000,2700,'A2',['C2']],[2700,1000,'C2',['A2']],
    ] as const){
      const store=storeAt(root,from);
      store.getState().replaceVertexSelection(f('A'),[v(old)]);
      store.getState().setCurrentTime(y(to),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual(next);
    }
  });

  it.each([[1000,0],[2000,0],[1000,1200],[1000,800]] as const)('Q17: 同じ所有者の別の角が共有元番号を再び引いたときの選択（%i年・開始移動先%i年）', (snapYear,shiftTo) => {
    const base = add(add(empty(), 'A', [[0,0],[4,0],[4,4],[0,4]]),
      'B', [[4,0],[8,-4],[8,0]], ['A1','B1','B2']);
    expect(checkConsistency(base,cal).ok).toBe(true);
    let root=base;
    const outcome=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
      getRoot:()=>root,getTime:()=>y(1000),getIdState:createIdGeneratorState,
      now:()=>1000,getReservedVertexIds:()=>collectRawIds(root),
      applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
      recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
    });
    if(outcome===null)throw new Error('unshare refused');
    const detached=root.selectionRenames![0]!.to;
    const moved=v('q17-moved');
    const first= binding(root).startProcess(createEditProposal(f('A'),y(1000),{
      feature:featureByIdAt(root,y(1000),f('A'))!,
      vertices:[createVertex(moved,{lon:2,lat:1})],
      movedVertexRenames:new Map([[detached,moved]]),
    }));
    if(first.status!==PROCESS_STATUS.Committed)throw new Error('move '+JSON.stringify(first));
    root=first.state;
    const second=binding(root).startProcess(snapProposal(root,'A',snapYear,'A2','A1'));
    if(second.status!==PROCESS_STATUS.Committed)throw new Error('snap '+JSON.stringify(second));
    root=reload(second.state);
    if(shiftTo!==0){
      const anchor=root.histories.find(h=>h.featureId===f('A'))!.series.entries.find(e=>e.start.year===1000)!.anchor.id;
      const changed=createLiveIntervalBinding({getRoot:()=>root}).start(buildChangeStartIntent(f('A'),anchor,y(shiftTo)));
      if(!changed.ok)throw new Error(JSON.stringify(changed.reason));
      if(changed.result.status!==PROCESS_STATUS.Committed)throw new Error(changed.result.status);
      root=reload(changed.result.state);
    }
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(checkVertexCoordinateInvariant(root.histories).divergences).toEqual([]);
    expect(referencedVertexIds(featureByIdAt(root,y(500),f('A'))!)).toEqual(['A0','A1','A2','A3']);
    expect(referencedVertexIds(featureByIdAt(root,y(2500),f('A'))!)).toEqual(['A0','q17-moved','A1','A3']);
    for(const [owner,from,to,old,next] of [
      ['A',500,2500,'A1',moved],['A',2500,500,moved,'A1'],
      ['A',500,2500,'A2','A1'],['A',2500,500,'A1','A2'],
      ['A',500,2500,'A0','A0'],['A',2500,500,'A3','A3'],
      ['B',500,2500,'A1','A1'],['B',2500,500,'A1','A1'],
    ] as const){
      const store=storeAt(root,from);
      store.getState().replaceVertexSelection(f(owner),[v(old)]);
      store.getState().setCurrentTime(y(to),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds],`${owner} ${from}→${to} ${old}`).toEqual([v(next)]);
    }
    if(shiftTo!==0){
      const store=storeAt(root,shiftTo-100);
      store.getState().replaceVertexSelection(f('A'),[v('A1')]);
      store.getState().setCurrentTime(y(shiftTo+100),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([moved]);
      store.getState().setCurrentTime(y(shiftTo-100),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    }
    const multi=storeAt(root,500);
    multi.getState().replaceVertexSelection(f('A'),[v('A1'),v('A2')]);
    multi.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.Slider);
    expect([...multi.getState().selection.vertexIds]).toEqual([moved,v('A1')]);
    multi.getState().setCurrentTime(y(500),TIME_CHANGE_SOURCE.Slider);
    expect([...multi.getState().selection.vertexIds]).toEqual([v('A1'),v('A2')]);
  });

  it('Q17: 同じ角を共有解除、再吸着、再解除しても各年の角だけに戻る', () => {
    const base=add(add(empty(),'A',[[0,0],[4,0],[0,4]]),
      'B',[[4,0],[8,-4],[8,0]],['A1','B1','B2']);
    let history=createHistory(base);
    let root=base;
    const read=createLiveExistenceResolver(()=>root);
    const commit=(command:Command<DomainRoot>)=>{
      history=execute(history,command).history;
      root=history.state;
    };
    const unshare=(year:number)=>{
      const result=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
        getRoot:()=>root,getTime:()=>y(year),getIdState:createIdGeneratorState,
        now:()=>year,getReservedVertexIds:()=>collectRawIds(root),
        applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
        recordCommit:commit,
      });
      if(result===null)throw new Error('unshare refused');
      return root.selectionRenames!.at(-1)!.to;
    };
    const move=(from:ReturnType<typeof v>,name:string,year:number,lon:number)=>{
      const to=v(name);
      const result=binding(root).startProcess(createEditProposal(f('A'),y(year),{
        feature:featureByIdAt(root,y(year),f('A'))!,
        vertices:[createVertex(to,{lon,lat:0})],movedVertexRenames:new Map([[from,to]]),
      }));
      if(result.status!==PROCESS_STATUS.Committed)throw new Error(result.status);
      commit(result.command);
      return to;
    };
    const first=move(unshare(1000),'q17-first',1100,3);
    const joined=binding(root).startProcess(snapProposal(root,'A',1500,first,'A1'));
    if(joined.status!==PROCESS_STATUS.Committed)throw new Error(joined.status);
    commit(joined.command);
    const second=move(unshare(1700),'q17-second',1750,2.5);
    const final=root;
    const restored=reload(root);
    expect(checkConsistency(restored,cal).ok).toBe(true);
    const periods=[[500,v('A1')],[1200,first],[1600,v('A1')],[1800,second]] as const;
    for(const [from,id] of periods)for(const [to,next] of periods){
      const store=storeAt(restored,from);
      store.getState().replaceVertexSelection(f('A'),[id]);
      store.getState().setCurrentTime(y(to),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds],`${from}→${to}`).toEqual([next]);
    }
    expect(read.ownerCornerForTimeMove?.(f('A'),v('A1'),y(500),y(1800))).toBe(second);
    while(history.undoStack.length>0)history=undo(history).history;
    root=history.state;
    expect(projectsEqual(root,base)).toBe(true);
    expect(read.ownerCornerForTimeMove?.(f('A'),v('A1'),y(500),y(1800))).toBeUndefined();
    while(history.redoStack.length>0)history=redo(history).history;
    root=history.state;
    expect(projectsEqual(root,final)).toBe(true);
    expect(read.ownerCornerForTimeMove?.(f('A'),v('A1'),y(500),y(1800))).toBe(second);
  });

  it.each([[1000,1000],[1500,1500],[1500,1700]] as const)('Q17: 共有解除した角を削除して別の角が元番号を引いたら、前の角は選び直さない (%i/%i)', (deleteYear,snapYear) => {
    let root = add(add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]),
      'B',[[4,0],[8,-4],[8,0]],['A1','B1','B2']);
    const result=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
      getRoot:()=>root,getTime:()=>y(1000),getIdState:createIdGeneratorState,
      now:()=>1000,getReservedVertexIds:()=>collectRawIds(root),
      applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
      recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
    });
    if(result===null)throw new Error('unshare refused');
    const detached=root.selectionRenames![0]!.to;
    const plan=buildVertexDeletePlan({getRoot:()=>root,getTime:()=>y(deleteYear)},
      {ownerFeatureId:f('A'),vertexIds:new Set([detached])});
    if(plan?.kind!=='survive')throw new Error(plan?.kind??'no plan');
    const deleted=createVertexDeleteBinding({getRoot:()=>root}).startProcess(createEditProposal(f('A'),y(deleteYear),plan.snapshot));
    if(deleted.status!==PROCESS_STATUS.Committed)throw new Error(deleted.status);
    root=deleted.state;
    const snapped=binding(root).startProcess(snapProposal(root,'A',snapYear,'A2','A1'));
    if(snapped.status!==PROCESS_STATUS.Committed)throw new Error(snapped.status);
    root=reload(snapped.state);
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(referencedVertexIds(featureByIdAt(root,y(2000),f('A'))!)).toEqual(['A0','A1','A3']);
    for(const [owner,from,to,old,next] of [
      ['A',500,2000,'A1',[]],['A',500,2000,'A2',['A1']],['A',2000,500,'A1',['A2']],
      ['B',500,2000,'A1',['A1']],
    ] as const){
      const store=storeAt(root,from);
      store.getState().replaceVertexSelection(f(owner),[v(old)]);
      store.getState().setCurrentTime(y(to),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds],`${owner} ${from}→${to} ${old}`).toEqual(next);
    }
    if (deleteYear > 1000) {
      const store=storeAt(root,1200);
      store.getState().replaceVertexSelection(f('A'),[detached]);
      store.getState().setCurrentTime(y(2000),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([]);
      store.getState().replaceVertexSelection(f('A'),[v('A1')]);
      store.getState().setCurrentTime(y(1200),TIME_CHANGE_SOURCE.Slider);
      expect([...store.getState().selection.vertexIds]).toEqual([v('A2')]);
    }
  });

  it('Q17: 前の錨を後ろへ移して消した角が復活しても、別の角の元番号を奪わない', () => {
    let root=add(add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]),
      'B',[[4,0],[8,-4],[8,0]],['A1','B1','B2']);
    const unshared=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
      getRoot:()=>root,getTime:()=>y(1000),getIdState:createIdGeneratorState,
      now:()=>1000,getReservedVertexIds:()=>collectRawIds(root),
      applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
      recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
    });
    if(unshared===null)throw new Error('unshare refused');
    const detached=root.selectionRenames![0]!.to;
    const moved=v('q17-revived');
    const move=binding(root).startProcess(createEditProposal(f('A'),y(1000),{
      feature:featureByIdAt(root,y(1000),f('A'))!,
      vertices:[createVertex(moved,{lon:2,lat:1})],
      movedVertexRenames:new Map([[detached,moved]]),
    }));
    if(move.status!==PROCESS_STATUS.Committed)throw new Error(move.status);
    root=move.state;
    const snap=binding(root).startProcess(snapProposal(root,'A',1000,'A2','A1'));
    if(snap.status!==PROCESS_STATUS.Committed)throw new Error(snap.status);
    root=snap.state;
    const plan=buildVertexDeletePlan({getRoot:()=>root,getTime:()=>y(2000)},
      {ownerFeatureId:f('A'),vertexIds:new Set([moved])});
    if(plan?.kind!=='survive')throw new Error(plan?.kind??'no plan');
    const deleted=createVertexDeleteBinding({getRoot:()=>root}).startProcess(createEditProposal(f('A'),y(2000),plan.snapshot));
    if(deleted.status!==PROCESS_STATUS.Committed)throw new Error(deleted.status);
    root=deleted.state;
    const anchor=root.histories.find(h=>h.featureId===f('A'))!.series.entries.find(e=>e.start.year===1000)!.anchor.id;
    const shifted=createLiveIntervalBinding({getRoot:()=>root}).start(buildChangeStartIntent(f('A'),anchor,y(3000)));
    if(!shifted.ok)throw new Error(JSON.stringify(shifted.reason));
    if(shifted.result.status!==PROCESS_STATUS.Committed)throw new Error(shifted.result.status);
    root=reload(shifted.result.state);
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(referencedVertexIds(featureByIdAt(root,y(2500),f('A'))!)).toEqual(['A0','A1','A3']);
    expect(referencedVertexIds(featureByIdAt(root,y(3500),f('A'))!)).toEqual(['A0',moved,'A1','A3']);
    const store=storeAt(root,2500);
    store.getState().replaceVertexSelection(f('A'),[v('A1')]);
    store.getState().setCurrentTime(y(3500),TIME_CHANGE_SOURCE.Slider);
    expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    store.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.Slider);
    expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    store.getState().setCurrentTime(y(3500),TIME_CHANGE_SOURCE.Slider);
    store.getState().replaceVertexSelection(f('A'),[moved]);
    store.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.Slider);
    expect([...store.getState().selection.vertexIds]).toEqual([]);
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
    // 格子の整数で倍面積を測る。幅が1目盛り未満でも面積は正である。
    const ring = triangle[0]![0]!;
    const area2 = ring.reduce((sum,p,i) => {
      const q = ring[(i+1)%ring.length]!;
      return sum + BigInt(Math.round(p.lon*QUANTIZE_SCALE))*BigInt(Math.round(q.lat*QUANTIZE_SCALE))
        - BigInt(Math.round(p.lat*QUANTIZE_SCALE))*BigInt(Math.round(q.lon*QUANTIZE_SCALE));
    },0n);
    expect(area2 < 0n ? -area2 : area2).toBe(2255639n);
    expect(detectTerminalOverlaps([{id:f('tiny-a'),shape:triangle},{id:f('tiny-b'),shape:triangle}])).toHaveLength(1);
    expect(subtractAcrossSeam(triangle,triangle,[]).kind).toBe('empty');
    // 同じ狭い面が引く側から離れていれば、差分で丸ごと失ってはならない。
    const distant=multiPolygonFromRing([createCoordinate(10,10),createCoordinate(11,10),createCoordinate(10,11)]);
    for (const allowCollapsedTrimTriangle of [false,true]) {
      const options = { allowCollapsedTrimTriangle };
      expect(subtractAcrossSeam(triangle,triangle,[],undefined,options).kind).toBe('empty');
      const retains = subtractAcrossSeam(triangle,distant,[],undefined,options);
      expect(retains.kind).toBe('ok');
      if(retains.kind==='ok') expect(retains.shape).toHaveLength(1);
    }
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
      if (mask === 2 || mask === 3 || mask === 7) {
        expect(trace).toEqual(['committed', 'committed', 'committed']);
        expect(checkVertexCoordinateInvariant(current.histories).divergences).toEqual([]);
        expect(checkConsistency(current,cal).ok).toBe(true);
        expect(projectsEqual(current,reload(current))).toBe(true);
      }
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
