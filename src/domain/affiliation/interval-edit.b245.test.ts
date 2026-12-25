import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { resolveAt, setEnd } from '../anchor-series';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, withParentId } from '../feature';
import { effectiveParentId } from '../hierarchy/effective-parent';
import { existingSliceAt } from '../hierarchy/existence';
import { autoRepairOnLoad, checkConsistency, detectRecordsOutsideOwnSeries, manifestToProject, parseManifest, PARSE_OUTCOME, projectsEqual, serialize, type DomainProject } from '../persistence';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import { timePointYear } from '../time/time-point';
import { editFeatureInterval, planEnding } from './interval-edit';
import { endRunAt } from './series-intervals';

const Y=timePointYear;
function legacy(future=false): DomainProject {
  const e=leafTile('E',0,0,10,10,'P');
  const c=leafTile('C',20,0,10,10,'P');
  const q=leafTile('Q',40,0,10,10,'F');
  const eLater=withParentId(e.feature,fid('F'));
  return {settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[
    history('F',[{year:1000,features:[aggregate('F',['P','Q']),e.feature,q.feature],vertices:[...e.vertices,...q.vertices]},
      ...(future?[{year:4000,features:[aggregate('F',['P','Q','E']),eLater,q.feature],vertices:[...e.vertices,...q.vertices]}]:[])]),
    history('P',[{year:1000,features:[aggregate('P',['E','C'],'F')],vertices:[]},
      ...(future?[{year:4000,features:[aggregate('P',['C'],'F')],vertices:[]}]:[])]),
    history('C',[{year:1000,features:[c.feature],vertices:c.vertices}]),
  ]};
}
function end(p:DomainProject,year:number,one=false){
  const owner=p.histories.find(h=>h.featureId===fid('P'))!;
  const r=resolveAt(owner.series,Y(year),CAL);if(r.kind!=='present')throw Error('absent');
  const result=editFeatureInterval(p.histories,fid('P'),s=>one?setEnd(s,r.entry.anchor.id,Y(year),CAL):endRunAt(s,fid('P'),r.entry.anchor.id,Y(year),CAL),CAL);
  if(!result.ok)throw Error(JSON.stringify(result));
  return { ...result, root:{...p,histories:result.histories} };
}
function parent(p:DomainProject,id:string,year:number){
  const fs=existingSliceAt(p.histories,Y(year),CAL).features;
  const byId=new Map(fs.map(f=>[f.id,f]));const f=byId.get(fid(id));
  return f===undefined?'absent':effectiveParentId(f,byId)??'top';
}
function raw(p:DomainProject,id:string,year:number){return existingSliceAt(p.histories,Y(year),CAL).features.find(f=>f.id===fid(id));}
function clean(p:DomainProject){expect(checkConsistency(p,CAL).inconsistencies).toEqual([]);const parsed=parseManifest(JSON.parse(JSON.stringify(serialize(p))));if(parsed.outcome!==PARSE_OUTCOME.Ok)throw Error('parse');expect(projectsEqual(p,manifestToProject(parsed.manifest))).toBe(true);}
const ids=(a:readonly string[])=>[...a].sort();

describe('B245 ほかの系列に置かれた子も終了の予告に含める',()=>{
  it('FがQを持って存続し、EはFの錨にいるままPを終える旧い材料',()=>{
    const p=legacy();
    expect(detectRecordsOutsideOwnSeries(p.histories)).not.toHaveLength(0);
    expect(parent(p,'E',3499)).toBe('P');
    const plan=planEnding(p.histories,fid('P'),Y(3500),CAL)!;
    const result=end(p,3500);
    expect(parent(result.root,'E',3500)).toBe('top');
    expect(parent(result.root,'C',3500)).toBe('top');
    expect(parent(result.root,'Q',3500)).toBe('F');
    expect(raw(result.root,'E',3500)?.parentId).toBe(fid('P')); // B191: 生の所属を剥がさない。
    console.log('legacy promoted',result.promoted,plan.promoted,'issues',checkConsistency(result.root,CAL).inconsistencies.map(x=>x.kind));
    console.log('legacy history result sha',createHash('sha256').update(JSON.stringify(serialize(result.root))).digest('hex'));
    expect(ids(result.promoted)).toEqual(['C','E']);
    expect(ids(plan.promoted)).toEqual(['C','E']);
  });
  it('B58で揃えてから終える現行の入口に相当する材料は元から正しく数える',()=>{
    const p=autoRepairOnLoad(legacy(),CAL).project;
    expect(detectRecordsOutsideOwnSeries(p.histories)).toEqual([]);
    clean(p);const result=end(p,3500);const plan=planEnding(p.histories,fid('P'),Y(3500),CAL)!;
    expect(ids(result.promoted)).toEqual(['C','E']);expect(ids(plan.promoted)).toEqual(['C','E']);
    expect(parent(result.root,'E',3500)).toBe('top');expect(raw(result.root,'E',3500)?.parentId).toBe(fid('P'));
    clean(result.root);
  });
  it('Eの後の所属変更とPの次の錨を保つ: 終了日を次までに限定する対照',()=>{
    const p=legacy(true);const result=end(p,3500,true);
    expect(parent(result.root,'E',3499)).toBe('P');expect(parent(result.root,'E',3500)).toBe('top');
    expect(parent(result.root,'E',4000)).toBe('F');expect(parent(result.root,'C',4000)).toBe('P');
    expect(raw(result.root,'E',4000)).toEqual(raw(p,'E',4000));
    expect(raw(result.root,'Q',4000)).toEqual(raw(p,'Q',4000));
    console.log('limited history result sha',createHash('sha256').update(JSON.stringify(serialize(result.root))).digest('hex'));
    expect(ids(result.promoted)).toEqual(['C','E']);
  });
});

it('B245: ほかの系列に居る直轄領は最上位になるが、直轄領でない下位領域の数には入れず、別に数える',()=>{
  const p=legacy();const dd=leafTile('DD',60,0,10,10,'P');if(dd.feature.kind!==FEATURE_KIND.Leaf)throw Error('leaf');
  const direct=createLeafFeature(dd.feature.id,dd.feature.attributes,dd.feature.color,dd.feature.shape,{parentId:fid('P'),directDomain:true});
  const e=leafTile('E',0,0,10,10,'P'),c=leafTile('C',20,0,10,10,'P'),q=leafTile('Q',40,0,10,10,'F');
  const root={...p,histories:[history('F',[{year:1000,features:[aggregate('F',['P','Q']),e.feature,q.feature,direct],vertices:[...e.vertices,...q.vertices,...dd.vertices]}]),history('P',[{year:1000,features:[aggregate('P',['E','C','DD'],'F')],vertices:[]}]),history('C',[{year:1000,features:[c.feature],vertices:c.vertices}])]};
  const r=end(root,3500);expect(ids(r.promoted)).toEqual(['C','E']);expect(parent(r.root,'DD',3500)).toBe('top');
  const plan=planEnding(root.histories,fid('P'),Y(3500),CAL)!;expect(ids(plan.promoted)).toEqual(['C','E']);expect(plan.releasedDirectDomains).toEqual([{featureId:fid('DD'),returnsAt:null}]);
});
it('B245 負の対照: 終了の区間に重ならない後の別系列の子は数えない',()=>{
  const p=legacy(true),e=leafTile('E',0,0,10,10,'F'),q=leafTile('Q',40,0,10,10,'F'),c=leafTile('C',20,0,10,10,'P');
  const root={...p,histories:[history('F',[{year:1000,features:[aggregate('F',['E','P','Q']),e.feature,q.feature],vertices:[...e.vertices,...q.vertices]},{year:4000,features:[aggregate('F',['P','Q']),withParentId(e.feature,fid('P')),q.feature],vertices:[...e.vertices,...q.vertices]}]),history('P',[{year:1000,features:[aggregate('P',['C'],'F')],vertices:[]},{year:4000,features:[aggregate('P',['C','E'],'F')],vertices:[]}]),history('C',[{year:1000,features:[c.feature],vertices:c.vertices}])]};
  const r=end(root,3500,true);expect(ids(r.promoted)).toEqual(['C']);expect(parent(r.root,'E',3500)).toBe('F');expect(parent(r.root,'E',4000)).toBe('P');
});
it('B245: 旧い材料で入れ物のFが存在しなくなっても、Fの錨にいるEは残り、最上位になる数に入る',()=>{
  const p=legacy(),e=leafTile('E',0,0,10,10,'P'),c=leafTile('C',20,0,10,10,'P');
  const root={...p,histories:[history('F',[{year:1000,features:[aggregate('F',['P']),e.feature],vertices:e.vertices}]),history('P',[{year:1000,features:[aggregate('P',['C','E'],'F')],vertices:[]}]),history('C',[{year:1000,features:[c.feature],vertices:c.vertices}])]};
  const r=end(root,3500);expect(parent(r.root,'F',3500)).toBe('absent');expect(parent(r.root,'E',3500)).toBe('top');expect(ids(r.promoted)).toEqual(['C','E']);
});
