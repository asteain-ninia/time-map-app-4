// 第124キュー: 一覧の実配線と保存記録を、複数の操作を組み合わせて見比べる。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { serialize } from '../domain/persistence';
import { LEDGER_STRINGS } from './discovery/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
const originalScroll = Element.prototype.scrollIntoView;
beforeEach(() => { Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); Element.prototype.scrollIntoView = originalScroll; });

const selected = (app: AppBench) => app.text('app-active-feature');
const state = (app: AppBench) => app.store.getState().domain;
const currentRows = () => screen.queryAllByTestId(/^ledger-row-/).map(e => e.dataset.testid!.slice(11)).sort();


for (const reverse of [false,true]) it('B1035: 選択の親が絞り込み外でも印を表示し、年の改名で消す '+reverse,async()=>{
 const t=leafTile('east',0,0,12,10,'p'),w=leafTile('west',12,0,12,10,'p',[t]);
 const h=[history('p',[{year:1000,features:[withName(aggregate('p'),'国')],vertices:[]},{year:1200,features:[withName(aggregate('p'),'東国')],vertices:[]}]),history('east',[{year:1000,features:[withName(t.feature,'東州')],vertices:t.vertices}]),history('west',[{year:1000,features:[withName(w.feature,'西州')],vertices:w.vertices}])];
 if(reverse)h.reverse();
 const app=await mountApp(latestStore,{...buildEmptyProject(),histories:h});await app.moveTo(1100);await app.click('mode-view');await app.click('sidebar-tab-list');await app.click('list-shape-tree');await app.click('feature-list-item-p');
 const before=serialize(state(app));const input=screen.getByTestId('unified-list-filter');act(()=>fireEvent.change(input,{target:{value:'東'}}));await app.flush();
 expect(currentRows()).toEqual(['east','p']);expect(selected(app)).toBe('p');
 expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(1,3));
 expect(app.has('ledger-outside-filter-p')).toBe(true);expect(app.has('ledger-outside-filter-east')).toBe(false);expect(app.has('unified-list-selection-outside-filter')).toBe(true);
 await app.moveTo(1200);expect(selected(app)).toBe('p');expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(2,3));
 expect(app.has('ledger-outside-filter-p')).toBe(false);expect(app.has('unified-list-selection-outside-filter')).toBe(false);
 await app.moveTo(1100);expect(app.has('ledger-outside-filter-p')).toBe(true);
 await app.click('feature-list-item-east');expect(app.has('ledger-outside-filter-p')).toBe(false);expect(app.has('unified-list-selection-outside-filter')).toBe(false);
 await app.click('feature-list-item-p');await app.click('list-shape-flat');expect(app.has('ledger-outside-filter-p')).toBe(true);
 act(()=>fireEvent.change(input,{target:{value:''}}));await app.flush();expect(app.has('ledger-outside-filter-p')).toBe(false);
 expect(serialize(state(app))).toEqual(before);
});
