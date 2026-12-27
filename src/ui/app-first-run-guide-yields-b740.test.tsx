// B740・B599: 右サイドバーに確定前の入力（面・線・点の追加、分割、穴あけの名前などの欄）がある間と、地物を選んでいる
// 間は、最初の案内を表示しない。案内は右サイドバーの列に重なるため、表示したままだと欄や［保存］を隠す。入力が
// 終わり、選択も外れれば再表示する。［閉じる］［今後表示しない］を押した後は表示しない。実際のウィンドウで
// 押せることは`e2e/b740-first-run-guide-yields.spec.ts`で確認する。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { DEFAULT_APP_PREFS } from '../shell/ipc/contract';

import { ADD_STRINGS } from './add/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import { FIRST_RUN_GUIDE, TOOL_LABELS } from './shell/strings';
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

/** 最初の案内を出したまま、1000 年からの面 a がある 1150 年を開く。何も選んでいない。 */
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
  return app;
}

async function select(app: AppBench, id: string | null): Promise<void> {
  act(() => { app.store.getState().setActiveFeature(id === null ? null : fid(id)); });
  await app.flush();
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
    await select(app, null);
    expect(app.has('first-run-guide')).toBe(true);
  });

  it('保存すると新しい地物が選ばれるので出さず、選択を外すとまた出す', async () => {
    const app = await mountWithGuide();
    await toNameForm(app, '面の追加');
    await app.click('add-save');
    expect(app.has('add-name')).toBe(false);
    expect(app.has('first-run-guide')).toBe(false);
    await app.key('Escape');
    expect(app.store.getState().selection.activeFeature).toBeNull();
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

  it('地物を選んでいる間は、未確定の変更が無くても出さない。選択を外すとまた出し、設定は変えない', async () => {
    const app = await mountWithGuide();
    await select(app, 'a');
    expect(app.has('first-run-guide')).toBe(false);
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel), { target: { value: '王国' } });
    });
    await app.flush();
    await app.click('save-button');
    expect(app.has('first-run-guide')).toBe(false);
    await select(app, null);
    expect(app.has('first-run-guide')).toBe(true);
    expect(app.store.getState().appSettings.showFirstRunGuide).toBe(true);
  });
});

describe('B599: Esc で最初の案内を閉じる', () => {
  it('選択を外す → 案内を閉じる → ツールを［✦ 選択］へ戻す、の順に 1 段ずつ進む', async () => {
    const app = await mountWithGuide();
    await app.click('tool-edit.vertex');
    await select(app, 'a');
    await app.key('Escape');
    expect(app.store.getState().selection.activeFeature).toBeNull();
    expect(app.has('first-run-guide')).toBe(true);
    await app.key('Escape');
    expect(app.has('first-run-guide')).toBe(false);
    expect(app.store.getState().activeTool).toBe('edit.vertex');
    await app.key('Escape');
    expect(app.store.getState().activeTool).toBeNull();
    // 今回だけ閉じる。選んで外しても出ない。設定は変えない。
    await select(app, 'a');
    await select(app, null);
    expect(app.has('first-run-guide')).toBe(false);
    expect(app.store.getState().appSettings.showFirstRunGuide).toBe(true);
  });

  it('起動した直後の「閲覧のみ」でも、1 回で閉じる', async () => {
    const app = await mountWithGuide();
    await app.click('mode-view');
    expect(app.store.getState().mode).toBe('view');
    await app.key('Escape');
    expect(app.has('first-run-guide')).toBe(false);
  });

  it('面の追加の途中の Esc は、頂点を捨てる → 案内を閉じる → ツールを終える、の順に進む', async () => {
    const app = await mountWithGuide();
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 110, 5);
    expect(app.text('add-vertex-count')).toBe('1');
    await app.key('Escape');
    expect(app.text('add-vertex-count')).toBe('0');
    expect(app.store.getState().activeTool).toBe('add.area');
    expect(app.has('first-run-guide')).toBe(true);
    await app.key('Escape');
    expect(app.has('first-run-guide')).toBe(false);
    expect(app.store.getState().activeTool).toBe('add.area');
    await app.key('Escape');
    expect(app.store.getState().activeTool).toBeNull();
  });

  it('設定の画面が開いている間の Esc は、その画面だけを閉じる', async () => {
    const app = await mountWithGuide();
    await app.click('menu-tools');
    act(() => { fireEvent.click(document.querySelector('[data-command="tools.settings"]')!); });
    await app.flush();
    expect(app.has('settings-dialog')).toBe(true);
    await app.key('Escape');
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.has('first-run-guide')).toBe(true);
  });
});

describe('B588: 案内に国の描き方がある', () => {
  it('手順の中のボタンの名前は、画面の名前と同じ', async () => {
    const app = await mountWithGuide();
    const draw = FIRST_RUN_GUIDE.steps.find((step) => step.startsWith('国を描く'))!;
    expect(app.text('first-run-guide')).toContain(draw);
    for (const label of [TOOL_LABELS['add.area']!, ADD_STRINGS.completeFace, ADD_STRINGS.save]) expect(draw).toContain(`［${label}］`);
  });
});
