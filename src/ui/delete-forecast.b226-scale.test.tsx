// B226 の実際の削除影響一覧の入口を、同じ根で控えあり/無しにして比べる。
// 通常は小さい材料で和の回数・答えを固定する。GIMOZA_B226_BENCH=1 で 5,000 面×10錨も計測する。
// 時計は機械によって変わるので閾値に使わない。
import { performance } from 'node:perf_hooks';
import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { aggregate, anchorOf, fid, history, leafTile } from '../domain/deletion/fixtures';
import { DELETE_REJECT } from '../domain/deletion/eligibility';
import { createLeafFeature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../domain/persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import { forecastDeleteForRoot } from './delete-forecast';
import { mountApp } from './fixtures-app-bench';
import type { SessionStore } from './state/store';
import { buildDeleteImpactView } from './property/delete-impact';

const work=vi.hoisted(()=>({unions:0,stock:false,stores:[] as unknown[]}));
vi.mock('./state/store',async(importActual)=>{
  const actual=await importActual<typeof import('./state/store')>();
  return {...actual,createSessionStore:(options:never)=>{
    const store=actual.createSessionStore(options);work.stores.push(store);return store;
  }};
});
afterEach(()=>{cleanup();vi.restoreAllMocks();work.stores.length=0;work.stock=false;});
vi.mock('../domain/geometry/boolean-ops',async(importActual)=>{
  const actual=await importActual<typeof import('../domain/geometry/boolean-ops')>();
  return {...actual,union:(a:GeoMultiPolygon,b:GeoMultiPolygon)=>{
    work.unions++;return actual.union(a,b);
  }};
});
vi.mock('../domain/hierarchy/validation-union-memo',async(importActual)=>{
  const actual=await importActual<typeof import('../domain/hierarchy/validation-union-memo')>();
  const { mergePairwise }=await import('../domain/hierarchy/resolve-shape');
  return {...actual,mergePlacedAreasWithMemo:(...args:Parameters<typeof actual.mergePlacedAreasWithMemo>)=>
    work.stock?mergePairwise(args[0],args[2]):actual.mergePlacedAreasWithMemo(...args)};
});

type Variant='same'|'alternate'|'vary'|'sparse'|'sparse-one';
const c=createColorInfo(false,'#123456','#456789','#6789AB');
function material(groups:number, variant:Variant, years:number, cols=100, rows=50, nested=false):DomainProject {
  const groupOf=(x:number,y:number)=>groups===1?0:Math.floor(x/10)+Math.floor(y/10)*(cols/10);
  const ids:Array<string[]> = Array.from({length:groups},()=>[]);
  const grids=Array.from({length:years},(_,k)=>{
    const offset=variant==='same'||variant==='sparse'||variant==='sparse-one'?0:variant==='alternate'?(k%2)*0.02:k*0.02;
    const vs=new Map<string,Vertex>();
    for(let y=0;y<=rows;y++)for(let x=0;x<=cols;x++){
      const id='v-'+x+'-'+y;
      const localized=(variant==='sparse'&&x%10===5&&y%10===5)||(variant==='sparse-one'&&x===5&&y===5);
      vs.set(id,createVertex(asVertexId(id),createCoordinate(-50+x+offset+(localized?k*0.02:0),-25+y)));
    }
    return vs;
  });
  const histories:FeatureHistory[]=[];
  for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
    const id='C-'+x+'-'+y, g=groupOf(x,y), parent='P-'+g;
    ids[g]!.push(id);
    const vertexIds=[asVertexId('v-'+x+'-'+y),asVertexId('v-'+(x+1)+'-'+y),asVertexId('v-'+(x+1)+'-'+(y+1)),asVertexId('v-'+x+'-'+(y+1))];
    const shape=createShape([createTerritoryRing(asRingId('ring-'+id),vertexIds)]);
    histories.push({featureId:fid(id),series:{entries:grids.map((grid,k)=>{
      const f=createLeafFeature(fid(id),createBasicAttributes(id+'@'+k,0,1),c,shape,{parentId:fid(parent)});
      return createAnchorEntry(anchorOf('a-'+id+'-'+k,[f],vertexIds.map(v=>grid.get(v)!)),timePointYear(1000+k*100),null);
    })}});
  }
  for(let i=0;i<groups;i++){
    const id='P-'+i, f=aggregate(id,ids[i]!,nested?'N':undefined);
    histories.push({featureId:fid(id),series:{entries:grids.map((_,k)=>createAnchorEntry(anchorOf('a-'+id+'-'+k,[f],[]),timePointYear(1000+k*100),null))}});
  }
  if(nested){
    const f=aggregate('N',ids.map((_,i)=>'P-'+i));
    histories.push({featureId:fid('N'),series:{entries:grids.map((_,k)=>createAnchorEntry(anchorOf('a-N-'+k,[f],[]),timePointYear(1000+k*100),null))}});
  }
  return {settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories};
}

const target=fid('C-5-5');
function measure(root:DomainProject,stock:boolean){
  work.unions=0;work.stock=stock;
  try{
    const t=performance.now();
    const forecast=forecastDeleteForRoot(root,target);
    const view=buildDeleteImpactView({impact:forecast.impact,cascade:forecast.cascade,targetName:String(target),nameOf:String});
    const ms=performance.now()-t;
    return {forecast,view,ms,unions:work.unions};
  }finally{work.stock=false;}
}

describe('B226: 実際の削除影響一覧と途中の和',()=>{
  it('100面・5錨・毎年1つの共有頂点移動で、一覧は同じまま和の呼出が減る',()=>{
    const root=material(1,'sparse-one',5,10,10);
    const old=measure(root,true),next=measure(root,false);
    expect(next.forecast).toEqual(old.forecast);
    expect(next.view).toEqual(old.view);
    expect(next.forecast.impact.verdict).toEqual({kind:'allowed'});
    expect(next.forecast.impact.ownAnchorStarts).toHaveLength(5);
    expect(old.unions).toBe(490);
    expect(next.unions).toBeGreaterThan(0);
    expect(next.unions).toBeLessThan(old.unions*0.75);
  });
  it('削除で変わらない別の集約に元からある不正な形も、各時刻の判定と影響の行に残す',()=>{
    const base=material(1,'sparse-one',5,10,10);
    const bad=leafTile('bad',70,30,2,2,'other');
    const root:DomainProject={...base,histories:[
      ...base.histories,
      history('other',[{year:1000,features:[aggregate('other',['bad'])],vertices:[]}]),
      history('bad',[{year:1000,features:[bad.feature],vertices:bad.vertices.slice(1)}]),
    ]};
    const old=measure(root,true),next=measure(root,false);
    expect(next.forecast).toEqual(old.forecast);
    expect(next.view).toEqual(old.view);
    // judgeDeletion は削除の前との差ではなく、削除後の全断面の違反を列挙する。
    // 対象と関係のない上位領域の既存の違反を省くことは、この一覧の答えを変えてしまう。
    expect(next.forecast.impact.verdict).toEqual({
      kind:'rejected',reason:DELETE_REJECT.ReorganizationImpossible,
      featureIds:[target,...Array.from({length:5},()=>fid('other'))],
    });
  });

  if(process.env.GIMOZA_B226_BENCH==='1'){
    it.each([
      [50,'sparse',false],[50,'vary',false],[50,'same',false],[50,'alternate',false],
      [1,'sparse-one',false],[50,'sparse',true],
    ] as const)('5,000面10錨 集約%s 形%s 入れ子%s',(groups,variant,nested)=>{
      const root=material(groups,variant,10,100,50,nested);
      let expected:ReturnType<typeof measure>|undefined;
      const results: {stock:boolean;ms:number;unions:number}[]=[];
      for(const stock of [true,false,false,true,false,true,true,false]){
        const next=measure(root,stock);
        if(expected===undefined) expected=next;
        else {expect(next.forecast).toEqual(expected.forecast);expect(next.view).toEqual(expected.view);}
        results.push({stock,ms:next.ms,unions:next.unions});
      }
      console.log('B226 ABBA',groups,variant,nested,results);
    },180_000);

    it.each(['sparse','vary'] as const)('実Appで5,000面10錨の影響板が出るまでを交互に測る %s',async(variant)=>{
      const project=material(50,variant,10);
      const app=await mountApp(()=>work.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,project);
      expect(app.has('repair-dialog')).toBe(false);
      await app.moveTo(1200);
      await app.click('mode-view');
      act(()=>app.store.getState().setActiveFeature(target));await app.flush();
      const root=app.store.getState().domain;
      let beforeText:string|undefined;
      const results:{stock:boolean;ms:number;unions:number}[]=[];
      for(const stock of [true,false,false,true,false,true,true,false]){
        work.stock=stock;work.unions=0;
        const t=performance.now();await app.key('Delete',{code:'Delete'});
        results.push({stock,ms:performance.now()-t,unions:work.unions});
        expect(app.has('delete-impact')).toBe(true);
        expect(app.store.getState().domain).toBe(root);
        const text=app.text('delete-impact');
        if(beforeText===undefined) beforeText=text;else expect(text).toBe(beforeText);
        await app.click('delete-impact-cancel');
        expect(app.store.getState().domain).toBe(root);
      }
      const first=results[0]!.unions;
      expect(results.filter(r=>!r.stock).every(r=>variant==='sparse'?r.unions<first:r.unions===first)).toBe(true);
      console.log('B226 APP ABBA',variant,results);
    },180_000);
  }
});
