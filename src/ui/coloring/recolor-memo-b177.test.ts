// B177: 実際の構造変更の束ねと再配色を、全グラフを使う対照と同じ記録から通す。
import { describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createHistory, execute, undo, redo, createStateSwapCommand, createCommandResult, defineCommandKind, type Command } from '../../domain/command/index';
import { createEditProposal, PROCESS_STATUS, REJECTION_KIND, type ProcessResult, type Resolution } from '../../domain/consistency/index';
import { DEFAULT_BASE_COLORS } from '../../domain/coloring';
import { createCoordinate } from '../../domain/coordinate';
import { fid, history, leafTile } from '../../domain/deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, referencedVertexIds, type Feature, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoice, INHERITANCE_SIDE, toEditProposal as toSplitEditProposal } from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import { buildMergeProposal, MERGE_STATUS, parentNone, propertyNew, toMergeEditProposal } from '../../domain/merge/index';
import { serialize, manifestToProject, checkConsistency, type DomainProject } from '../../domain/persistence/index';
import { createShape, createTerritoryRing, shapeCirclesWorld } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear as y } from '../../domain/time/time-point';
import { createVertex, type Vertex } from '../../domain/vertex';
import { createMergeVertexReuseCheck, createVertexReuseCheck } from '../../domain/vertex-reuse';
import { loadTmapBytes } from '../../shell/io/load';
import { buildTmap } from '../../shell/io/tmap';
import { applyToEnd } from '../../test-support/apply-to-end';
import { createLiveAddBinding, createLiveKnifeBinding, createLiveMergeBinding, createLiveShapeEditBinding } from '../consistency-binding';
import { tryCreateDeleteFeatureCommandForRoot } from '../delete-feature-command';
import { clearLiveLookupCache, featuresAt, verticesAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { maybeComposeAutoRecolor } from './recolor-binding';
import { buildAdjacencyFromLeaves } from '../../domain/coloring/adjacency-from-features';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

// 変更するのは再配色の隣接入力を得る口だけ。対照でも同じ実 maybeComposeAutoRecolor が
// 対象色・新生の面・後の錨・パレット・コマンドの結果の処理を担当する。
// 対照は毎回前後の全グラフを組み立てる。
const mode=vi.hoisted(()=>({full:false,bench:false,checked:0,warm:0,cold:0,colorsChanged:0}));
vi.mock('../../domain/coloring/adjacency-from-features', async (importOriginal)=>{
  const actual=await importOriginal<typeof import('../../domain/coloring/adjacency-from-features')>();
  return {...actual,createLeafAdjacencyMemo:()=>{
    const memo=actual.createLeafAdjacencyMemo();
    return (before:readonly Feature[],after:readonly Feature[],build:typeof actual.buildAdjacencyFromLeaves)=>{
      if(mode.bench){
        if(!mode.full)return memo(before,after,build);
        const current=actual.buildAdjacencyFromLeaves(after);
        return {current,previous:()=>actual.adjacencyBeforeFromDelta(before,after,current)};
      }
      const fullBefore=actual.buildAdjacencyFromLeaves(before),fullAfter=actual.buildAdjacencyFromLeaves(after);
      if(mode.full)return {previous:fullBefore,current:fullAfter};
      let built=0;
      const transition=memo(before,after,(features)=>{built++;return build(features);});
      mode.checked++;if(built===0)mode.warm++;else mode.cold++;
      expect(transition.current).toEqual(fullAfter);
      const previous=typeof transition.previous==='function'?transition.previous():transition.previous;
      expect(previous!==null&&previous.signature===transition.current.signature).toBe(fullBefore.signature===fullAfter.signature);
      return transition;
    };
  }};
});

type Root=DomainProject;
type Tile={feature:Feature;vertices:Vertex[]};
const cal=getCalendar('gregorian');
const color=createColorInfo(true,'#102030','#405060','#708090');
const years=[1000,1200,1400] as const;
function point(id:string,lon:number,lat:number):Vertex{
  return createVertex(asVertexId(id),createCoordinate(lon,lat));
}
function tile(id:string,vertices:Vertex[],circling?:'north'|'south'):Tile{
  const feature=createLeafFeature(fid(id),createBasicAttributes(id,0,1),color,
    createShape([createTerritoryRing(asRingId('ring-'+id),vertices.map(v=>v.id),undefined,circling)]));
  return {feature,vertices};
}
function initial():Root{
  const a=leafTile('A',0,0,10,10);
  const b=leafTile('B',10,0,10,10,undefined,[a]);
  const c=leafTile('C',20,0,10,10,undefined,[b]);
  const d=leafTile('D',40,0,10,10);
  // 日付変更線を挟んだ2面は179度側と-179度側ではなく、境の180度で同じ頂点を引用する。
  const border1=point('seam-bottom',180,20),border2=point('seam-top',180,25);
  const west=tile('seam-west',[point('west-bottom',170,20),border1,border2,point('west-top',170,25)]);
  const east=tile('seam-east',[border1,point('east-bottom',-170,20),point('east-top',-170,25),border2]);
  const polar=point('pole-touch',-150,70);
  const cap=tile('polar-cap',[polar,point('pole2',-30,70),point('pole3',90,70)],'north');
  const rim=tile('polar-edge',[point('rim-left',-155,64),point('rim-right',-145,64),polar]);
  const all=[a,b,c,d,west,east,cap,rim];
  return {
    histories:all.map(t=>history(t.feature.id,years.map(year=>({
      year,features:[{...t.feature,attributes:{...t.feature.attributes,name:t.feature.id+'@'+year}}],vertices:t.vertices,
    })))),
    settings:{calendarId:'gregorian',gridSpacingDeg:10,snapDistancePx:50,autoColorDefault:true},
    baseMap:{source:'s',meta:{lonWest:-180,lonEast:180,latNorth:90,latSouth:-90}},
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}
function idsFor(root:Root,step:string){
  let n=0;
  return {
    getRoot:()=>root,
    nextFeatureId:()=>asFeatureId(step+'-f-'+ ++n),
    nextRingId:()=>asRingId(step+'-r-'+ ++n),
    nextVertexId:()=>asVertexId(step+'-v-'+ ++n),
  };
}
const leafAt=(root:Root,year:number,id:FeatureId):LeafFeature|undefined=>
  featuresAt(root,y(year)).find((f):f is LeafFeature=>f.id===id&&f.kind===FEATURE_KIND.Leaf);
function commit(result:ProcessResult<Root>,resolve?:(d:readonly Resolution[])=>ProcessResult<Root>):Command<Root>|undefined{
  for(let i=0;i<8&&result.status===PROCESS_STATUS.ConflictsPending&&resolve!==undefined;i++){
    result=resolve(result.conflicts.map(c=>({conflictId:c.id,priorityFeatureId:c.a.featureId,adjustFeatureId:c.b.featureId})));
  }
  if(result.status===PROCESS_STATUS.Rejected&&result.kind===REJECTION_KIND.Internal)throw Error(result.message);
  return result.status===PROCESS_STATUS.Committed?result.command:undefined;
}
type Kind='add'|'move'|'split'|'merge'|'delete'|'seam'|'polar';
function prepare(root:Root,year:number,kind:Kind,step:string,pick:number):Command<Root>|undefined{
  const at=y(year),ids=idsFor(root,step),store=verticesAt(root,at);
  const all=featuresAt(root,at).filter((f):f is LeafFeature=>f.kind===FEATURE_KIND.Leaf);
  const ordinary=all.filter(f=>!shapeCirclesWorld(f.shape)&&!f.id.startsWith('seam-')&&!f.id.startsWith('polar-'));
  const selected=ordinary[pick%ordinary.length];
  if(kind==='add'){
    // 追加は既存の普通面・一周の土地と離した南側の独立区画。
    const x=-130+(pick%19)*6;
    const raw=[[x,-40],[x+4,-40],[x+4,-36],[x,-36]];
    const vertices=raw.map(([lon,lat])=>createVertex(ids.nextVertexId(),createCoordinate(lon!,lat!)));
    const id=ids.nextFeatureId();
    const feature=createLeafFeature(id,createBasicAttributes(id,year,year),color,
      createShape([createTerritoryRing(ids.nextRingId(),vertices.map(v=>v.id))]));
    const proposal=createEditProposal(id,at,{feature,vertices,sharedCandidateIds:new Map()});
    const binding=createLiveAddBinding(ids);
    return commit(binding.startProcess(proposal),applyToEnd(binding,proposal));
  }
  if(kind==='move'||kind==='seam'||kind==='polar'){
    const target=kind==='seam'?leafAt(root,year,fid('seam-west')):kind==='polar'?leafAt(root,year,fid('polar-cap')):selected;
    if(target===undefined)return undefined;
    const ring=target.shape.rings[0]!;
    const index=kind==='seam'?1+pick%2:kind==='polar'?0:pick%ring.vertexIds.length;
    const from=ring.vertexIds[index]!,c=store.byId.get(from)!.coordinate;
    const next=createVertex(ids.nextVertexId(),createCoordinate(c.lon+(pick%2===0?0.01:-0.01),c.lat+0.01));
    const binding=createLiveShapeEditBinding(ids,UI_COMMAND_LABEL.Edit);
    const proposal=createEditProposal(target.id,at,{feature:target,vertices:[next],movedVertexRenames:new Map([[from,next.id]])});
    return commit(binding.startProcess(proposal),applyToEnd(binding,proposal));
  }
  if(selected===undefined)return undefined;
  if(kind==='delete'){
    const result=tryCreateDeleteFeatureCommandForRoot(root,selected.id);
    if(result.kind==='refused')throw Error(result.message);
    return result.kind==='ready'?result.command:undefined;
  }
  const properties={attributes:createBasicAttributes(step,year,year),color};
  if(kind==='split'){
    const coords=referencedVertexIds(selected).map(id=>store.byId.get(id)!.coordinate);
    const west=Math.min(...coords.map(c=>c.lon)),east=Math.max(...coords.map(c=>c.lon));
    const south=Math.min(...coords.map(c=>c.lat)),north=Math.max(...coords.map(c=>c.lat));
    const x=(west+east)/2,lat=(south+north)/2;
    const line=createOpenKnifeLine(pick%2===0?[createCoordinate(x,south-1),createCoordinate(x,north+1)]:
      [createCoordinate(west-1,lat),createCoordinate(east+1,lat)]);
    const divided=executeSplit(selected,store,line);
    if(divided===undefined)return undefined;
    const split=assembleSplitProposal({target:selected,store:store.byId,result:divided,
      choice:createInheritanceChoice(INHERITANCE_SIDE.A),nonInherited:properties,ids,
      reusable:createVertexReuseCheck(root.histories,at,cal,root.snapMarks)});
    const proposal=toSplitEditProposal(split,at),binding=createLiveKnifeBinding(ids);
    return commit(binding.startProcess(proposal),applyToEnd(binding,proposal));
  }
  const mine=new Set(referencedVertexIds(selected));
  const candidates=ordinary.filter(f=>f!==selected);
  const other=candidates.find(f=>referencedVertexIds(f).some(id=>mine.has(id)))??candidates[0];
  if(other===undefined)return undefined;
  const merged=buildMergeProposal({features:featuresAt(root,at),vertices:store,targetIds:[selected.id,other.id],
    parentDecision:parentNone,propertyDecision:propertyNew(properties),ids,
    reusable:createMergeVertexReuseCheck(root.histories,at,cal)});
  if(merged.status!==MERGE_STATUS.Proposal)return undefined;
  const proposal=toMergeEditProposal(merged.proposal,at),binding=createLiveMergeBinding(ids);
  return commit(binding.startProcess(proposal),applyToEnd(binding,proposal));
}

function reopen(root:Root):Root{
  const loaded=loadTmapBytes('/b177.gimoza',buildTmap({manifest:serialize(root),baseMapImage:new Uint8Array([1,2,3])}));
  if(!loaded.ok)throw Error(JSON.stringify(loaded));
  const reopened=manifestToProject(loaded.manifest);
  expect(serialize(reopened)).toEqual(serialize(root));
  expect(reopened).not.toBe(root);
  expect(checkConsistency(reopened,cal).inconsistencies).toEqual([]);
  return reopened;
}

describe('B177 実際の確定の列と自動配色',()=>{
  it('固定種で追加・移動・削除・分割・結合・180度・一周輪郭、年替え・取り消し・ZIP開き直しを比べる',()=>{
    const counts=new Map<Kind,number>();
    const seenYears=new Set<number>();
    let branched=0,reopenedCount=0,redone=0,declined=0;
    for(const seed of [1771,1772,1773,1774,1775,1776,1777,1778]){
      let r=seed;
      const rnd=(n:number)=>((r=(Math.imul(r,1664525)+1013904223)>>>0)%n);
      let h=createHistory(initial(),40);
      expect(checkConsistency(h.state,cal).inconsistencies).toEqual([]);
      const graph=buildAdjacencyFromLeaves(featuresAt(h.state,y(1000)));
      expect(graph.neighbors.get(fid('seam-west'))).toContain(fid('seam-east'));
      expect(graph.neighbors.get(fid('polar-cap'))).toContain(fid('polar-edge'));
      expect(shapeCirclesWorld(leafAt(h.state,1000,fid('polar-cap'))!.shape)).toBe(true);
      const rest:Kind[]=['add','move','split','merge','delete','add','split','merge','move','delete'];
      for(let i=rest.length-1;i>0;i--){const j=rnd(i+1);[rest[i],rest[j]]=[rest[j]!,rest[i]!];}
      const ops:Kind[]=['seam','polar',...rest];
      // 同じ年の連続確定も別の年の確定も含めるようにする。
      const firstYear=years[rnd(years.length)]!;
      for(let i=0;i<ops.length;i++){
        const kind=ops[i]!,year=i<3?firstYear:years[rnd(years.length)]!;
        const before=h.state,original=structuredClone(serialize(before));
        const command=prepare(before,year,kind,'q101-'+seed+'-'+i,rnd(1000));
        if(command===undefined){declined++;continue;} // 仕様上の拒否は確定数にしない。
        let stock:Command<Root>;
        mode.full=true;
        try{stock=maybeComposeAutoRecolor(command,before,y(year));}finally{mode.full=false;}
        const candidate=maybeComposeAutoRecolor(command,before,y(year));
        const expected=stock.execute(before),actual=candidate.execute(before);
        expect(actual,seed+' '+kind+' '+year).toEqual(expected);
        expect(serialize(before)).toEqual(original);
        expect(candidate.undo(actual.state)).toEqual(stock.undo(expected.state));
        expect(candidate.redo(before)).toEqual(stock.redo(before));
        if(JSON.stringify(serialize(actual.state))!==JSON.stringify(serialize(command.execute(before).state)))mode.colorsChanged++;
        if(JSON.stringify(serialize(actual.state))===JSON.stringify(original))continue;
        counts.set(kind,(counts.get(kind)??0)+1);seenYears.add(year);
        h=execute(h,candidate).history;
        expect(serialize(h.state)).toEqual(serialize(expected.state));
        if(i%3===1){
          const saved=serialize(h.state);
          h=undo(h).history;expect(serialize(h.state)).toEqual(original);
          if(i===4&&seed%2===0){branched++;} // 次の異なる確定は過去の根から始める。
          else{h=redo(h).history;expect(serialize(h.state)).toEqual(saved);redone++;}
        }
        if(i===5||i===8){
          h=createHistory(reopen(h.state),40);reopenedCount++;
        }
      }
      reopen(h.state);
    }
    for(const k of ['add','move','split','merge','delete','seam','polar'] as const) expect(counts.get(k),k).toBeGreaterThan(0);
    expect([...seenYears].sort()).toEqual([...years]);
    expect(branched).toBeGreaterThan(0);expect(redone).toBeGreaterThan(0);expect(reopenedCount).toBeGreaterThan(0);
    expect(mode.checked).toBeGreaterThan(40);
    expect(mode.warm).toBeGreaterThan(0);
    expect(mode.cold).toBeGreaterThan(0);
    expect(mode.colorsChanged).toBeGreaterThan(0);
    console.log('Q101実束ね確定数',Object.fromEntries(counts),'隣接照合',mode.checked,'全構築省略',mode.warm,'全構築',mode.cold,'色の記録変更',mode.colorsChanged,'拒否',declined,'Undo後分岐',branched,'Redo',redone,'再読込',reopenedCount);
  },60000);
  it('同じ根・年でも重なり解決のため読み替えた断面は末端の実際の輪で照合する',()=>{
    const root=initial(),at=y(1000);
    const command=createStateSwapCommand(defineCommandKind('q101-outline'), 'outline',root,root,createCommandResult({survived:[]}));
    // 重なり解決が読む形だけ替えるのと同じ口。記録の B 自身は変更しない。
    const detached=createShape([createTerritoryRing(asRingId('read-only-b'),['another1','another2','another3'].map(asVertexId))]);
    const outlines=(features:readonly Feature[]):readonly Feature[]=>features.map(feature=>
      feature.kind===FEATURE_KIND.Leaf&&feature.id===fid('B')?{...feature,shape:detached}:feature);
    const before=structuredClone(serialize(root));
    mode.full=false;
    maybeComposeAutoRecolor(command,root,at);
    const originalCold=mode.cold;
    let stock:Command<Root>;
    mode.full=true;
    try{stock=maybeComposeAutoRecolor(command,root,at,outlines);}finally{mode.full=false;}
    const candidate=maybeComposeAutoRecolor(command,root,at,outlines);
    expect(candidate.execute(root)).toEqual(stock.execute(root));
    expect(mode.cold).toBe(originalCold+1);
    maybeComposeAutoRecolor(command,root,at); // 読み替えを外すと同じ根でも再構築が必要
    expect(mode.cold).toBe(originalCold+2);
    expect(serialize(root)).toEqual(before);
  });
});

if(process.env.GIMOZA_Q101_BENCH==='1'){
  it('実際の再配色の組み立てを5000面の連続確定で交互に計測する',()=>{
    const median=(xs:number[])=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)]!;
    function gridRoot(anchorCount:number):Root{
      const histories:Root['histories'][number][]=[];
      for(let row=0;row<50;row++)for(let col=0;col<100;col++){
        const id='bench-'+row+'-'+col;
        const vs=[[col,row],[col+1,row],[col+1,row+1],[col,row+1]].map(([x,z])=>
          point('grid-'+x+'-'+z,x!-50,z!-25));
        const indexed=(col%2)+2*(row%2);
        const feature=createLeafFeature(fid(id),createBasicAttributes(id,0,1),
          createColorInfo(true,DEFAULT_BASE_COLORS[indexed]!,'#405060','#708090'),
          createShape([createTerritoryRing(asRingId('r-'+id),vs.map(v=>v.id))]));
        histories.push(history(id,Array.from({length:anchorCount},(_,i)=>({
          year:1000+100*i,features:[{...feature,attributes:{...feature.attributes,name:id+'@'+i}}],vertices:vs,
        }))));
      }
      const root=initial();return {...root,histories};
    }
    const swap=(before:Root,after:Root):Command<Root>=>createStateSwapCommand(defineCommandKind('q101-bench'),
      'q101 benchmark',before,after,createCommandResult({survived:[]}));
    mode.bench=true;
    try{
      for(const anchors of [1,10]){
        const base=gridRoot(anchors),at=y(1000+100*(anchors-1));
        for(const operation of ['rename','delete'] as const){
          const times={stock:[] as number[],memo:[] as number[]};
          let before=base;
          // 初回のグラフ構築を済ませた確定列。元からの根・時刻の地物解決は各計測の前に同じように温める。
          mode.full=false;
          maybeComposeAutoRecolor(swap(base,base),base,at);
          for(let i=0;i<16;i++){
            const id=fid('bench-25-'+(20+i));
            const source=before.histories.find(h=>h.featureId===id)!;
            const last=source.series.entries.at(-1)!;
            const material=last.anchor.snapshot.features[0]!;
            const nextEntry=history(id,[{year:at.year,features:[{...material,attributes:{...material.attributes,name:'changed-'+i}}],
              vertices:[...last.anchor.snapshot.vertices.byId.values()]}]).series.entries[0]!;
            // 自動配色入口の計測なので構造命令の組み立て時間は含めない。
            const after:Root=operation==='delete'?{...before,histories:before.histories.filter(h=>h!==source)}:
              {...before,histories:before.histories.map(h=>h===source?{...h,series:{entries:[...h.series.entries.slice(0,-1),
                {...nextEntry,anchor:{...nextEntry.anchor,id:last.anchor.id}}]}}:h)};
            const command=swap(before,after);
            const results=new Map<string,Root>();
            for(const variant of (i%2===0?['stock','memo']:['memo','stock']) as ('stock'|'memo')[]){
              clearLiveLookupCache();featuresAt(before,at);
              mode.full=variant==='stock';
              const start=performance.now();
              const composed=maybeComposeAutoRecolor(command,before,at);
              const elapsed=performance.now()-start;
              if(i>=4)times[variant].push(elapsed);
              results.set(variant,composed.execute(before).state);
            }
            expect(results.get('memo')).toEqual(results.get('stock'));
            before=results.get('memo')!;
          }
          console.log(`B177 実再配色5000面×${anchors}錨 ${operation}: stock ${median(times.stock).toFixed(2)} ms, memo ${median(times.memo).toFixed(2)} ms`);
        }
      }
    }finally{mode.full=false;mode.bench=false;}
  },120000);
}
