// @vitest-environment jsdom
// B589: 深さ 0 の追加結果を、選択を外した時点の描画判定と照合する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      harness.stores.push(store);
      return store;
    },
  };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});


import {featuresAt} from './live-lookup';
import {timePointYear as Y} from '../domain/time/time-point';
import {computeCommittedFeatures} from './map/committed-features';
const text='選択を外すと下位領域は見えなくなります。地図の上にある「深さ」を 1 にすると常に表示されます。';
async function draw(app:AppBench,parent:string,pts:readonly (readonly[number,number])[],keepNew=true){
 await app.click('tool-add.area');for(const [x,y] of pts)await app.tap('add-input-layer',x,y);await app.click('add-complete');
 act(()=>{fireEvent.change(screen.getByTestId('add-name'),{target:{value:'新州'}});fireEvent.change(screen.getByTestId('add-parent'),{target:{value:parent}});});await app.flush();await app.click('add-save');
 for(let j=0;j<4&&app.has('conflict-dialog');j++){
 const inputs=[...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')];
 for(const name of new Set(inputs.map(i=>i.name))){const choice=inputs.find(i=>i.name===name&&!!i.closest('label')?.textContent?.includes('新州')===keepNew)!;expect(choice).toBeDefined();act(()=>fireEvent.click(choice));}
 await app.flush();await app.click('conflict-apply');await app.flush();}
 expect(app.has('conflict-dialog')).toBe(false);
 return featuresAt(app.store.getState().domain,Y(1150)).find(f=>f.attributes.name==='新州');
}
function world(){
 const p=leafTile('P',-30,-15,40,30),q=leafTile('C',30,-15,20,20,'Q');
 return {...buildEmptyProject(),histories:[history('P',[{year:1000,features:[withName(p.feature,'国P')],vertices:p.vertices}]),history('Q',[{year:1000,features:[withName(aggregate('Q'),'国Q')],vertices:[]}]),history('C',[{year:1000,features:[withName(q.feature,'州C')],vertices:q.vertices}])]};
}
for(const mode of ['hidden','depth','focus','top'] as const)it('B589 direct '+mode,async()=>{
 const app=await mountApp(()=>harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,world());await app.moveTo(1150);await app.click('mode-view');
 if(mode==='depth')act(()=>app.store.getState().setGlobalDepth(1));
 if(mode==='focus')act(()=>app.store.getState().setDisplayFocus({originId:fid('P'),depth:1,emphasize:false}));
 await app.flush();
 const added=await draw(app,mode==='top'?'':'P',mode==='top'?[[60,0],[72,0],[72,10],[60,10]]:[[-25,-10],[-12,-10],[-12,0],[-25,0]]);
 expect(added).toBeDefined();const s=app.store.getState();expect(s.selection.activeFeature).toBe(added!.id);
 expect(app.text('statusbar-result').includes(text)).toBe(mode==='hidden');
 const visibleAfter=computeCommittedFeatures(s.domain,s.currentTime,null,s.displayControl,s.filter).some(f=>f.id===added!.id);
 expect(visibleAfter).toBe(mode!=='hidden');expect(s.displayControl.globalDepth).toBe(mode==='depth'?1:0);
 act(()=>app.store.getState().setActiveFeature(null));await app.flush();
 if(mode==='hidden'){act(()=>app.store.getState().setGlobalDepth(1));await app.flush();const t=app.store.getState();expect(computeCommittedFeatures(t.domain,t.currentTime,null,t.displayControl,t.filter).some(f=>f.id===added!.id)).toBe(true);}
});

function nestedWorld(){
 const c=leafTile('C',-30,-15,40,30,'P'),other=leafTile('B',30,-15,20,20,'P');
 return {...buildEmptyProject(),histories:[
  history('P',[{year:1000,features:[withName(aggregate('P'),'国P')],vertices:[]}]),
  history('C',[{year:1000,features:[withName(c.feature,'州C')],vertices:c.vertices}]),
  history('B',[{year:1000,features:[withName(other.feature,'州B')],vertices:other.vertices}]),
 ]};
}
for(const mode of ['conflict-new','conflict-gone','nested'] as const)it('B589 '+mode,async()=>{
 const app=await mountApp(()=>harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,nestedWorld());await app.moveTo(1150);await app.click('mode-view');
 const added=await draw(app,mode==='nested'?'C':'P',[[-25,-10],[-12,-10],[-12,0],[-25,0]],mode!=='conflict-gone');
 const s=app.store.getState();expect(s.displayControl.globalDepth).toBe(0);
 if(mode==='conflict-gone'){expect(added).toBeUndefined();expect(app.text('statusbar-result')).not.toContain('選択を外すと下位領域は見えなくなります。');return;}
 expect(added).toBeDefined();expect(computeCommittedFeatures(s.domain,s.currentTime,null,s.displayControl,s.filter).some(f=>f.id===added!.id)).toBe(false);
 if(mode==='nested'){expect(app.text('statusbar-result')).toContain(text.replace('深さ」を 1','深さ」を 2'));}
 else {expect(app.text('statusbar-result')).toContain(text);expect(app.text('statusbar-result')).toContain('重なりを解消しました');}
});

it('B589 深さ 1 でさらに下の階層へ描いたときも、必要な深さを知らせる', async () => {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, nestedWorld());
  await app.moveTo(1150);
  await app.click('mode-view');
  act(() => app.store.getState().setGlobalDepth(1));
  await app.flush();
  const added = await draw(app, 'C', [[-25, -10], [-12, -10], [-12, 0], [-25, 0]]);
  const s = app.store.getState();
  expect(computeCommittedFeatures(s.domain, s.currentTime, null, s.displayControl, s.filter).some((f) => f.id === added!.id)).toBe(false);
  expect(app.text('statusbar-result')).toContain(text.replace('深さ」を 1', '深さ」を 2'));
});
