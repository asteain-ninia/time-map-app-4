// B652: 作業リストの表示名が、作成したときの式と食い違わない。
// 既定の式を選択したまま式の欄を書き換えて作成したら、既定の名前でなく式そのものを表示名にする。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import type { SaveRequest } from '../shell/ipc/contract';
import { BUNDLE_PRESETS } from './discovery/bundle';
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

beforeEach(() => {
  written = [];
  // 作業リストの行への移動が呼ぶ（jsdom には無い）。
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NAMES = ['北の国', '南の国', '東付近の領域01'] as const;

async function mount(): Promise<AppBench> {
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: NAMES.map((name, i) => {
      const tile = leafTile(`f${i}`, i * 15, 0, 10, 10);
      return history(`f${i}`, [{ year: 1000, features: [withName(tile.feature, name)], vertices: tile.vertices }]);
    }),
  };
  const save = async (request: SaveRequest): Promise<{ ok: true; path: string }> => {
    written.push(request);
    return { ok: true, path: '/tmp/bench.gimoza' };
  };
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    project,
    (bench) => {
      Object.assign(bench.api, { save, saveAs: save });
    },
  );
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}

async function typeExpression(app: AppBench, value: string): Promise<void> {
  act(() => {
    fireEvent.change(screen.getByTestId('bundle-expression'), { target: { value } });
  });
  await app.flush();
}
const selectedPreset = () => {
  const id = (screen.getByTestId('bundle-preset') as HTMLSelectElement).value;
  return BUNDLE_PRESETS.find((p) => p.id === id)!;
};
const memberNames = (app: AppBench): readonly string[] =>
  (app.store.getState().ledger.bundle?.members ?? []).map((m) => m.baselineName);
async function savedBundle(app: AppBench) {
  await app.key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  await app.flush();
  const bundles = written.at(-1)?.manifest.bundles ?? [];
  expect(bundles).toHaveLength(1);
  const { label, presetId, expression } = bundles[0]!;
  return { label, presetId, expression };
}

describe('B652: 作業リストの表示名', () => {
  it('既定の式を書き換えて作成したら、表示名と保存ファイルの名前は式そのものになり、既定の id を持たない', async () => {
    const app = await mount();
    const preset = selectedPreset();
    await typeExpression(app, 'の国$');
    await app.click('bundle-make');
    expect(memberNames(app)).toEqual(['北の国', '南の国']);
    expect(app.text('bundle-label')).toBe('の国$');
    expect(screen.getByTestId('bundle-label').getAttribute('title')).toBe('の国$');
    expect(app.text('bundle-label')).not.toBe(preset.label);
    expect(await savedBundle(app)).toEqual({ label: 'の国$', presetId: null, expression: 'の国$' });
  });

  it('既定の式のまま作成したら、既定の名前と id のまま', async () => {
    const app = await mount();
    const preset = selectedPreset();
    await app.click('bundle-make');
    expect(memberNames(app)).toEqual(['東付近の領域01']);
    expect(app.text('bundle-label')).toBe(preset.label);
    expect(await savedBundle(app)).toEqual({ label: preset.label, presetId: preset.id, expression: preset.expression });
  });

  it('式でない既定は、既定の名前と id のまま', async () => {
    const app = await mount();
    act(() => {
      fireEvent.change(screen.getByTestId('bundle-preset'), { target: { value: 'no-kind-label' } });
    });
    await app.flush();
    const preset = selectedPreset();
    expect(preset.id).toBe('no-kind-label');
    await app.click('bundle-make');
    expect(app.text('bundle-label')).toBe(preset.label);
    expect(app.store.getState().ledger.bundle?.presetId).toBe('no-kind-label');
  });
});
