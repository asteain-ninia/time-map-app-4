// B65: 道具の単一キー（設計書 §I.2）。V・N・L・P・R・K・D・H・J で道具を選ぶ。Shift+F（面）と U
// （測る）は既にある。単一キーは U と同じく地図にフォーカスがあるときだけ効き、読み取り専用のときは
// 理由を表示して拒否する。同じ道具のキーをもう一度押しても解除されない（解除するには V で選択へ
// 戻るか、道具のボタンをもう一度押す）。

import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { eachInOwnSeries, history, leafTile } from '../domain/deletion/fixtures';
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

const TOOL_KEYS = [
  ['n', TOOL_ID.EditVertex],
  ['l', TOOL_ID.AddLine],
  ['p', TOOL_ID.AddPoint],
  ['r', TOOL_ID.EditRing],
  ['k', TOOL_ID.EditKnife],
  ['d', TOOL_ID.EditDrill],
  ['h', TOOL_ID.EditReparent],
  ['j', TOOL_ID.EditMerge],
  ['v', TOOL_ID.EditSelect],
] as const;

describe('B65: 道具の単一キー', () => {
  it('鍵を開けていれば、単一キーでそれぞれの道具を構える。同じキーをもう一度押しても外れない', async () => {
    const app = await mount(world());
    await app.click('mode-view');
    for (const [key, tool] of TOOL_KEYS) {
      await app.key(key);
      expect.soft(app.store.getState().activeTool, key).toBe(tool);
    }
    await app.key('n');
    await app.key('n');
    expect(app.store.getState().activeTool).toBe(TOOL_ID.EditVertex);
  });

  it('読むだけのときは、単一キーは理由を出して断り、道具を変えない', async () => {
    const app = await mount(world());
    const toolBefore = app.store.getState().activeTool;
    await app.key('n');
    expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.viewOnlyRefusal);
    expect(app.store.getState().activeTool).toBe(toolBefore);
  });
});
