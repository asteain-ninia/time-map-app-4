// B601: 保存ファイルから読み込んだ作業リストを終了して保存したら、保存ファイルにも残らず、開き直しても出ない。
// どの保存の入口でも同じ。

import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import type { SaveRequest } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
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

let written: SaveRequest[] = [];
let autoSaveTick: () => void = () => {};

beforeEach(() => {
  written = [];
  // 作業リストの行への移動が呼ぶ（jsdom には無い）。
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const press = (app: AppBench, k: string, shiftKey = false): Promise<void> =>
  app.key(k, { ctrlKey: true, shiftKey, code: `Key${k.toUpperCase()}` });

/** 作業リストを 1 つ持つファイルを開く。 */
async function openWithBundle(): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10);
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: [history('a', [{ year: 0, features: [withName(a.feature, 'エー')], vertices: a.vertices }])],
    bundles: [
      {
        presetId: null,
        label: '^エー$',
        kind: 'expression',
        expression: '^エー$',
        cursor: 0,
        createdAt: '2026-09-05T00:00:00.000Z',
        members: [{ featureId: 'a', baselineName: 'エー', baselineKindLabel: '' }],
      },
    ],
  };
  const save = async (request: SaveRequest): Promise<{ ok: true; path: string }> => {
    written.push(request);
    return { ok: true, path: '/tmp/bench.gimoza' };
  };
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    project,
    (bench) => {
      Object.assign(bench.api, {
        save,
        saveAs: save,
        onAutoSaveTick: (run: () => void) => {
          autoSaveTick = run;
          return () => {};
        },
      });
    },
  );
  await app.click('mode-view');
  expect(app.has('bundle-clear')).toBe(true);
  return app;
}

/** 最後に書いた中身を、そのまま開き直す。 */
async function reopen(app: AppBench): Promise<void> {
  const file = written.at(-1)!;
  app.api.next = async () => ({ ...file, ok: true, path: '/tmp/bench.gimoza' });
  await press(app, 'o');
}

describe('B601: 終了した作業リストは保存ファイルに残らない', () => {
  it.each([
    ['上書き保存', (app: AppBench) => press(app, 's')],
    ['名前を付けて保存', (app: AppBench) => press(app, 's', true)],
    [
      '自動保存',
      async (app: AppBench) => {
        act(() => autoSaveTick());
        await app.flush();
      },
    ],
  ] as const)('%s', async (_name, save) => {
    const app = await openWithBundle();
    // 保存先を確かめ終えた状態にする（上書き保存と自動保存は、それまで書かない）。終了する前は節を書く。
    await press(app, 's', true);
    expect(written).toHaveLength(1);
    expect(written[0]!.manifest.bundles).toHaveLength(1);

    await app.click('bundle-clear');
    expect(app.has('app-identity-dirty')).toBe(true);
    await save(app);
    expect(written).toHaveLength(2);
    expect(written[1]!.manifest).not.toHaveProperty('bundles');
    expect(app.has('app-identity-dirty')).toBe(false);

    await reopen(app);
    expect(screen.queryByTestId('bundle-clear')).toBeNull();
  });

  it('終了していない作業リストは、保存して開き直しても残る', async () => {
    const app = await openWithBundle();
    await press(app, 's', true);
    await reopen(app);
    expect(app.has('bundle-clear')).toBe(true);
    expect(app.has('app-identity-dirty')).toBe(false);
  });

  it('作業リストのあるファイルの後に、無いファイルを開いて保存しても、前の作業リストは書かない', async () => {
    const app = await openWithBundle();
    await app.open(buildEmptyProject());
    expect(app.has('bundle-clear')).toBe(false);
    await press(app, 's', true);
    expect(written.at(-1)!.manifest).not.toHaveProperty('bundles');
  });
});
