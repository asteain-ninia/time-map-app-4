// やり直しによる選択の昇格と、設定の取り消し・やり直しで右の欄が失われる場合。
// 実際の App の操作を通し、ストアは観測だけに使う。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { serialize, type DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import { PROJECT_FIELD_STRINGS } from './settings/strings';
import { COMMAND_ID } from './shell/commands';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  captured.stores.length = 0;
});

async function mount(project: DomainProject): Promise<AppBench> {
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
}

function nameInput(): HTMLElement {
  const input = screen.getAllByLabelText(PROPERTY_STRINGS.nameLabel)
    .find((element) => element.getAttribute('data-testid') !== 'add-name');
  if (input === undefined) throw new Error('右の欄の名前の入力が無い');
  return input;
}

const root = (app: AppBench): DomainProject => app.store.getState().domain;

async function shortcut(app: AppBench, key: 'z' | 'y'): Promise<void> {
  // 文字欄自身の Undo ではなく、地図の操作履歴を対象にする。
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key(key, { ctrlKey: true, code: key === 'z' ? 'KeyZ' : 'KeyY' });
}

async function addFace(app: AppBench): Promise<void> {
  await app.click('tool-add.area');
  for (const [x, y] of [[-40, 40], [-20, 40], [-20, 50], [-40, 50]] as const) {
    await app.tap('add-input-layer', x, y);
  }
  await app.click('add-complete');
  act(() => fireEvent.change(screen.getByTestId('add-name'), { target: { value: 'A' } }));
  await app.click('add-save');
  await waitFor(() => expect(screen.getByTestId('add-tool')).toHaveAttribute('data-phase', 'idle'));
}

async function saveBound(app: AppBench, bound: 'timelineMinYear' | 'timelineMaxYear', year: number): Promise<void> {
  await app.click('menu-tools');
  const button = screen.getByTestId('menu-items-tools').querySelector(`[data-command="${COMMAND_ID.ToolsSettings}"]`);
  if (button === null) throw new Error('設定コマンドが無い');
  act(() => fireEvent.click(button));
  await app.flush();
  await app.click('settings-tab-project');
  act(() => fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS[bound]), { target: { value: String(year) } }));
  await app.click('settings-save');
  expect(app.store.getState().projectSettings[bound]).toBe(year);
}

it('B1117: 面追加をやり直したとき、以前に選んだ別地物の頂点をDeleteで消さない', async () => {
  const b = leafTile('b', 0, 0, 20, 20);
  const app = await mount({
    ...buildEmptyProject(),
    histories: [history('b', [{ year: 1000, features: [withName(b.feature, 'B')], vertices: b.vertices }])],
  });
  await addFace(app);
  const a = root(app).histories.find((h) => h.featureId !== fid('b'))!.featureId;
  await shortcut(app, 'z');
  expect(root(app).histories.map((h) => h.featureId)).toEqual([fid('b')]);
  await app.click('feature-list-item-b');
  await app.click('tool-edit.vertex');
  await app.drag([20, 20], [20, 20]);
  expect(app.store.getState().selection.vertexOwner).toBe(fid('b'));
  expect(app.store.getState().selection.vertexIds.size).toBe(1);

  await shortcut(app, 'y');
  const afterRedo = app.store.getState();
  expect(afterRedo.activeFeature).toBe(a);
  const before = serialize(root(app));
  await app.key('Delete', { code: 'Delete' });
  const vertexDialog = app.has('vertex-delete-impact-confirm');
  // 修正前はここで B の頂点を消せてしまう。実際の記録も比較する。
  if (vertexDialog) await app.click('vertex-delete-impact-confirm');
  else if (app.has('delete-impact-cancel')) await app.click('delete-impact-cancel');
  expect.soft(afterRedo.selection.vertexOwner).toBeNull();
  expect.soft(afterRedo.selection.vertexIds.size).toBe(0);
  expect.soft(vertexDialog).toBe(false);
  expect(serialize(root(app))).toEqual(before);
});

it.each([
  ['undo', 'timelineMaxYear', 1100, 1300, 1200, '古い名'],
  ['redo', 'timelineMaxYear', 1100, 1300, 1200, '古い名'],
  ['undo', 'timelineMinYear', 1200, 900, 1100, '新しい名'],
  ['redo', 'timelineMinYear', 1200, 900, 1100, '新しい名'],
] as const)('B1118: %s で %s を狭める前に入力を聞く', async (kind, bound, narrow, wide, at, expectedName) => {
  const a = leafTile('a', 0, 0, 20, 20);
  const app = await mount({
    ...buildEmptyProject(),
    histories: [history('a', [
      { year: 1000, features: [withName(a.feature, '古い名')], vertices: a.vertices },
      { year: 1200, features: [withName(a.feature, '新しい名')], vertices: a.vertices },
    ])],
  });
  await saveBound(app, bound, narrow);
  await saveBound(app, bound, wide);
  if (kind === 'redo') {
    await saveBound(app, bound, narrow);
    await shortcut(app, 'z');
  }
  const key = kind === 'undo' ? 'z' : 'y';
  await app.moveTo(at);
  await app.click('feature-list-item-a');
  act(() => fireEvent.change(nameInput(), { target: { value: '打ちかけ' } }));
  await app.flush();
  expect(nameInput()).toHaveValue('打ちかけ');
  const before = serialize(root(app));

  await shortcut(app, key);
  const pending = app.store.getState();
  expect(pending.projectSettings[bound]).toBe(wide);
  expect(pending.currentTime).toEqual(timePointYear(at));
  expect(serialize(root(app))).toEqual(before);
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeEnabled();

  await app.click('draft-discard-confirm-cancel');
  expect(app.store.getState().currentTime.year).toBe(at);
  expect(nameInput()).toHaveValue('打ちかけ');
  expect(serialize(root(app))).toEqual(before);
  await shortcut(app, key);
  expect(app.store.getState().currentTime.year).toBe(at);
  await app.click('draft-discard-confirm-confirm');
  expect(app.store.getState().projectSettings[bound]).toBe(narrow);
  expect(app.store.getState().currentTime.year).toBe(narrow);
  expect(app.has('draft-discard-confirm')).toBe(false);
  expect(nameInput()).toHaveValue(expectedName);
});
