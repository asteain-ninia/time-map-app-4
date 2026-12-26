// @vitest-environment jsdom
// B415: 面の追加・分割・穴あけで名前の入力をやめたら、右サイドバーで入力していた欄へフォーカスを戻す。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      harness.stores.push(store);
      return store;
    },
  };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const DRAFT = '編集中';
const kindField = () => screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel);

const TOOLS = {
  面の追加: { button: 'tool-add.area', layer: 'add-input-layer', points: [[110, 5], [130, 5], [120, 25]], steps: ['add-complete'], discard: 'add-draft-discard-yes' },
  分割: { button: 'tool-edit.knife', layer: 'knife-input-layer', points: [[5, 35], [20, 45], [20, -5]], steps: ['knife-confirm-cut', 'knife-confirm-inheritor'], discard: 'knife-draft-discard-yes' },
  穴あけ: { button: 'tool-edit.drill', layer: 'drill-input-layer', points: [[5, 35], [10, 10], [20, 10], [15, 20]], steps: ['drill-confirm'], discard: 'drill-draft-discard-yes' },
} as const;
type ToolName = keyof typeof TOOLS;
const NAMES = Object.keys(TOOLS) as ToolName[];

/** a を選んで形を描き、`typed` なら右サイドバーの種別を入力してから、形を確定して名前の入力へ進む。 */
async function toNameForm(typed: boolean, name: ToolName = '面の追加'): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 40, 40);
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])],
  });
  await app.moveTo(1150);
  await app.click('mode-view');
  act(() => { app.store.getState().setActiveFeature(fid('a')); });
  await app.flush();
  const tool = TOOLS[name];
  await app.click(tool.button);
  for (const [lon, lat] of tool.points) await app.tap(tool.layer, lon, lat);
  act(() => { kindField().focus(); });
  if (typed) act(() => { fireEvent.change(kindField(), { target: { value: DRAFT } }); });
  await app.flush();
  for (const step of tool.steps) {
    // ボタンを押すと、フォーカスは欄から外れる。
    const button = await screen.findByTestId(step);
    act(() => { button.focus(); });
    await app.click(step);
  }
  expect(await screen.findByTestId('add-name')).toHaveFocus();
  return app;
}

async function pressEscape(app: AppBench): Promise<void> {
  act(() => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });
  await app.flush();
}

describe('B415: 名前の入力をやめた後のフォーカス', () => {
  it.each(NAMES)('%s: ［キャンセル］で、入力していた欄へ戻る', async (name) => {
    const app = await toNameForm(true, name);
    await app.click('add-form-cancel');
    expect(app.has('add-name')).toBe(false);
    expect(kindField()).toHaveFocus();
    expect(kindField()).toHaveValue(DRAFT);
  });

  it.each(NAMES)('%s: Esc で、入力していた欄へ戻る', async (name) => {
    const app = await toNameForm(true, name);
    await pressEscape(app);
    expect(app.has('add-name')).toBe(false);
    expect(kindField()).toHaveFocus();
  });

  it.each(NAMES)('%s: 名前を入力した後の Esc で、確認に破棄と答えても戻る', async (name) => {
    const app = await toNameForm(true, name);
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } }); });
    await pressEscape(app);
    await app.click(TOOLS[name].discard);
    expect(app.has('add-name')).toBe(false);
    expect(kindField()).toHaveFocus();
  });

  it('右サイドバーに未確定の変更が無ければ、欄へ移さない（地図の打鍵を妨げない）', async () => {
    const app = await toNameForm(false);
    await app.click('add-form-cancel');
    expect(kindField()).not.toHaveFocus();
  });

  it('保存したときは移さず、破棄の確認にフォーカスがある', async () => {
    const app = await toNameForm(true);
    await app.click('add-save');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(screen.getByTestId('draft-discard-confirm').contains(document.activeElement)).toBe(true);
  });
});
