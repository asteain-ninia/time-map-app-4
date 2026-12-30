// B1059: 表示の位置を戻す操作とアプリ全体設定への書き込みを実配線で確かめる。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import type { DomainProject } from '../domain/persistence/index';
import { mergeAppPrefs } from '../shell/io/app-prefs';
import { DEFAULT_APP_PREFS, type AppPrefs, type AppPrefsWriteResult } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  captured.stores.length = 0;
});

it.each([false, true])('B1059: 仕切りを既定に戻す IPC と画面・記録が一致する（書込失敗=%s）', async (fail) => {
  const initial = { ...DEFAULT_APP_PREFS, showFirstRunGuide: false, sidebarListHeight: 320, renderFps: 30 };
  let disk: AppPrefs = initial;
  const writes: Partial<AppPrefs>[] = [];
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    buildEmptyProject(),
    (bench) => {
      Object.assign(bench.api, {
        readAppPrefs: async () => disk,
        writeAppPrefs: async (patch: Partial<AppPrefs>): Promise<AppPrefsWriteResult> => {
          writes.push(patch);
          if (fail) return { ok: false, prefs: disk, message: '書き込み失敗' };
          disk = mergeAppPrefs(disk, patch);
          return { ok: true, prefs: disk };
        },
      });
    },
  );
  const list = screen.getByTestId('sidebar-panel-list');
  const splitter = screen.getByTestId('sidebar-splitter');
  const domain = app.store.getState().domain;
  expect(list.style.flex).toBe('0 1 320px');
  act(() => fireEvent.doubleClick(splitter));
  await app.flush();
  expect(writes).toEqual([{ sidebarListHeight: null }]);
  expect(disk).toEqual({ ...initial, sidebarListHeight: fail ? 320 : null });
  expect(list.style.flex).toBe(fail ? '0 1 320px' : '');
  expect(app.store.getState().appSettings.sidebarListHeight).toBe(fail ? 320 : null);
  if (!fail) {
    act(() => fireEvent.keyDown(splitter, { key: 'Enter' }));
    await app.flush();
    expect(writes).toEqual([{ sidebarListHeight: null }]);
  }
  expect(app.store.getState().domain).toBe(domain);
  expect(app.store.getState().projectDirty).toBe(false);
});
