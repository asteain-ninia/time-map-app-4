// B740: 右サイドバーに、確定の前の入力（面・線・点の追加、分割、穴あけの名前などの欄）か、選んだ地物の未確定の変更が
// ある間は、最初の案内を出さない。案内は右サイドバーの列に重なるので、出したままだと［保存］を隠す。入力が終われば
// また出す。［閉じる］［今後表示しない］を押した後は出さない。実際の窓で押せることは
// `e2e/b740-first-run-guide-yields.spec.ts` が確かめる。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { DEFAULT_APP_PREFS } from '../shell/ipc/contract';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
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

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TOOLS = {
  面の追加: { button: 'tool-add.area', layer: 'add-input-layer', points: [[110, 5], [130, 5], [120, 25]], steps: ['add-complete'] },
  線の追加: { button: 'tool-add.line', layer: 'add-input-layer', points: [[110, 5], [130, 5]], steps: ['add-complete'] },
  点の追加: { button: 'tool-add.point', layer: 'add-input-layer', points: [[110, 5]], steps: ['add-complete'] },
  分割: { button: 'tool-edit.knife', layer: 'knife-input-layer', points: [[5, 35], [20, 45], [20, -5]], steps: ['knife-confirm-cut', 'knife-confirm-inheritor'] },
  穴あけ: { button: 'tool-edit.drill', layer: 'drill-input-layer', points: [[5, 35], [10, 10], [20, 10], [15, 20]], steps: ['drill-confirm'] },
} as const;
type ToolName = keyof typeof TOOLS;

/** 最初の案内を出したまま、1000 年からの面 a を選ぶ。 */
async function mountWithGuide(): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 40, 40);
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    {
      ...buildEmptyProject(),
      histories: [history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])],
    },
    (bench) => {
      Object.assign(bench.api, { readAppPrefs: async () => ({ ...DEFAULT_APP_PREFS, showFirstRunGuide: true }) });
    },
  );
  await app.moveTo(1150);
  await app.click('mode-view');
  act(() => { app.store.getState().setActiveFeature(fid('a')); });
  await app.flush();
  return app;
}

async function toNameForm(app: AppBench, name: ToolName): Promise<void> {
  const tool = TOOLS[name];
  await app.click(tool.button);
  for (const [lon, lat] of tool.points) await app.tap(tool.layer, lon, lat);
  for (const step of tool.steps) {
    await screen.findByTestId(step);
    await app.click(step);
  }
  await screen.findByTestId('add-name');
}

describe('B740: 右サイドバーで入力している間は、最初の案内を出さない', () => {
  it.each(Object.keys(TOOLS) as ToolName[])('%s: 名前の欄が出ている間は出さず、やめるとまた出す', async (name) => {
    const app = await mountWithGuide();
    expect(app.has('first-run-guide')).toBe(true);
    await toNameForm(app, name);
    expect(app.has('first-run-guide')).toBe(false);
    await app.click('add-form-cancel');
    expect(app.has('add-name')).toBe(false);
    expect(app.has('first-run-guide')).toBe(true);
  });

  it('保存して欄が無くなると、また出す', async () => {
    const app = await mountWithGuide();
    await toNameForm(app, '面の追加');
    await app.click('add-save');
    expect(app.has('add-name')).toBe(false);
    expect(app.has('first-run-guide')).toBe(true);
  });

  it('［閉じる］を押した後は、欄が無くなっても出さない', async () => {
    const app = await mountWithGuide();
    await app.click('first-run-guide-close');
    await toNameForm(app, '面の追加');
    await app.click('add-form-cancel');
    expect(app.has('first-run-guide')).toBe(false);
    expect(app.store.getState().appSettings.showFirstRunGuide).toBe(true);
  });

  it('選んだ地物に未確定の変更がある間は出さず、保存するとまた出す', async () => {
    const app = await mountWithGuide();
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel), { target: { value: '王国' } });
    });
    await app.flush();
    expect(app.has('first-run-guide')).toBe(false);
    await app.click('save-button');
    expect(app.has('first-run-guide')).toBe(true);
  });
});
