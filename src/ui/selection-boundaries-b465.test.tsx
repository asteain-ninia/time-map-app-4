import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { SnapMark } from '../domain/snap-mark';
import { compare as compareTime } from '../domain/time/normalized';
import * as liveLookup from './live-lookup';
import * as boundaryTable from './selection-boundary-table';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createLeafFeature, referencedVertexIds, withLeafShape, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createShape, createTerritoryRing, withRingVertexIds } from '../domain/ring';
import { createVertex } from '../domain/vertex';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createHistory, execute, undo, redo, type Command } from '../domain/command/index';
import { createIdGeneratorState } from '../domain/id-generator';
import { checkVertexCoordinateInvariant } from '../domain/vertex-coordinate-invariant';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { serialize, manifestToProject, projectsEqual, parseManifest, PARSE_OUTCOME, checkConsistency } from '../domain/persistence/index';
import type { DomainRoot } from './consistency-context';
import { createLiveShapeEditBinding, createLiveMergeBinding, createVertexDeleteBinding } from './consistency-binding';
import { parentNone } from '../domain/affiliation/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../domain/merge/index';
import { PROPERTY_DECISION } from '../domain/merge/decision';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { createLiveExistenceResolver } from './live-existence';
import { runUnshare } from './live-unshare';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { buildDeleteAnchorIntent } from './property/index';
import { buildVertexDeletePlan } from './vertex-delete';
import { createSessionStore, TIME_CHANGE_SOURCE } from './state/store';
import { EDIT_MODE } from './state/session';
import { TOOL_ID } from './shell/tools';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { mergeOnScreen } from '../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const cal = getCalendar('gregorian');
const color = createColorInfo(true, '#101010', '#202020', '#303030');
const y = timePointYear;
const f = asFeatureId;
const v = asVertexId;
const empty = (): DomainRoot => ({
  histories: [],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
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
// 記録の境の検査専用: 形の番号だけを入れ替え、書き置きは各検査が指定する。
function syntheticNamesAt(root:DomainRoot, year:number, names:readonly string[]):DomainRoot{
  const leaf=featureByIdAt(root,y(year),f('A')) as LeafFeature;
  const bodies=verticesAt(root,y(year));
  const original=leaf.shape.rings[0]!.vertexIds;
  const vertices=names.map((id,i)=>createVertex(v(id),bodies.byId.get(original[i]!)!.coordinate));
  const feature=withLeafShape(leaf,createShape([withRingVertexIds(leaf.shape.rings[0]!,vertices.map(b=>b.id))]));
  return applyEditProposal(root,createEditProposal(f('A'),y(year),{feature,vertices}),cal);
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

function sharedSquares(): DomainRoot {
  return add(add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]),
    'B',[[4,0],[8,0],[8,4],[4,4]],['A1','B1','B2','A2']);
}
function editCorner(root:DomainRoot,owner:string,year:number,id:ReturnType<typeof v>,at:Point,newId:ReturnType<typeof v>):DomainRoot {
  const result=binding(root).startProcess(createEditProposal(f(owner),y(year),{
    feature:featureByIdAt(root,y(year),f(owner))!,vertices:[createVertex(newId,{lon:at[0],lat:at[1]})],
    movedVertexRenames:new Map([[id,newId]]),
  }));
  if(result.status!==PROCESS_STATUS.Committed)throw new Error('move '+JSON.stringify(result));
  return result.state;
}
function detachCorners(root:DomainRoot,year:number,ids:readonly string[]):DomainRoot{
  let after=root;
  const outcome=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set(ids.map(v))},{
    getRoot:()=>after,getTime:()=>y(year),getIdState:createIdGeneratorState,
    now:()=>year,getReservedVertexIds:()=>collectRawIds(after),
    applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
    recordCommit:(command)=>{after=execute(createHistory(after),command).history.state;},
  });
  if(outcome===null)throw new Error('unshare refused');
  return after;
}
function q27DeleteSelected(root:DomainRoot,year:number,selected:readonly ReturnType<typeof v>[]):DomainRoot{
  const plan=buildVertexDeletePlan({getRoot:()=>root,getTime:()=>y(year)},
    {ownerFeatureId:f('A'),vertexIds:new Set(selected)});
  if(plan?.kind!=='survive')throw new Error(plan?.kind??'no plan');
  const deleted=createVertexDeleteBinding({getRoot:()=>root}).startProcess(createEditProposal(f('A'),y(year),plan.snapshot));
  if(deleted.status!==PROCESS_STATUS.Committed)throw new Error(JSON.stringify(deleted));
  return deleted.state;
}
function q27Selected(root:DomainRoot,from:number,to:number,id:ReturnType<typeof v>){
  const store=storeAt(root,from);
  store.getState().replaceVertexSelection(f('A'),[id]);
  expect([...store.getState().selection.vertexIds]).toEqual([id]);
  store.getState().setCurrentTime(y(to),TIME_CHANGE_SOURCE.NumericJump);
  return [...store.getState().selection.vertexIds];
}

describe('B465: 共有解除・吸着と年の境の対応', () => {
  it('B465-Q27 形1: 後の年の錨で元番号へ戻っても、別の角を選ばない',()=>{
    let root=editCorner(sharedSquares(),'A',3000,v('A0'),[-1,0],v('q27-moved-a0'));
    root=detachCorners(root,1000,['A1','A2']);
    const detached1=root.selectionRenames!.find(m=>m.from===v('A1'))!.to;
    const detached2=root.selectionRenames!.find(m=>m.from===v('A2'))!.to;
    root=editCorner(root,'A',2000,detached2,[2,5],v('q27-moved-a2'));
    const snapped=binding(root).startProcess(snapProposal(root,'A',2500,detached1,'A2'));
    if(snapped.status!==PROCESS_STATUS.Committed)throw new Error('snap '+JSON.stringify(snapped));
    root=reload(snapped.state);
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(checkVertexCoordinateInvariant(root.histories).divergences).toEqual([]);
    expect(referencedVertexIds(featureByIdAt(root,y(3000),f('A'))!)).toContain(v('A2'));
    if(process.env.DOT_Q11_DIAGNOSTICS==='1')console.log('Q27 shape1',root.selectionRenames,root.snapMarks,
      [500,1000,2000,2500,3000].map(year=>[year,referencedVertexIds(featureByIdAt(root,y(year),f('A'))!)]));
    const selected=q27Selected(root,3000,500,v('A2'));
    expect.soft(selected).toEqual([v('A2')]);
    expect(q27Selected(root,500,3000,v('A1'))).toEqual([v('A1')]);
    const afterDelete=q27DeleteSelected(root,500,selected);
    const remaining=referencedVertexIds(featureByIdAt(afterDelete,y(500),f('A'))!);
    expect(remaining).toContain(v('A1'));
    expect(remaining).not.toContain(v('A2'));
  });
  it('B465-Q27 形2: 解除の年の錨が無くなったときは後で共有した別の角へ移さない',()=>{
    let root=detachCorners(sharedSquares(),2000,['A1']);
    const detached=root.selectionRenames!.find(m=>m.from===v('A1'))!.to;
    const moved=v('q27-moved-detached');
    root=editCorner(root,'A',3000,detached,[2,1],moved);
    const target=featureByIdAt(root,y(3000),f('A')) as LeafFeature;
    const ring=target.shape.rings[0]!;
    const added=createVertex(v('q27-edge'),verticesAt(root,y(3000)).byId.get(v('A1'))!.coordinate);
    const inserted=binding(root).startProcess(createEditProposal(f('A'),y(3000),{
      feature:withLeafShape(target,createShape([withRingVertexIds(ring,[v('A0'),added.id,moved,v('A2'),v('A3')])])),
      vertices:[added],edgeInsert:{startVertexId:v('A0'),endVertexId:moved,vertexId:added.id},
      sharePair:{dragged:added.id,target:v('A1')},
    }));
    if(inserted.status!==PROCESS_STATUS.Committed)throw new Error('edge '+JSON.stringify(inserted));
    const movedShared=v('q27-moved-shared');
    root=editCorner(inserted.state,'A',3000,v('A1'),[5,-1],movedShared);
    const anchor=root.histories.find(h=>h.featureId===f('A'))!.series.entries.find(e=>e.start.year===2000)!.anchor.id;
    const deleted=createLiveIntervalBinding({getRoot:()=>root}).start(buildDeleteAnchorIntent(f('A'),anchor));
    if(!deleted.ok)throw new Error(JSON.stringify(deleted.reason));
    if(deleted.result.status!==PROCESS_STATUS.Committed)throw new Error('delete '+JSON.stringify(deleted.result));
    root=reload(deleted.result.state);
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(root.histories.find(h=>h.featureId===f('A'))!.series.entries.some(e=>e.start.year===2000)).toBe(false);
    expect(root.selectionRenames).toContainEqual({ownerFeatureId:f('A'),at:y(2000),from:v('A1'),to:detached});
    expect(checkVertexCoordinateInvariant(root.histories).divergences).toEqual([]);
    expect(verticesAt(root,y(3000)).byId.get(moved)?.coordinate).toEqual({lon:2,lat:1});
    expect(verticesAt(root,y(3000)).byId.get(movedShared)?.coordinate).toEqual({lon:5,lat:-1});
    if(process.env.DOT_Q11_DIAGNOSTICS==='1')console.log('Q27 shape2',root.selectionRenames,root.snapMarks,
      [1000,2000,3000].map(year=>[year,referencedVertexIds(featureByIdAt(root,y(year),f('A'))!)]));
    const selected=q27Selected(root,1000,3000,v('A1'));
    expect(selected).toEqual([moved]);
    const afterDelete=q27DeleteSelected(root,3000,selected);
    const remaining=referencedVertexIds(featureByIdAt(afterDelete,y(3000),f('A'))!);
    expect(remaining).toContain(movedShared);
    expect(remaining).not.toContain(moved);
  });
  it.each([{owner:'A',at:1750,answer:undefined},{owner:'B',at:1750,answer:v('D')},{owner:'A',at:3500,answer:v('D')}])(
    'B465-Q27: 境に載らない解除の記録の持ち主=$owner 年=$at で区間の証明を分ける',({owner,at,answer})=>{
      let root=add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]);
      root=syntheticNamesAt(root,1500,['A0','D','A2','A3']);
      root={...root,selectionRenames:[
        {ownerFeatureId:f('A'),at:y(1500),from:v('A1'),to:v('D')},
        {ownerFeatureId:f(owner),at:y(at),from:v('A3'),to:v('missing')},
      ]};
      const resolver=createLiveExistenceResolver(()=>root);
      expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('A1'),y(1000),y(2700))).toBe(answer);
      expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('D'),y(2700),y(1000))).toBe(answer===undefined?undefined:v('A1'));
      expect(q27Selected(root,1000,2700,v('A1'))).toEqual([v('D')]);
    });
  it.each(['enter','leave'] as const)('B465-Q27: 別の角の説明できない出入り %s でも区間を証明しない',kind=>{
    let root=add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]);
    root=syntheticNamesAt(root,1500,['A0','D','A2','A3']);
    if(kind==='leave'){
      root=syntheticNamesAt(root,2000,['A0','D','A2']);
    }else{
      const target=featureByIdAt(root,y(2000),f('A')) as LeafFeature;
      const ring=target.shape.rings[0]!;
      const added=createVertex(v('q27-enter'),{lon:2,lat:4});
      const result=binding(root).startProcess(createEditProposal(f('A'),y(2000),{
        feature:withLeafShape(target,createShape([withRingVertexIds(ring,[v('A0'),v('D'),v('A2'),added.id,v('A3')])])),
        vertices:[added],edgeInsert:{startVertexId:v('A2'),endVertexId:v('A3'),vertexId:added.id},
      }));
      if(result.status!==PROCESS_STATUS.Committed)throw new Error(result.status);
      root=result.state;
    }
    root={...root,selectionRenames:[{ownerFeatureId:f('A'),at:y(1500),from:v('A1'),to:v('D')}]};
    const resolver=createLiveExistenceResolver(()=>root);
    expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('A1'),y(1000),y(2700))).toBeUndefined();
    expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('D'),y(2700),y(1000))).toBeUndefined();
    // この別の角の変化を飛び越えず、両端規則で既存の選択を保てる。
    expect(q27Selected(root,1000,2700,v('A1'))).toEqual([v('D')]);
    // その境の手前なら証明済みの解除を使える。
    expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('A1'),y(1000),y(1800))).toBe(v('D'));
  });
  it('B465-Q27 後始末: 結合で全期間から消えた持ち主の解除の記録を捨てる',()=>{
    const root=detachCorners(sharedSquares(),0,['A1']);
    expect(root.selectionRenames).toHaveLength(1);
    let n=0;
    const ids={nextFeatureId:()=>f('q27-result-'+String(++n)),nextVertexId:()=>v('q27-merge-v-'+String(++n)),nextRingId:()=>asRingId('q27-merge-r-'+String(++n))};
    const merge=mergeOnScreen(root, y(0), {features:featuresAt(root,y(0)),vertices:verticesAt(root,y(0)),targetIds:[f('A'),f('B')],
      parentDecision:parentNone,propertyDecision:{kind:PROPERTY_DECISION.New,properties:{attributes:createBasicAttributes('AB',0,9999),color}},ids});
    if(merge.status!==MERGE_STATUS.Proposal)throw new Error(JSON.stringify(merge));
    const committed=createLiveMergeBinding({getRoot:()=>root,nextVertexId:ids.nextVertexId,nextRingId:ids.nextRingId}).startProcess(toMergeEditProposal(merge.proposal,y(0)));
    if(committed.status!==PROCESS_STATUS.Committed)throw new Error(JSON.stringify(committed));
    expect(committed.state.histories.some(h=>h.featureId===f('A'))).toBe(false);
    expect(committed.state.selectionRenames??[]).toEqual([]);
    const history=execute(createHistory(root),committed.command).history;
    expect(undo(history).history.state.selectionRenames).toEqual(root.selectionRenames);
  });
  it('B465-Q27 後始末: 錨の削除で重複した解除を一つにし、境を失っても必要な列を残す',()=>{
    let root=detachCorners(sharedSquares(),2000,['A1']);
    const mark=root.selectionRenames![0]!;
    root=editCorner(root,'A',3000,mark.to,[2,1],v('q27-cleanup-moved'));
    // 重複した書き置きが残った根を、実際の錨削除の操作へ渡す。
    root={...root,selectionRenames:[mark,mark]};
    const anchor=root.histories.find(h=>h.featureId===f('A'))!.series.entries.find(e=>e.start.year===2000)!.anchor.id;
    const deleted=createLiveIntervalBinding({getRoot:()=>root}).start(buildDeleteAnchorIntent(f('A'),anchor));
    if(!deleted.ok)throw new Error(JSON.stringify(deleted.reason));
    if(deleted.result.status!==PROCESS_STATUS.Committed)throw new Error(JSON.stringify(deleted.result));
    expect(deleted.result.state.selectionRenames).toEqual([mark]);
    expect(q27Selected(deleted.result.state,1000,3000,v('A1'))).toEqual([v('q27-cleanup-moved')]);
  });
  it('B465-Q27 後始末: 共有解除は既に消えた持ち主の記録を掃除し、今回の記録を残す',()=>{
    const root={...sharedSquares(),selectionRenames:[{ownerFeatureId:f('gone'),at:y(1000),from:v('old'),to:v('gone-corner')}]};
    const after=detachCorners(root,2000,['A1']);
    expect(after.selectionRenames).toHaveLength(1);
    expect(after.selectionRenames?.[0]).toMatchObject({ownerFeatureId:f('A'),at:y(2000),from:v('A1')});
    expect(q27Selected(after,1000,3000,v('A1'))).toEqual([after.selectionRenames![0]!.to]);
  });
  it('B465-Q27: 区間の証明のための引用集合の走査は角ごとに繰り返さない',()=>{
    const n=32,points=Array.from({length:n},(_,i)=>[10*Math.cos(2*Math.PI*i/n),10*Math.sin(2*Math.PI*i/n)] as const);
    let root=add(empty(),'A',points);
    const first=points.map((_,i)=>'proof-D'+i),second=points.map((_,i)=>'proof-E'+i);
    root=syntheticNamesAt(root,1500,first);
    root=syntheticNamesAt(root,2000,second);
    root={...root,selectionRenames:points.flatMap((_,i)=>[
      {ownerFeatureId:f('A'),at:y(1500),from:v('A'+i),to:v(first[i]!)},
      {ownerFeatureId:f('A'),at:y(2000),from:v(first[i]!),to:v(second[i]!)},
    ])};
    // 証明は before/after を列挙する。step は has だけを使うので、計測時間ではなく実際の走査回数を固定する。
    let scans=0;
    const counted=(ids:ReadonlySet<ReturnType<typeof v>>)=>{
      const result=new Set(ids),iterator=result[Symbol.iterator].bind(result);
      result[Symbol.iterator]=()=>{scans++;return iterator();};
      return result;
    };
    const original=boundaryTable.buildBoundaryTable;
    const spy=vi.spyOn(boundaryTable,'buildBoundaryTable').mockImplementation((before,after,directed)=>{
      const table=original(before,after,directed);
      return {...table,before:counted(table.before),after:counted(table.after)};
    });
    try{
      const resolver=createLiveExistenceResolver(()=>root);
      for(let i=0;i<n;i++)expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('A'+i),y(1000),y(2700))).toBe(v(second[i]!));
      expect(scans).toBe(4);
      for(let i=0;i<n;i++)expect(resolver.confirmedCornerForTimeMove?.(f('A'),v(second[i]!),y(2700),y(1000))).toBe(v('A'+i));
      // 証明は向きに依らない。往復も同じ区間なので走査を繰り返さない。
      expect(scans).toBe(4);
      expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('A0'),y(1000),y(1800))).toBe(v(first[0]!));
      expect(scans).toBe(6);
    }finally{spy.mockRestore();}
  });
  it.runIf(process.env.DOT_Q24_BENCH === '1').each([1,4])('B465-Q24: 1600頂点・境%i本の全選択を保持する年移動の実測', (boundaryCount) => {
    const n=1600;
    const points=Array.from({length:n},(_,i)=>[10*Math.cos(2*Math.PI*i/n),10*Math.sin(2*Math.PI*i/n)] as const);
    let root=add(empty(),'A',points);
    const first=points.map((_,i)=>'A'+i);
    let prior=first;
    for(let j=0;j<boundaryCount;j++){
      const names=points.map((_,i)=>'detached-'+j+'-'+i);
      const year=2000+j*100;
      root=syntheticNamesAt(root,year,names);
      root={...root,selectionRenames:[...(root.selectionRenames??[]),
        ...names.map((name,i)=>({ownerFeatureId:f('A'),at:y(year),from:v(prior[i]!),to:v(name)}))]};
      prior=names;
    }
    const store=storeAt(root,1000);
    store.getState().replaceVertexSelection(f('A'),first.map(v));
    const timings=[];
    for(const year of [3000,1000,3000,1000,3000,1000]){
      const cpu=process.cpuUsage(), start=performance.now();
      store.getState().setCurrentTime(y(year),TIME_CHANGE_SOURCE.NumericJump);
      const elapsed=performance.now()-start, used=process.cpuUsage(cpu);
      timings.push({year,wall:elapsed,cpu:(used.user+used.system)/1000});
      expect(store.getState().selection.vertexIds).toEqual(new Set((year===3000?prior:first).map(v)));
    }
    console.log('Q24 1600 vertices',boundaryCount,JSON.stringify(timings));
  },120000);

  it('B465-Q24: 先に後年の吸着を行い、共有解除を古い年に挟んでも同じ角を選ぶ', () => {
    let root = add(add(add(empty(),'A',[[0,0],[4,0],[0,4]]),
      'B',[[4,0],[8,0],[8,4]],['A1','B1','B2']), 'C',[[3,-3],[5,-3],[4,-1]]);
    const snapped=binding(root).startProcess(snapProposal(root,'A',2500,'A1','C2'));
    if(snapped.status!==PROCESS_STATUS.Committed)throw new Error(snapped.status);
    root=snapped.state;
    const res=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
      getRoot:()=>root,getTime:()=>y(2000),getIdState:createIdGeneratorState,
      now:()=>2000,getReservedVertexIds:()=>collectRawIds(root),
      applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
      recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
    });
    expect(res).not.toBeNull();
    const detached=root.selectionRenames![0]!.to;
    for (const [year,wanted] of [[1000,v('A1')],[2000,detached],[2700,v('C2')]] as const)
      expect(referencedVertexIds(featureByIdAt(root,y(year),f('A'))!)).toContain(wanted);
    if(process.env.DOT_Q11_DIAGNOSTICS==='1') console.log('Q24 replay',root.snapMarks,root.selectionRenames,
      root.histories.map(h=>[h.featureId,h.series.entries.map(e=>[e.start.year,e.anchor.snapshot.features.map(f=>[f.id,referencedVertexIds(f)])])]));
    expect(checkConsistency(root,cal).ok).toBe(true);
    const store=storeAt(reload(root),1000);
    store.getState().replaceVertexSelection(f('A'),[v('A1')]);
    store.getState().setCurrentTime(y(2700),TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([v('C2')]);
    store.getState().setCurrentTime(y(1000),TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
  });

  it('B465-Q24 反証: 後年の吸着先を消して別角が同年にその番号へ吸着したら、古い角の選択は外す', () => {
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
      store.getState().setCurrentTime(y(to),TIME_CHANGE_SOURCE.NumericJump);
      expect([...store.getState().selection.vertexIds]).toEqual(next);
    }
  });

  it('B465-Q24 反証: 消した角が 3000 年の記録で復活しても、別の角の元番号を奪わない', () => {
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
    // 角のある 1000 年の記録を、角を消した 2000 年より新しい 3000 年に置いたテストデータ。開始年の変更ではほかの
    // 歴史の錨をまたげない（FR-58）ため、直接組み立てる。
    root=reload({...root,histories:root.histories.map(h=>h.featureId!==f('A')?h:{...h,series:{entries:[
      ...h.series.entries.filter(e=>e.start.year!==1000),
      ...h.series.entries.filter(e=>e.start.year===1000).map(e=>({...e,start:y(3000)})),
    ]}})});
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(referencedVertexIds(featureByIdAt(root,y(2500),f('A'))!)).toEqual(['A0','A1','A3']);
    expect(referencedVertexIds(featureByIdAt(root,y(3500),f('A'))!)).toEqual(['A0',moved,'A1','A3']);
    const store=storeAt(root,2500);
    store.getState().replaceVertexSelection(f('A'),[v('A1')]);
    store.getState().setCurrentTime(y(3500),TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    store.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
    store.getState().setCurrentTime(y(3500),TIME_CHANGE_SOURCE.NumericJump);
    store.getState().replaceVertexSelection(f('A'),[moved]);
    store.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([]);
  });

  it.each([2000,1000])('B465-Q24: 同じ所有者の別の角が元番号を再び引いた時の証明の有無（吸着%i年）', snapYear => {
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
    expect(checkConsistency(root,cal).ok).toBe(true);
    expect(checkVertexCoordinateInvariant(root.histories).divergences).toEqual([]);
    expect(referencedVertexIds(featureByIdAt(root,y(500),f('A'))!)).toEqual(['A0','A1','A2','A3']);
    expect(referencedVertexIds(featureByIdAt(root,y(2500),f('A'))!)).toEqual(['A0','q17-moved','A1','A3']);
    if(snapYear===1000){
      // 同じ境で別の角と元番号が交差し、これらの印だけでは操作順を証明できない。
      // 中間で決め打ちせず、既存の両端規則に任せる（この形を解決済みとはしない）。
      const resolver=createLiveExistenceResolver(()=>root);
      for(const id of ['A1','A2'])expect(resolver.confirmedCornerForTimeMove?.(f('A'),v(id),y(500),y(2500))).toBeUndefined();
      const store=storeAt(root,500);
      store.getState().replaceVertexSelection(f('A'),[v('A1')]);
      store.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.NumericJump);
      expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
      return;
    }
    for(const [owner,from,to,old,next] of [
      ['A',500,2500,'A1',moved],['A',2500,500,moved,'A1'],
      ['A',500,2500,'A2','A1'],['A',2500,500,'A1','A2'],
      ['A',500,2500,'A0','A0'],['A',2500,500,'A3','A3'],
      ['B',500,2500,'A1','A1'],['B',2500,500,'A1','A1'],
    ] as const){
      const store=storeAt(root,from);
      store.getState().replaceVertexSelection(f(owner),[v(old)]);
      store.getState().setCurrentTime(y(to),TIME_CHANGE_SOURCE.NumericJump);
      expect([...store.getState().selection.vertexIds],`${owner} ${from}→${to} ${old}`).toEqual([v(next)]);
    }
    const multi=storeAt(root,500);
    multi.getState().replaceVertexSelection(f('A'),[v('A1'),v('A2')]);
    multi.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.NumericJump);
    expect([...multi.getState().selection.vertexIds]).toEqual([moved,v('A1')]);
    multi.getState().setCurrentTime(y(500),TIME_CHANGE_SOURCE.NumericJump);
    expect([...multi.getState().selection.vertexIds]).toEqual([v('A1'),v('A2')]);
  });

  it('B465-Q24: 確かな境だけを一度読み、複数の頂点と往復で使い回す',()=>{
    const count=64;
    const points=Array.from({length:count},(_,i)=>[10*Math.cos(2*Math.PI*i/count),10*Math.sin(2*Math.PI*i/count)] as const);
    let root=add(empty(),'A',points);
    const first=points.map((_,i)=>'D'+i),second=points.map((_,i)=>'E'+i);
    root=syntheticNamesAt(root,1500,first);
    root=syntheticNamesAt(root,2000,second);
    root={...root,selectionRenames:points.flatMap((_,i)=>[
      {ownerFeatureId:f('A'),at:y(1500),from:v('A'+i),to:v(first[i]!)},
      {ownerFeatureId:f('A'),at:y(2000),from:v(first[i]!),to:v(second[i]!)},
    ])};
    const read=createLiveExistenceResolver(()=>root);
    const spy=vi.spyOn(liveLookup,'featureByIdAt');
    const build=vi.spyOn(boundaryTable,'buildBoundaryTable');
    try {
      for(let repeat=0;repeat<3;repeat++){
        const from=y(1000),to=y(2700);
        for(let i=0;i<count;i++){
          expect(read.confirmedCornerForTimeMove?.(f('A'),v('A'+i),from,to)).toBe(v(second[i]!));
          expect(read.confirmedCornerForTimeMove?.(f('A'),v(second[i]!),to,from)).toBe(v('A'+i));
        }
      }
      expect(build).toHaveBeenCalledTimes(2);
      for(const year of [0,1500,2000]){
        expect(spy.mock.calls.filter(([,t,id])=>t.year===year&&id===f('A'))).toHaveLength(1);
      }
      // 根が替わった時は前の表を持ち越さない（同じ持ち主・時刻でも別の記録）。
      const original=root;
      root={...root,selectionRenames:[]};
      expect(read.confirmedCornerForTimeMove?.(f('A'),v('A0'),y(1000),y(2700))).toBeUndefined();
      root=original;
      expect(read.confirmedCornerForTimeMove?.(f('A'),v('A0'),y(1000),y(2700))).toBe(v('E0'));
      expect(build).toHaveBeenCalledTimes(2);
    }finally{spy.mockRestore();build.mockRestore();}
  });

  it('B465-Q24: 途中の分岐は確定せず移動元の番号から両端の規則へ戻す',()=>{
    let root=add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]);
    root=syntheticNamesAt(root,1500,['A0','D','A2','A3']);
    root=syntheticNamesAt(root,2000,['A0','X','Y','A3']);
    // 壊れた／競合する書き置きで、DからX・Yへ分岐。A2は消えている。
    root={...root,selectionRenames:[{ownerFeatureId:f('A'),at:y(1500),from:v('A1'),to:v('D')}],
      snapMarks:[{at:y(2000),from:v('D'),to:v('X')},{at:y(2000),from:v('D'),to:v('Y')}]};
    const resolver=createLiveExistenceResolver(()=>root);
    const from=y(1000),to=y(2700);
    expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('A1'),from,to)).toBeUndefined();
    expect(resolver.sameCornerVertexId?.(f('A'),v('A1'),from,to)).toBe(v('X'));
    const store=storeAt(root,1000);
    store.getState().replaceVertexSelection(f('A'),[v('A1')]);
    store.getState().setCurrentTime(to,TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([v('X')]);
  });

  it('B465-Q24: 途中に共通番号を含む曖昧な組があると、既に得た対応も採らない',()=>{
    let root=add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]);
    root=syntheticNamesAt(root,1500,['A0','D','A2','A3']);
    root=syntheticNamesAt(root,2000,['A0','D','A1','A3']);
    root={...root,selectionRenames:[{ownerFeatureId:f('A'),at:y(1500),from:v('A1'),to:v('D')}],
      snapMarks:[{at:y(2000),from:v('D'),to:v('A1')},{at:y(2000),from:v('A2'),to:v('A1')}]};
    const resolver=createLiveExistenceResolver(()=>root);
    expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('A1'),y(1000),y(2700))).toBeUndefined();
    const store=storeAt(root,1000);
    store.getState().replaceVertexSelection(f('A'),[v('A1')]);
    store.getState().setCurrentTime(y(2700),TIME_CHANGE_SOURCE.NumericJump);
    // Dまでは確かでも、それを曖昧な境を越えて運ばない。両端規則ではA1が残る。
    expect([...store.getState().selection.vertexIds]).toEqual([v('A1')]);
  });

  it('B465-Q24: 未来の呼び名は古い境の対応の根拠にしない',()=>{
    let root=add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]);
    root=syntheticNamesAt(root,1500,['A0','D','A2','A3']);
    root=syntheticNamesAt(root,2000,['A0','Z','A2','A3']);
    root=syntheticNamesAt(root,2500,['A0','C2','A2','A3']);
    root={...root,selectionRenames:[{ownerFeatureId:f('A'),at:y(1500),from:v('A1'),to:v('D')}],
      snapMarks:[{at:y(2500),from:v('A1'),to:v('C2')},{at:y(3000),from:v('D'),to:v('Z'),trackedBefore:null}]};
    const resolver=createLiveExistenceResolver(()=>root);
    expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('Z'),y(2200),y(2700))).toBeUndefined();
    const store=storeAt(root,2200);
    store.getState().replaceVertexSelection(f('A'),[v('Z')]);
    store.getState().setCurrentTime(y(2700),TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([]);
  });

  it('B465-Q24: 過去の別名があっても途中の角の喪失を飛び越えない',()=>{
    let root=add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]);
    root=syntheticNamesAt(root,1500,['A0','D','A2','A3']);
    root=syntheticNamesAt(root,1800,['A0','gone','A2','A3']);
    root=syntheticNamesAt(root,2000,['A0','Z','A2','A3']);
    root=syntheticNamesAt(root,2500,['A0','C2','A2','A3']);
    root={...root,selectionRenames:[{ownerFeatureId:f('A'),at:y(1500),from:v('A1'),to:v('D')}],
      snapMarks:[{at:y(2000),from:v('D'),to:v('Z'),trackedBefore:null},{at:y(2500),from:v('A1'),to:v('C2')}]};
    // Dは1800年に消えている。別名集合だけからZを解除側の角と読んではいけない。
    const resolver=createLiveExistenceResolver(()=>root);
    expect(resolver.confirmedCornerForTimeMove?.(f('A'),v('Z'),y(2200),y(2700))).toBeUndefined();
    const store=storeAt(root,2200);
    store.getState().replaceVertexSelection(f('A'),[v('Z')]);
    store.getState().setCurrentTime(y(2700),TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([]);
  });

  it('B465-Q24: 両端に戻る既存規則と索引化した規則が同じ（固定種46524）',()=>{
    let base=add(empty(),'A',[[0,0],[4,0],[4,4],[0,4]]);
    base=syntheticNamesAt(base,1500,['A0','D','A2','A3']);
    base=syntheticNamesAt(base,2000,['A0','X','Y','A3']);
    const names=fc.constantFrom(...['A0','A1','A2','A3','D','X','Y','unused'].map(v));
    const stamp=fc.constantFrom(0,1000,1500,1750,2000,3000).map(y);
    const rawMark=fc.record({at:stamp,from:names,to:names});
    const snap=fc.tuple(rawMark,fc.constantFrom(null,undefined,y(1300))).map(([mark,trackedBefore]):SnapMark=>
      trackedBefore===undefined?mark:{...mark,trackedBefore});
    const renames=fc.tuple(rawMark,fc.constantFrom(f('A'),f('B'))).map(([mark,ownerFeatureId])=>({...mark,ownerFeatureId}));
    fc.assert(fc.property(fc.array(snap,{maxLength:12}),fc.array(renames,{maxLength:8}),
      fc.constantFrom(1000,1600,2700),fc.constantFrom(1000,1600,2700),names,(snapMarks,selectionRenames,start,end,id)=>{
        const sorted=[...snapMarks].sort((a,b)=>compareTime(a.at,b.at,cal));
        const root={...base,snapMarks:sorted,selectionRenames};
        const startTime=y(start),endTime=y(end);
        const oldIds=new Set(referencedVertexIds(featureByIdAt(root,startTime,f('A'))!));
        const newIds=new Set(referencedVertexIds(featureByIdAt(root,endTime,f('A'))!));
        // コピーは基準6e9d9d51の両端規則そのもの。途中の境の新しい証明とは独立に比較する。
        const owned=selectionRenames.filter(m=>m.ownerFeatureId===f('A')).map(m=>({...m,trackedBefore:null}));
        const marks=owned.length===0?sorted:[...sorted,...owned].sort((a,b)=>compareTime(a.at,b.at,cal));
        let current=id;
        if(start<=end){
          for(const m of marks)if(m.from===current&&!oldIds.has(m.to)&&
            (m.trackedBefore===undefined||m.trackedBefore===null)&&start<m.at.year&&m.at.year<=end)current=m.to;
        }else{
          for(const m of [...marks].reverse())if(m.to===current&&!oldIds.has(m.from)&&
            (m.trackedBefore===null||(m.trackedBefore===undefined&&newIds.has(m.from)))&&end<m.at.year&&m.at.year<=start)current=m.from;
        }
        let wanted=current!==id&&newIds.has(current)?current:undefined;
        if(wanted===undefined){
          // 呼び名だけの変更（trackedBefore: null）でつながる番号の全部。
          const aliases=new Set([id]);
          for(let size=0;size!==aliases.size;){
            size=aliases.size;
            for(const m of marks)if(m.trackedBefore===null&&(aliases.has(m.from)||aliases.has(m.to)))aliases.add(m.from).add(m.to);
          }
          const possible=[...newIds].filter(candidate=>candidate!==id&&!oldIds.has(candidate)&&aliases.has(candidate));
          wanted=possible.length===1?possible[0]:undefined;
        }
        const resolver=createLiveExistenceResolver(()=>root);
        expect(resolver.sameCornerVertexId?.(f('A'),id,startTime,endTime)).toBe(wanted);
      }),{seed:46524,numRuns:800});
  });

  it('B465-Q24: 同じ角を共有解除、再吸着、再解除しても各年の角だけに戻る', () => {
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
      store.getState().setCurrentTime(y(to),TIME_CHANGE_SOURCE.NumericJump);
      expect([...store.getState().selection.vertexIds],`${from}→${to}`).toEqual([next]);
    }
    expect(read.confirmedCornerForTimeMove?.(f('A'),v('A1'),y(500),y(1800))).toBe(second);
    while(history.undoStack.length>0)history=undo(history).history;
    root=history.state;
    expect(projectsEqual(root,base)).toBe(true);
    expect(read.confirmedCornerForTimeMove?.(f('A'),v('A1'),y(500),y(1800))).toBeUndefined();
    while(history.redoStack.length>0)history=redo(history).history;
    root=history.state;
    expect(projectsEqual(root,final)).toBe(true);
    expect(read.confirmedCornerForTimeMove?.(f('A'),v('A1'),y(500),y(1800))).toBe(second);
  });

  it('B465-Q24: 同じ年で6回共有解除と再吸着をしても選択用の書き置きを増やさない',()=>{
    let root=add(add(empty(),'A',[[0,0],[4,0],[0,4]]),'B',[[4,0],[8,-4],[8,0]],['A1','B1','B2']);
    let history=createHistory(root);
    const commit=(command:Command<DomainRoot>)=>{history=execute(history,command).history;root=history.state;};
    for(let i=0;i<6;i++){
      const result=runUnshare({ownerFeatureId:f('A'),vertexIds:new Set([v('A1')])},{
        getRoot:()=>root,getTime:()=>y(2000),getIdState:createIdGeneratorState,
        now:()=>2000,getReservedVertexIds:()=>collectRawIds(root),
        applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),recordCommit:commit,
      });
      expect(result).not.toBeNull();
      const renamed=root.selectionRenames!.at(-1)!.to;
      const saved=reload(root);
      const store=storeAt(saved,1000);
      store.getState().replaceVertexSelection(f('A'),[v('A1')]);
      store.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.NumericJump);
      expect([...store.getState().selection.vertexIds]).toEqual([renamed]);
      const snapped=binding(root).startProcess(snapProposal(root,'A',2000,renamed,'A1'));
      if(snapped.status!==PROCESS_STATUS.Committed)throw new Error(snapped.status);
      commit(snapped.command);
      expect(root.snapMarks?.some(m=>m.from===renamed && m.to===v('A1'))).toBe(true);
      expect(root.histories.every(h=>h.series.entries.every(e=>!e.anchor.snapshot.vertices.byId.has(renamed)))).toBe(true);
      expect(checkConsistency(root,cal).ok).toBe(true);
    }
    expect(root.selectionRenames??[]).toHaveLength(0);
    expect(root.snapMarks).toHaveLength(6);
    const restored=reload(root);
    expect(projectsEqual(restored,root)).toBe(true);
    const beforeUndo=root;
    history=undo(history).history;root=history.state;
    expect(root.selectionRenames).toHaveLength(1);
    history=redo(history).history;root=history.state;
    expect(projectsEqual(root,beforeUndo)).toBe(true);
  });

  it('B465-Q24: 所有者の全年削除で選択の記録を落とし、別の持ち主・Undoの記録は保つ',()=>{
    let root=add(add(add(empty(),'A',[[0,0],[4,0],[0,4]]),'B',[[4,0],[8,-4],[8,0]],['A1','B1','B2']),
      'C',[[4,0],[8,3],[6,4]],['A1','C1','C2']);
    for(const owner of ['A','B']){
      const res=runUnshare({ownerFeatureId:f(owner),vertexIds:new Set([v('A1')])},{
        getRoot:()=>root,getTime:()=>y(2000),getIdState:createIdGeneratorState,
        now:()=>2000,getReservedVertexIds:()=>collectRawIds(root),
        applyProposal:(state,proposal)=>applyEditProposal(state,proposal,cal),
        recordCommit:(command)=>{root=execute(createHistory(root),command).history.state;},
      });
      expect(res).not.toBeNull();
    }
    const before=root;
    const cmd=createDeleteFeatureCommandForRoot(root,f('A'))!;
    const step=execute(createHistory(root),cmd);
    root=step.history.state;
    expect(root.selectionRenames?.map(m=>m.ownerFeatureId)).toEqual([f('B')]);
    expect(root.snapMarks).toEqual(before.snapMarks);
    expect(projectsEqual(undo(step.history).history.state,before)).toBe(true);
    const store=storeAt(reload(root),1000);
    store.getState().replaceVertexSelection(f('B'),[v('A1')]);
    store.getState().setCurrentTime(y(2500),TIME_CHANGE_SOURCE.NumericJump);
    expect([...store.getState().selection.vertexIds]).toEqual([root.selectionRenames![0]!.to]);
  });

});
