// B407 の残り: 閲覧専用のとき、Delete・F2・Shift+F が理由を表示せずに無視されないこと。元に戻す
// （Ctrl+Z）・この年に歴史の錨を作成（Ctrl+K）は理由を表示していたが、この 3 つはコマンドの所有元が
// 拒否時の通知先（onRefused）を公開していなかったため、何も表示されなかった。

import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { eachInOwnSeries, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { STATUS_STRINGS } from './shell/strings';
import { TOOL_ID } from './shell/tools';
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
});

const CAL = getCalendar('gregorian');

function world(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: eachInOwnSeries(
      [history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])],
      CAL,
    ),
  };
}

const mount = (project: DomainProject): Promise<AppBench> =>
  mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);

describe('B407 の残り: 読むだけのときの編集の打鍵', () => {
  it('Delete・F2・Shift+F はどれも読むだけの理由を出し、記録も道具も変えない', async () => {
    const app = await mount(world());
    await app.moveTo(1000);
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    const before = app.store.getState().domain;
    const toolBefore = app.store.getState().activeTool;

    for (const [key, init] of [
      ['Delete', {}],
      ['F2', {}],
      ['F', { shiftKey: true }],
    ] as const) {
      await app.key(key, init);
      expect.soft(app.text('statusbar-result'), key).toContain(STATUS_STRINGS.viewOnlyRefusal);
      expect.soft(app.store.getState().domain, key).toBe(before);
      expect.soft(app.store.getState().activeTool, key).toBe(toolBefore);
      // 次の打鍵が本当に文を出したか分かるよう、結果を閉じてから次へ進む。
      if (app.has('statusbar-result-dismiss')) await app.click('statusbar-result-dismiss');
    }
    expect(app.store.getState().activeTool).not.toBe(TOOL_ID.AddArea);
  });

  it('戻す物・やり直す物が無い Ctrl+Z・Ctrl+Y は、鍵を開ける案内をしない', async () => {
    const app = await mount(world());
    await app.key('z', { ctrlKey: true });
    expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.undoNothing);
    expect(app.text('statusbar-result')).not.toContain(STATUS_STRINGS.historyViewOnly);
    await app.key('y', { ctrlKey: true });
    expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.redoNothing);
    expect(app.text('statusbar-result')).not.toContain(STATUS_STRINGS.historyViewOnly);
  });

  it('鍵を開けたら、読むだけの断りの文は残らない', async () => {
    const app = await mount(world());
    await app.moveTo(1000);
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    await app.key('Delete');
    expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.viewOnlyRefusal);
    await app.click('mode-view');
    expect(app.text('statusbar-result')).not.toContain(STATUS_STRINGS.viewOnlyRefusal);
    expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.noResult);
  });

  it('鍵を開けていて対象が無い Delete は、読むだけの文を出さない', async () => {
    const app = await mount(world());
    await app.moveTo(1000);
    await app.click('mode-view');
    await app.key('Delete');
    expect(app.text('statusbar-result')).not.toContain(STATUS_STRINGS.viewOnlyRefusal);
  });
});
