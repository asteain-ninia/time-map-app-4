// 第248 B1185・B1186: 一覧で選んだ歴史の錨と、作成/削除/取り消しで実際に編集する錨。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function setup(years: readonly number[]): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [history('a', years.map(year => ({ year, features: [a.feature], vertices: a.vertices })))],
  });
  await app.moveTo(years[0]!);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  return app;
}
function selected(id: string): void {
  expect(screen.getByTestId(`anchor-row-${id}`)).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByTestId(`anchor-interval-start-${id}-year`)).toBeInTheDocument();
}
function entries(app: AppBench) {
  return app.store.getState().domain.histories.find(h => h.featureId === fid('a'))!.series.entries;
}

describe('B1185: 作った歴史の錨を編集対象にする', () => {
  it.each(['button','keyboard','ledger','rail'] as const)('%s: 移動だけでは印を移さず、錨を作ると移す', async way => {
    const app = await setup([1000]);
    const old = entries(app)[0]!.anchor.id;
    await app.click(`anchor-row-${old}`);
    selected(old);
    await app.moveTo(1500);
    selected(old); // B538: 移動だけで明示選択は変えない。
    if (way === 'button') await app.click('create-anchor-here');
    else if (way === 'keyboard') await app.key('k', {ctrlKey:true,code:'KeyK'});
    else if (way === 'ledger') {
      act(()=>fireEvent.contextMenu(screen.getByTestId('ledger-row-a')));
      const item=screen.getAllByTestId('context-menu-item').find(e=>e.textContent===CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere)!;
      act(()=>fireEvent.click(item));
      await app.flush();
    } else {
      await app.moveTo(1300);
      selected(old);
      const view=readRailObservation()!.getRailView();
      const px=(1500.5-view.minYear)/(view.maxYear-view.minYear)*view.pixelLength;
      act(()=>fireEvent.contextMenu(screen.getByTestId('anchor-lane'),{clientX:px}));
      act(()=>fireEvent.click(screen.getByTestId('context-menu').querySelector('[data-rail-item="createAnchorHere"]')!));
      await app.flush();
    }
    expect(entries(app)).toHaveLength(2);
    const added = entries(app)[1]!;
    expect(added.start).toEqual(timePointYear(1500));
    expect(added).toBeDefined();
    selected(added.anchor.id);
    expect(screen.getByTestId(`anchor-edit-open-${added.anchor.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`anchor-edit-open-${old}`)).not.toBeInTheDocument();
    // 印だけでなく実際の書き込み先も。古い1000年の開始を変えず、新しい錨を1450年へ動かす。
    const start=screen.getByTestId(`anchor-interval-start-${added.anchor.id}-year`);
    act(()=>fireEvent.change(start,{target:{value:'1450'}}));
    await app.click('save-button');
    expect(entries(app).map(e=>[e.anchor.id,e.start.year])).toEqual([[old,1000],[added.anchor.id,1450]]);
  });
});

it('B1186: 選んだ錨を消して別の年へ移り、Undoで戻っても昔の選択を復活させない', async () => {
  const app = await setup([1000,1500]);
  const [old,removed] = entries(app).map(e => e.anchor.id);
  await app.click(`anchor-row-${removed}`);
  selected(removed!);
  await app.click(`anchor-interval-delete-${removed}`);
  await app.click('anchor-delete-impact-confirm');
  expect(entries(app)).toHaveLength(1);
  selected(old!);
  await app.moveTo(1000);
  await app.key('z', {ctrlKey:true,code:'KeyZ'});
  expect(entries(app)).toHaveLength(2);
  expect(app.store.getState().currentTime).toEqual(timePointYear(1000));
  selected(old!);
  expect(screen.getByTestId(`anchor-edit-open-${old}`)).toBeInTheDocument();
});

it('B1186: 戻した錨が現在の年に効くなら通常の実効錨として選ばれる',async()=>{
  const app=await setup([1000,1500]);
  const removed=entries(app)[1]!.anchor.id;
  await app.click(`anchor-row-${removed}`);
  await app.click(`anchor-interval-delete-${removed}`);
  await app.click('anchor-delete-impact-confirm');
  await app.moveTo(1600);
  await app.key('z',{ctrlKey:true,code:'KeyZ'});
  expect(app.store.getState().currentTime).toEqual(timePointYear(1600));
  selected(removed);
});

it('B1185: 現在年の名前を保存して新しい錨を作った場合も、入力確認を挟まずその錨を選ぶ',async()=>{
  const app=await setup([1000]);
  const old=entries(app)[0]!.anchor.id;
  await app.click(`anchor-row-${old}`);
  await app.moveTo(1500);
  selected(old);
  act(()=>fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel),{target:{value:'新しい名'}}));
  await app.click('save-button');
  expect(app.has('draft-discard-confirm')).toBe(false);
  expect(entries(app)).toHaveLength(2);
  expect(entries(app)[1]!.start).toEqual(timePointYear(1500));
  selected(entries(app)[1]!.anchor.id);
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('新しい名');
});

it.each(['create','save'] as const)('B1185/B591: 明示的に行を選んでいない%sは作成後の年移動にも追従する',async way=>{
  const app=await setup([1000,2000]);
  await app.moveTo(1500);
  if (way==='create') await app.click('create-anchor-here');
  else {
    act(()=>fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel),{target:{value:'変更した名'}}));
    await app.click('save-button');
  }
  expect(entries(app).map(e=>e.start.year)).toEqual([1000,1500,2000]);
  selected(entries(app)[1]!.anchor.id);
  await app.moveTo(2100);
  selected(entries(app)[2]!.anchor.id);
});
