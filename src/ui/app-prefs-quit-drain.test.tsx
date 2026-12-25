// 終了要求の前にアプリ全体設定を書き換え、IPC 応答だけを遅らせる。
import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import type { DomainProject } from '../domain/persistence';
import { DEFAULT_APP_PREFS, type AppPrefs, type AppPrefsWriteResult } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[], close: null as null | (() => Promise<boolean>) }));
vi.mock('./state/store', async load => {
  const actual = await load<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  captured.stores.length = 0;
  captured.close = null;
});

async function mount() {
  let disk: AppPrefs = { ...DEFAULT_APP_PREFS, showFirstRunGuide: true };
  const waiting: (() => void)[] = [];
  const writes: Partial<AppPrefs>[] = [];
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    buildEmptyProject(),
    (bench) => {
      Object.assign(bench.api, {
        readAppPrefs: async () => disk,
        writeAppPrefs: (patch: Partial<AppPrefs>) => {
          writes.push(patch);
          return new Promise<AppPrefsWriteResult>(resolve => {
            waiting.push(() => {
              disk = { ...disk, ...patch };
              resolve({ ok: true, prefs: disk });
            });
          });
        },
        onCloseRequest: (run: () => Promise<boolean>) => {
          captured.close = run;
          return () => {};
        },
      });
    },
  );
  const answer = async () => {
    await act(async () => waiting.shift()!());
    await app.flush();
  };
  const close = async () => {
    let verdict: boolean | undefined;
    act(() => { void captured.close!().then(v => { verdict = v; }); });
    await app.flush();
    return () => verdict;
  };
  return { app, writes, disk: () => disk, answer, close };
}

it('今後表示しないは終了許可より前に主へ送られる（実際の終了は主の待機で扱う）', async () => {
  const b = await mount();
  expect(screen.getByTestId('first-run-guide')).toBeInTheDocument();
  await b.app.click('first-run-guide-dismiss');
  expect(b.app.has('first-run-guide')).toBe(false);
  expect(b.writes).toEqual([{ showFirstRunGuide: false }]);
  expect(b.disk().showFirstRunGuide).toBe(true);
  expect(b.app.store.getState().projectDirty).toBe(false);
  const verdict = await b.close();
  // 許可から後の実際の終了は、主側の受領済み書き込みの待機が扱う。
  expect(verdict()).toBe(true);
  expect(b.disk().showFirstRunGuide).toBe(true);
  await b.answer();
  expect(b.disk().showFirstRunGuide).toBe(false);
  expect(verdict()).toBe(true);
});

it('先の応答待ちでまだIPCに渡していない次の設定を終了許可より前に送る', async () => {
  const b = await mount();
  act(() => b.app.store.getState().updateAppSetting('snapDistancePx', 33));
  await b.app.flush();
  expect(b.writes).toEqual([{ snapDistancePx: 33 }]);
  await b.app.click('first-run-guide-dismiss');
  expect(b.app.store.getState().appSettings.showFirstRunGuide).toBe(false);
  expect(b.writes).toHaveLength(1);
  const verdict = await b.close();
  expect(verdict()).toBe(true);
  // 旧版は受領済みの一件目しか主に残さず、二件目をレンダラーごと失う。
  expect(b.writes).toEqual([{ snapDistancePx: 33 }, { showFirstRunGuide: false }]);
  await b.answer();
  expect(b.disk().snapDistancePx).toBe(33);
  expect(b.disk().showFirstRunGuide).toBe(true);
  expect(b.writes).toEqual([{ snapDistancePx: 33 }, { showFirstRunGuide: false }]);
  await b.answer();
  expect(b.disk().showFirstRunGuide).toBe(false);
  expect(verdict()).toBe(true);
});
