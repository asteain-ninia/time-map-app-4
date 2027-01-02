// B368: より新しい年に共有の角になる頂点の削除は、画面の計画だけでなく確定処理でも拒否する。
import { describe, expect, it } from 'vitest';
import { createEditProposal, PROCESS_STATUS, REJECTION_KIND } from '../domain/consistency';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { JunctionVertexDeleteError } from '../domain/editing/junction-delete-refusal';
import { buildVertexDeletePlan } from './vertex-delete';
import { findJunctionVertexDelete } from '../domain/editing/shared-vertex-delete';
import { asFeatureId, asVertexId } from '../domain/ids';
import { referencedVertexIds } from '../domain/feature';
import { detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { createVertexDeleteBinding, createLiveEditBinding } from './consistency-binding';
import { Y, VanishApp, calendar, hist, issues, leafOf, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { APP_STRINGS } from './shell/strings';
import { applyToEnd } from '../test-support/apply-to-end';

const D = asFeatureId('D');
const mid = asVertexId('m');
const T = Y(1500);
const V = verts([['a',0,0],['b',10,0],['m',10,5],['c',10,10],['d',0,10],['n',15,3],['p',15,7]]);
const owner = leafOf('D',['a','b','m','c','d']);
const withoutMid = leafOf('D',['a','b','c','d']);
const neighbor = leafOf('N',['m','n','p']);
const ownerHistory = hist('D',[{year:0,features:[owner],vertices:V}]);
const neighborHistory = hist('N',[{year:2000,features:[neighbor],vertices:V}]);
const before = project([ownerHistory,neighborHistory]);
const proposal = createEditProposal(D,T,{feature:withoutMid,vertices:[],vertexDelete:{vertexIds:[mid]}});
const seams = (root: typeof before) => detectUnsharedSeamInconsistencies(root.histories,calendar);
const cites = (root: typeof before,id:string,year:number) => referencedVertexIds(featuresAt(root,Y(year)).find(f=>f.id===asFeatureId(id))!).map(String);

describe('B368: 今共有していない頂点の将来の角',()=>{
  it('普通の画面計画と判定本体は、将来の角を既に断る',()=>{
    expect(issues(reopen(before))).toEqual([]);
    expect(seams(before)).toEqual([]);
    expect(featuresAt(before,T).map(f=>f.id)).toEqual([D]);
    expect(findJunctionVertexDelete(before.histories,D,[mid],T,calendar)).toEqual({vertexId:mid,at:Y(2000)});
    const app=new VanishApp(before);
    expect(app.deleteVertices('D',1500,['m'])).toEqual({status:`refused: ${APP_STRINGS.vertexDeleteRefusedJunction('2000年')}`,plan:'refused'});
    expect(app.root).toBe(before);
  });
  it.each([createVertexDeleteBinding,createLiveEditBinding])('確定の束ねへの直接の命令も断る',binding=>{
    const result=binding({getRoot:()=>before}).startProcess(proposal);
    expect(result).toMatchObject({status:PROCESS_STATUS.Rejected,kind:REJECTION_KIND.ConstraintViolation,message:APP_STRINGS.vertexDeleteRefusedJunction('2000年')});
  });
  it('判定が後ろの記録に届かない対照は直接確定できる',()=>{
    const root=project([hist('D',[{year:0,features:[owner],vertices:V},{year:2000,features:[owner],vertices:V}]),neighborHistory]);
    expect(findJunctionVertexDelete(root.histories,D,[mid],T,calendar)).toBeUndefined();
    const result=createVertexDeleteBinding({getRoot:()=>root}).startProcess(proposal);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if(result.status!==PROCESS_STATUS.Committed)throw new Error('not committed');
    expect(cites(result.state,'D',1500)).not.toContain('m');
    expect(cites(result.state,'D',2000)).toContain('m');
    expect(seams(result.state)).toEqual([]);
    expect(issues(reopen(result.state))).toEqual([]);
  });
  it('純粋な確定処理にも同じ防御を置く',()=>{
    expect(()=>applyEditProposal(before,proposal,calendar)).toThrow(JunctionVertexDeleteError);
  });
});


it('B368: 角を持つ隣が無い時に立てた削除計画でも、確定時に隣が加わっていれば断る', () => {
  let root = project([ownerHistory]);
  const plan = buildVertexDeletePlan({ getRoot:()=>root, getTime:()=>T }, { ownerFeatureId:D, vertexIds:new Set([mid]) });
  expect(plan?.kind).toBe('survive');
  if(plan?.kind!=='survive') throw new Error('not surviving');
  const binding = createVertexDeleteBinding({getRoot:()=>root});
  root = before;
  const result=binding.startProcess(createEditProposal(D,T,plan.snapshot));
  expect(result).toMatchObject({status:PROCESS_STATUS.Rejected,kind:REJECTION_KIND.ConstraintViolation,message:APP_STRINGS.vertexDeleteRefusedJunction('2000年')});
  expect(root).toBe(before);
});

it('B368: 以前の角の年が終わっている場合は直接命令も通る', () => {
  const root = project([ownerHistory,hist('N',[{year:0,end:1000,features:[neighbor],vertices:V}])]);
  expect(findJunctionVertexDelete(root.histories,D,[mid],T,calendar)).toBeUndefined();
  const result=createVertexDeleteBinding({getRoot:()=>root}).startProcess(proposal);
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  if(result.status!==PROCESS_STATUS.Committed)throw new Error('not committed');
  expect(cites(result.state,'D',500)).toContain('m');
  expect(cites(result.state,'D',1500)).not.toContain('m');
  expect(seams(result.state)).toEqual([]);
});


it('B368: 競合解決の再試行も確定時点の同じ理由で断る', () => {
  let root = project([ownerHistory]);
  const binding = createVertexDeleteBinding({getRoot:()=>root});
  root = before;
  const retry = applyToEnd(binding, proposal);
  expect(retry([])).toMatchObject({status:PROCESS_STATUS.Rejected,kind:REJECTION_KIND.ConstraintViolation,message:APP_STRINGS.vertexDeleteRefusedJunction('2000年')});
  expect(root).toBe(before);
});
