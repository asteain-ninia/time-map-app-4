// B324: 本物の App → ファイル操作ブリッジ → 整合性チェック → 状態行を通す。通知だけで修復ダイアログを
// 出さない。境界のカウントは時間がかかるため、開いた記録を画面に出した後で区切りながら実行する。ここでは区切り
// 処理のスケジュールだけを手動で進められるように差し替える（計算・ホスト側の配線・状態行は本物）。
import { act, cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { aggregate, history, leafTile } from '../../domain/deletion/fixtures';
import { asFeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence';
import { mountApp, type AppBench } from '../fixtures-app-bench';
import { SENTENCE_END } from '../shell/strings';
import type { SessionStore } from '../state/store';
import { buildEmptyProject } from './save-context';
import { REPAIR_STRINGS } from './strings';

const harness=vi.hoisted(()=>({stores:[] as unknown[],queued:[] as (()=>void)[],started:0,time:0}));
vi.mock('../state/store', async(importActual)=>{
  const actual=await importActual<typeof import('../state/store')>();
  return {...actual,createSessionStore:(options:never)=>{
    const store:unknown=actual.createSessionStore(options);harness.stores.push(store);return store;
  }};
});
// 時計は読むたびに 10ms 進める。区切りの長さ（6ms）を毎回超えるので、計算は 1 歩ごとに予約を挟む。
vi.mock('../shell/process-progress', async(importActual)=>{
  const actual=await importActual<typeof import('../shell/process-progress')>();
  const runBackgroundSteps:typeof actual.runBackgroundSteps=(steps,options)=>{
    harness.started+=1;
    actual.runBackgroundSteps(steps,{...options,now:()=>(harness.time+=10),schedule:run=>{harness.queued.push(run);}});
  };
  return {...actual,runBackgroundSteps};
});
afterEach(()=>{cleanup();vi.restoreAllMocks();harness.stores.length=0;harness.queued.length=0;harness.started=0;});

const noticeText='共有頂点でつながっていない境界';
function fixture(withWarning:boolean,broken=false,year=0):DomainProject{
  const a=leafTile('A',0,0,10,10),b=leafTile('B',10,0,10,10,undefined,withWarning?[]:[a]);
  const histories=[history('A',[{year,features:[a.feature],vertices:a.vertices}]),history('B',[{year,features:[b.feature],vertices:b.vertices}])];
  if(broken){
    const d=leafTile('D',100,0,10,10);
    histories.push(history('D',[{year,features:[d.feature],vertices:d.vertices.slice(1)}]));
  }
  return {...buildEmptyProject(),histories};
}
const mount=(p:DomainProject)=>mountApp(()=>harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,p,undefined,{waitForCommit:false});
/** 予約された区切りを 1 つ進める。 */
const step=async(app:AppBench)=>{act(()=>{harness.queued.shift()?.();});await app.flush();};
/** 予約された区切りを、無くなるまで進める。 */
const drain=async(app:AppBench)=>{while(harness.queued.length>0) await step(app);};
const occurrences=(app:AppBench)=>app.text('statusbar-result').split(noticeText).length-1;

it('知らせだけのファイルを開くと1回知らせ、記録はそのまま、次に正常なファイルを開くと消える',async()=>{
  const project=fixture(true);const app=await mount(project);
  await waitFor(()=>expect(app.store.getState().domain.histories).toEqual(project.histories));
  expect(app.has('repair-dialog')).toBe(false);
  // 開いた時点では、まだ数え始めていない（最初の区切りが予約されているだけ）。
  expect(harness.queued).toHaveLength(1);
  expect(occurrences(app)).toBe(0);
  await step(app);
  // 数えている途中も知らせない。
  expect(harness.queued).toHaveLength(1);
  expect(occurrences(app)).toBe(0);
  await drain(app);
  expect(app.text('statusbar-result')).toContain(REPAIR_STRINGS.unsharedSeams(1));
  expect(occurrences(app)).toBe(1);
  const clean=fixture(false);
  await app.open(clean);
  await waitFor(()=>expect(app.store.getState().domain.histories).toEqual(clean.histories));
  expect(app.has('repair-dialog')).toBe(false);
  expect(occurrences(app)).toBe(0);
  await drain(app);
  expect(occurrences(app)).toBe(0);
});

it('本当に修復が必要な行だけを板に出し、その修復を終えてから境の件数を知らせる',async()=>{
  const app=await mount(fixture(true,true));
  expect(app.has('repair-dialog')).toBe(true);
  expect(screen.getByTestId('repair-dialog').textContent).not.toContain(noticeText);
  await drain(app);
  expect(occurrences(app)).toBe(0);
  await app.click('repair-apply');
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(false));
  expect(occurrences(app)).toBe(0);
  await drain(app);
  expect(occurrences(app)).toBe(1);
});

it('修復を中止すれば開かず、通知もしない',async()=>{
  const old=fixture(false);const app=await mount(old);
  await drain(app);
  await app.open(fixture(true,true));
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(true));
  await app.click('repair-abort');
  expect(app.has('repair-dialog')).toBe(false);
  expect(app.store.getState().domain.histories).toEqual(old.histories);
  await drain(app);
  expect(occurrences(app)).toBe(0);
});

it('修復で境の片方を除外した場合、開いた記録にない境は知らせない',async()=>{
  const project=fixture(true);
  const b=leafTile('B',10,0,10,10);
  // Aとの境にはB独自の2点があるまま、反対側の1点だけ体が欠けている。
  const damaged={...project,histories:[project.histories[0]!,history('B',[{
    year:0,features:[b.feature],vertices:b.vertices.filter((_,i)=>i!==1),
  }])]};
  const app=await mount(damaged);
  expect(app.has('repair-dialog')).toBe(true);
  expect(screen.getByTestId('repair-dialog').textContent).not.toContain(noticeText);
  await app.click('repair-apply');
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(false));
  expect(app.store.getState().domain.histories.map(h=>String(h.featureId))).toEqual(['A']);
  await drain(app);
  expect(occurrences(app)).toBe(0);
});

it.each(['数え始める前','数えている途中'] as const)('%sに別のファイルを開いたら、前のファイルの件数は知らせない',async when=>{
  const app=await mount(fixture(true));
  if(when==='数えている途中') await step(app);
  expect(harness.queued).toHaveLength(1);
  const clean=fixture(false);
  await app.open(clean);
  await waitFor(()=>expect(app.store.getState().domain.histories).toEqual(clean.histories));
  expect(harness.started).toBe(2);
  await drain(app);
  expect(occurrences(app)).toBe(0);
});

it('数えている途中に新規作成したら、前のファイルの件数は知らせない',async()=>{
  const app=await mount(fixture(true));
  await step(app);
  expect(harness.queued).toHaveLength(1);
  await app.key('n',{ctrlKey:true,code:'KeyN'});
  await waitFor(()=>expect(app.store.getState().domain.histories).toEqual([]));
  await drain(app);
  expect(occurrences(app)).toBe(0);
  expect(harness.started).toBe(1);
});

it('数えている途中に同じファイルを開き直しても、知らせは1回',async()=>{
  const project=fixture(true);
  const app=await mount(project);
  await step(app);
  await app.open(project);
  expect(harness.started).toBe(2);
  await drain(app);
  expect(app.text('statusbar-result')).toContain(REPAIR_STRINGS.unsharedSeams(1));
  expect(occurrences(app)).toBe(1);
});

it('前のファイルを数えている途中に、別のファイルの修復を中止したら、開いたままの前のファイルの件数を1回知らせる',async()=>{
  const app=await mount(fixture(true));
  await step(app);
  await app.open(fixture(true,true));
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(true));
  await app.click('repair-abort');
  expect(app.has('repair-dialog')).toBe(false);
  await drain(app);
  expect(harness.started).toBe(1);
  expect(occurrences(app)).toBe(1);
});

it.each(['編集した','編集して元に戻した'] as const)('数えている途中に%sときは、開いた時点の件数を1回知らせ、数え直さない',async what=>{
  const opened=fixture(true,false,1000);
  const app=await mount(opened);
  await step(app);
  expect(harness.queued).toHaveLength(1);
  // B の、A と接していない角を引く。
  await app.moveTo(1150);
  await app.click('mode-view');
  act(()=>app.store.getState().setActiveFeature(asFeatureId('B')));
  await app.flush();
  await app.click('tool-edit.vertex');
  const before=app.store.getState().domain;
  await app.drag([20,0],[23,-3]);
  const edited=app.store.getState().domain;
  expect(edited).not.toBe(before);
  if(what==='編集して元に戻した'){
    await app.key('z',{ctrlKey:true,code:'KeyZ'});
    expect(app.store.getState().domain).toBe(before);
  }
  // 状態行の文字は、結果の文と、閉じるボタンの 1 文字。
  const shown=app.text('statusbar-result');
  const result=shown.slice(0,-1),close=shown.slice(-1);
  expect(result).not.toBe('');
  expect(occurrences(app)).toBe(0);
  await drain(app);
  // 編集の結果の文を消さず、その後ろへ続ける。
  expect(app.text('statusbar-result')).toBe(`${result}${SENTENCE_END}${REPAIR_STRINGS.unsharedSeams(1)}${close}`);
  expect(harness.started).toBe(1);
});

it('画面が外れたら、数えるのをやめる',async()=>{
  // 区切りが何度も入る大きさ（隣と角を共有しない四角を 2 段に並べる）。
  const tiles=Array.from({length:34},(_,i)=>leafTile(`T${String(i)}`,-170+(i%17)*10,Math.floor(i/17)*10,10,10));
  const large={...buildEmptyProject(),histories:tiles.map((t,i)=>history(`T${String(i)}`,[{year:0,features:[t.feature],vertices:t.vertices}]))};
  const app=await mount(large);
  expect(app.has('repair-dialog')).toBe(false);
  await step(app);
  await step(app);
  // まだ途中（続きが予約されている）。
  expect(harness.queued).toHaveLength(1);
  cleanup();
  harness.queued.shift()!();
  // 続きを予約しない。
  expect(harness.queued).toHaveLength(0);
});


it.each([false, true])('B324: 不在の直轄領の境を数えず、実在する年だけ数える (%s)', async stays => {
  const d = leafTile('D', -50, 0, 10, 10, 'P');
  const nNear = leafTile('N', -40, 2, 10, 4);
  const nFar = leafTile('N', -35, 2, 10, 4);
  const a = leafTile('A', 40, 0, 10, 10);
  const b = leafTile('B', 50, 0, 10, 10);
  const project: DomainProject = { ...buildEmptyProject(), histories: [
    history('D', [{ year: 200, features: [{ ...d.feature, directDomain: true }], vertices: d.vertices }]),
    history('P', [{ year: 300, features: [aggregate('P')], vertices: [] }]),
    history('N', [
      { year: 200, features: [nFar.feature], vertices: nFar.vertices },
      { year: 250, features: [nNear.feature], vertices: nNear.vertices },
      ...(stays ? [] : [{ year: 300, features: [nFar.feature], vertices: nFar.vertices }]),
    ]),
    history('A', [{ year: 200, features: [a.feature], vertices: a.vertices }]),
    history('B', [{ year: 200, features: [b.feature], vertices: b.vertices }]),
  ] };
  const app = await mount(project);
  expect(app.has('repair-dialog')).toBe(false);
  await drain(app);
  expect(app.text('statusbar-result')).toContain(REPAIR_STRINGS.unsharedSeams(stays ? 2 : 1));
  expect(app.store.getState().domain.histories).toEqual(project.histories);
});
