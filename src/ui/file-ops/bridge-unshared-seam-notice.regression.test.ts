// B324: 通知の窓口をファイルコマンド・ホストの両側へつなぐ。D&D / バックアップも同じ順で1回。
import { expect, it, vi } from 'vitest';
import { history, leafTile } from '../../domain/deletion/fixtures';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { checkConsistency, serialize, type DomainProject } from '../../domain/persistence';
import { buildFileCommandPorts, type FileOpsHost } from './bridge';
import { dropLoadCommand, openBackupCommand, openCommand } from './file-commands';

function setup(){
  const a=leafTile('A',0,0,10,10),b=leafTile('B',10,0,10,10);
  const project:DomainProject={histories:[
    history('A',[{year:0,features:[a.feature],vertices:a.vertices}]),
    history('B',[{year:0,features:[b.feature],vertices:b.vertices}]),
  ], settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS};
  const order:string[]=[];
  const load=async(path:string)=>({ok:true as const,path,manifest:serialize(project),baseMapImage:new Uint8Array()});
  const reflectProject=vi.fn((p:DomainProject,path:string,info?:{repaired:boolean})=>{
    expect(p.histories).toEqual(project.histories);
    expect(info).toBeUndefined();
    order.push(`reflect:${path}`);
  });
  const reportUnsharedSeams=vi.fn((n:number)=>order.push(`notice:${n}`));
  const promptRepair=vi.fn(async()=>null);
  const host={
    api:{
      save:vi.fn(async()=>({ok:true as const,path:'cur.gimoza'})),
      saveAs:vi.fn(async()=>({ok:true as const,path:'cur.gimoza'})),
      load:()=>load('open.gimoza'),
      loadDropped:(p:string)=>load(p),
      listBackups:async()=>({basis:'file',sourceName:'a.gimoza',entries:[]}),
      openBackup:(id:string)=>load(`backup/${id}`),
      endBackupChoice:async()=>undefined,
    },
    buildSaveRequest:()=>({manifest:serialize(project),baseMapImage:new Uint8Array()}),
    needsSaveAs:()=>false,onSaved:()=>undefined,isDirty:()=>false,
    promptUnsaved:async()=>'discard' as const,promptRepair,reflectProject,reportUnsharedSeams,
    notify:vi.fn(),saveWithOverwriteConfirm:async()=>({kind:'cancelled' as const}),calendar:CAL,
  } as unknown as FileOpsHost;
  return {host,order,promptRepair,reportUnsharedSeams};
}

it.each(['menu','drop','backup'] as const)('%s: 反映のあとだけ1回、修復確認なし',async route=>{
  const {host,order,promptRepair,reportUnsharedSeams}=setup();
  const ports=buildFileCommandPorts(host);
  const path=route==='menu'?'open.gimoza':route==='drop'?'drop.gimoza':'backup/g1';
  if(route==='menu') await openCommand(ports);
  if(route==='drop') await dropLoadCommand(ports,path);
  if(route==='backup') await openBackupCommand(ports,async()=> 'g1');
  expect(order).toEqual([`reflect:${path}`,'notice:1']);
  expect(promptRepair).not.toHaveBeenCalled();
  expect(reportUnsharedSeams).toHaveBeenCalledOnce();
  expect(reportUnsharedSeams).toHaveBeenCalledWith(1);
});

// 数えるのは時間がかかるので、ホストが予約用のコールバック（runAfterReflect）を持つときは、反映の
// 後に回す。
it.each(['menu','drop','backup'] as const)('%s: 予約の口があれば、開く間は数えず、口が進めた後で1回知らせる',async route=>{
  const {host,order,reportUnsharedSeams}=setup();
  const later:{steps:Generator<void,unknown,void>;finish:(rows:never)=>void}[]=[];
  const ports=buildFileCommandPorts({...host,runAfterReflect:(steps,finish)=>{
    order.push('later');later.push({steps,finish:finish as (rows:never)=>void});
  }});
  if(route==='menu') await openCommand(ports);
  if(route==='drop') await dropLoadCommand(ports,'drop.gimoza');
  if(route==='backup') await openBackupCommand(ports,async()=> 'g1');
  expect(order.map(x=>x.split(':')[0])).toEqual(['reflect','later']);
  expect(reportUnsharedSeams).not.toHaveBeenCalled();
  expect(later).toHaveLength(1);
  // 渡された計算は、まだ 1 ステップも進んでいない（最初の区切りがこれから来る）。
  const {steps,finish}=later[0]!;
  let step=steps.next();
  expect(step.done).toBe(false);
  expect(reportUnsharedSeams).not.toHaveBeenCalled();
  while(step.done!==true) step=steps.next();
  finish(step.value as never);
  expect(reportUnsharedSeams).toHaveBeenCalledOnce();
  expect(reportUnsharedSeams).toHaveBeenCalledWith(1);
});

it('開くときの検査は、共有頂点でつながっていない境を数えない',()=>{
  const {host}=setup();
  const ports=buildFileCommandPorts(host);
  const a=leafTile('A',0,0,10,10),b=leafTile('B',10,0,10,10);
  const project:DomainProject={histories:[
    history('A',[{year:0,features:[a.feature],vertices:a.vertices}]),
    history('B',[{year:0,features:[b.feature],vertices:b.vertices}]),
  ],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS};
  // 同じ材料を、検査の同期の口は 1 件の知らせとして数える。
  expect(checkConsistency(project,CAL).notices).toHaveLength(1);
  expect(ports.checkConsistency(project,CAL)).toEqual({ok:true,inconsistencies:[]});
});

it('境が無ければ、予約の口が進めた後も知らせない',async()=>{
  const {host,reportUnsharedSeams}=setup();
  const a=leafTile('A',0,0,10,10),b=leafTile('B',10,0,10,10,undefined,[a]);
  const clean:DomainProject={histories:[
    history('A',[{year:0,features:[a.feature],vertices:a.vertices}]),
    history('B',[{year:0,features:[b.feature],vertices:b.vertices}]),
  ],settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS};
  const ran=vi.fn();
  const ports=buildFileCommandPorts({...host,
    api:{...host.api,load:async()=>({ok:true as const,path:'clean.gimoza',manifest:serialize(clean),baseMapImage:new Uint8Array()})},
    reflectProject:vi.fn(),
    runAfterReflect:(steps,finish)=>{
      let step=steps.next();
      while(step.done!==true) step=steps.next();
      finish(step.value);ran();
    },
  });
  await openCommand(ports);
  expect(ran).toHaveBeenCalledOnce();
  expect(reportUnsharedSeams).not.toHaveBeenCalled();
});
