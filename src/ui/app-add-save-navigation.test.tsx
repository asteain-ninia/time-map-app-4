// B446: 実際のAppとU13の段を使い、待ち時間だけ検査が決める。状態行の配線まで見る。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { ProcessSteps } from '../domain/consistency';
import type { DomainProject } from '../domain/persistence';
import { ADD_STRINGS } from './add/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import type { StepRunnerOptions } from './shell/process-progress';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[], queued: [] as (()=>void)[] }));
vi.mock('./state/store', async importActual => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
vi.mock('./shell/process-progress', async importActual => {
  const actual = await importActual<typeof import('./shell/process-progress')>();
  return { ...actual, runProcessSteps: <T,>(steps: ProcessSteps<T>, options: StepRunnerOptions<T>) => {
    let clock=0;
    actual.runProcessSteps(steps, { ...options,
      now: () => { clock += 130; return clock; },
      schedule: run => captured.queued.push(run),
    });
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.queued.length=0; });

it.each(['tool','time'] as const)('B446: Appの保存成功と%sの未実行が状態行で区別される', async kind => {
  const app=await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,buildEmptyProject(), undefined, { waitForCommit: false });
  await app.moveTo(1500);
  await app.click('mode-view');
  await app.click('tool-add.point');
  await app.tap('add-input-layer',10,20);
  await app.click('add-complete');
  act(() => fireEvent.change(screen.getByTestId('add-name'),{target:{value:'新しい点'}}));
  const domain=app.store.getState().domain;
  await app.click('add-save');
  expect(app.has('add-save-busy')).toBe(true);
  expect(app.store.getState().domain).toBe(domain);
  if(kind==='tool') await app.click('tool-edit.select');
  else await app.moveTo(1800);
  expect(app.has('add-draft-discard-confirm')).toBe(true);
  for(let i=0;captured.queued.length>0 && i<100;i++){
    act(()=>captured.queued.shift()!());
    await app.flush();
  }
  expect(captured.queued).toHaveLength(0);
  expect(app.has('add-draft-discard-confirm')).toBe(false);
  expect(app.has('add-save-busy')).toBe(false);
  expect(app.store.getState().domain.histories).toHaveLength(domain.histories.length+1);
  expect(app.store.getState().activeTool).toBe('add.point');
  expect(app.store.getState().currentTime.year).toBe(1500);
  expect(app.text('statusbar-result')).toContain(ADD_STRINGS.saveNavigationNotApplied(kind));
  expect(app.text('statusbar-result')).toContain('地物の追加');
  if(kind==='tool')await app.click('tool-edit.select');
  else await app.moveTo(1800);
  expect(kind==='tool'?app.store.getState().activeTool:app.store.getState().currentTime.year).toBe(kind==='tool'?'edit.select':1800);
});
