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

/** a を選んで面を描き、`typed` なら右サイドバーの種別を入力してから、形を確定して名前の入力へ進む。 */
async function toNameForm(typed: boolean): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 40, 40);
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])],
  });
  await app.moveTo(1150);
  await app.click('mode-view');
  act(() => { app.store.getState().setActiveFeature(fid('a')); });
  await app.flush();
  await app.click('tool-add.area');
  for (const [lon, lat] of [[110, 5], [130, 5], [120, 25]] as const) await app.tap('add-input-layer', lon, lat);
  act(() => { kindField().focus(); });
  if (typed) act(() => { fireEvent.change(kindField(), { target: { value: DRAFT } }); });
  await app.flush();
  // ボタンを押すと、フォーカスは欄から外れる。
  act(() => { screen.getByTestId('add-complete').focus(); });
  await app.click('add-complete');
  expect(screen.getByTestId('add-name')).toHaveFocus();
  return app;
}

async function pressEscape(app: AppBench): Promise<void> {
  act(() => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });
  await app.flush();
}

describe('B415: 名前の入力をやめた後のフォーカス', () => {
  it('［キャンセル］で、入力していた欄へ戻る', async () => {
    const app = await toNameForm(true);
    await app.click('add-form-cancel');
    expect(app.has('add-name')).toBe(false);
    expect(kindField()).toHaveFocus();
    expect(kindField()).toHaveValue(DRAFT);
  });

  it('Esc で、入力していた欄へ戻る', async () => {
    const app = await toNameForm(true);
    await pressEscape(app);
    expect(app.has('add-name')).toBe(false);
    expect(kindField()).toHaveFocus();
  });

  it('名前を入力した後の Esc で、確認に破棄と答えても戻る', async () => {
    const app = await toNameForm(true);
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } }); });
    await pressEscape(app);
    await app.click('add-draft-discard-yes');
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
