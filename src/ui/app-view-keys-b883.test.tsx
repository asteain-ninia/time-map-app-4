// B883: 表示の単一キー（設計書 §I.2）。F・G・Shift+[・Shift+] は、画面にある同じ働きの部品と同じ結果になり、
// `[` などのほかの単一キーと同じ所で効き、同じ所で止まる。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { eachInOwnSeries, history, leafTile } from '../domain/deletion/fixtures';
import { asFeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { buildEmptyProject } from './file-ops/save-context';
import { OVERWRITE_STRINGS } from './file-ops/strings';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { VIEW_COMMAND_TEXT } from './map/strings';
import { EDIT_PLAN_STRINGS } from './property/edit-plan-strings';
import { COMMAND_ID } from './shell/commands';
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
const A = asFeatureId('a');

/** エー（1000 年から）が 1 件だけある書類。深さの上限は 1 になる。 */
function world(): DomainProject {
  const a = leafTile('a', 20, 10, 30, 20);
  return {
    ...buildEmptyProject(),
    histories: eachInOwnSeries(
      [history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }])],
      CAL,
    ),
  };
}

async function mount(editable = false): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world());
  await app.moveTo(1200);
  if (editable) await app.click('mode-view');
  return app;
}

/** 配列によって `key` は `[` のままか `{` で届く。 */
const depthUp = (app: AppBench, init: KeyboardEventInit = {}): Promise<void> =>
  app.key('}', { shiftKey: true, code: 'BracketRight', ...init });
const depthDown = (app: AppBench, init: KeyboardEventInit = {}): Promise<void> =>
  app.key('{', { shiftKey: true, code: 'BracketLeft', ...init });
const select = (app: AppBench): void => {
  act(() => app.store.getState().setActiveFeature(A));
};
const depthOf = (app: AppBench): number => app.store.getState().displayControl.globalDepth;
const gridOf = (app: AppBench): boolean => {
  const s = app.store.getState();
  return s.gridVisibleOverride ?? s.projectSettings.gridVisible;
};
const cameraOf = (app: AppBench): unknown => app.store.getState().camera;

describe.each([['閲覧のみ', false], ['編集可能', true]] as const)('B883: 表示の単一キー（%s）', (_label, editable) => {
  it('G でグリッドの表示が切り替わる。押し続けても 1 回だけで、保存の対象にはならない', async () => {
    const app = await mount(editable);
    const before = gridOf(app);
    await app.key('g');
    expect(gridOf(app)).toBe(!before);
    await app.key('g', { repeat: true });
    expect(gridOf(app)).toBe(!before);
    await app.key('g');
    expect(gridOf(app)).toBe(before);
    expect(app.store.getState().projectDirty).toBe(false);
  });

  it('Shift+] と Shift+[ で深さが 1 ずつ変わり、端では理由を出す', async () => {
    const app = await mount(editable);
    expect(depthOf(app)).toBe(0);
    await depthDown(app);
    expect(depthOf(app)).toBe(0);
    expect(app.text('statusbar-result')).toContain(VIEW_COMMAND_TEXT.depthAtMin);
    await depthUp(app);
    expect(depthOf(app)).toBe(1);
    expect(app.text('statusbar-result')).toContain(VIEW_COMMAND_TEXT.depthChanged(1));
    await app.key(']', { shiftKey: true });
    expect(depthOf(app)).toBe(1);
    expect(app.text('statusbar-result')).toContain(VIEW_COMMAND_TEXT.depthAtMax(1));
    await app.key('[', { shiftKey: true });
    expect(depthOf(app)).toBe(0);
    expect(app.store.getState().projectDirty).toBe(false);
  });

  it('深さが表示中の年の上限を超えているときも、Shift+] は上限の数字を言う', async () => {
    const app = await mount(editable);
    act(() => app.store.getState().setGlobalDepth(4));
    await depthUp(app);
    expect(depthOf(app)).toBe(4);
    expect(app.text('statusbar-result')).toContain(VIEW_COMMAND_TEXT.depthAtMax(1));
  });

  it('Shift の無い [ と ] は歴史の錨の移動のままで、深さは変えない', async () => {
    const app = await mount(editable);
    select(app);
    await app.key('[');
    expect(depthOf(app)).toBe(0);
    expect(app.store.getState().currentTime.year).toBe(1000);
  });

  it('F で選択中の地物に地図が合う。選択していないときと、表示中の年に無いときは理由を出す', async () => {
    const app = await mount(editable);
    const start = cameraOf(app);
    await app.key('f');
    expect(cameraOf(app)).toEqual(start);
    expect(app.text('statusbar-result')).toContain(VIEW_COMMAND_TEXT.fitNoSelection);

    select(app);
    await app.key('f');
    expect(cameraOf(app)).not.toEqual(start);
    expect(app.text('statusbar-result')).not.toContain(VIEW_COMMAND_TEXT.fitNoSelection);

    const fitted = cameraOf(app);
    await app.moveTo(900);
    await app.key('f');
    expect(cameraOf(app)).toEqual(fitted);
    expect(app.store.getState().activeFeature).toBe(A);
    expect(app.text('statusbar-result')).toContain(VIEW_COMMAND_TEXT.fitAbsent);
    expect(app.store.getState().projectDirty).toBe(false);
  });
});

describe('B883: ほかの単一キーと同じ所で止まる', () => {
  const press = async (app: AppBench, init: KeyboardEventInit = {}): Promise<void> => {
    await app.key('f', init);
    await app.key('g', init);
    await depthUp(app, init);
  };
  const seen = (app: AppBench): unknown => [cameraOf(app), gridOf(app), depthOf(app)];

  it('文字の欄と、日本語変換の途中では効かない', async () => {
    const app = await mount();
    select(app);
    await app.flush();
    const before = seen(app);
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    await press(app);
    await press(app, { isComposing: true });
    expect(seen(app)).toEqual(before);
    field.remove();
  });

  it('確認の画面が開いている間は効かない', async () => {
    const app = await mount(true);
    select(app);
    await app.flush();
    await app.key('Delete');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    const before = seen(app);
    await press(app);
    await depthDown(app);
    expect(seen(app)).toEqual(before);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('作図中は効かず、使えない理由が出る', async () => {
    const app = await mount(true);
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 40, 30);
    await app.tap('add-input-layer', 50, 30);
    const before = seen(app);
    for (const press1 of [() => app.key('f'), () => app.key('g'), () => depthUp(app)]) {
      act(() => screen.queryByTestId('statusbar-result-dismiss')?.click());
      await press1();
      expect(app.text('statusbar-result')).not.toBe('');
    }
    expect(seen(app)).toEqual(before);
  });
});

describe('B883: 表示メニューからも同じ操作ができる', () => {
  it.each([
    COMMAND_ID.ViewFitSelection,
    COMMAND_ID.ViewToggleGrid,
    COMMAND_ID.ViewDepthDown,
    COMMAND_ID.ViewDepthUp,
  ])('%s', async (id) => {
    const app = await mount();
    await app.click('menu-view');
    const row = screen.getByTestId('menu-items-view').querySelector(`[data-command="${id}"]`);
    expect(row).toBeEnabled();
    const before = [gridOf(app), depthOf(app), app.text('statusbar-result')];
    act(() => {
      fireEvent.click(row!);
    });
    await app.flush();
    expect([gridOf(app), depthOf(app), app.text('statusbar-result')]).not.toEqual(before);
  });
});

it('B965: Ctrl+K を押し続けても、歴史の錨を作成した結果の文が「すでにあります」で上書きされない', async () => {
  const app = await mount(true);
  select(app);
  const anchors = (): number => app.store.getState().domain.histories[0]!.series.entries.length;
  const before = anchors();
  await app.key('k', { ctrlKey: true });
  expect(anchors()).toBe(before + 1);
  const done = app.text('statusbar-result');
  await app.key('k', { ctrlKey: true, repeat: true });
  expect(anchors()).toBe(before + 1);
  expect(app.text('statusbar-result')).toBe(done);
  // 離して押し直したら、今までどおり理由を言う。
  await app.key('k', { ctrlKey: true });
  expect(app.text('statusbar-result')).toContain(EDIT_PLAN_STRINGS.createAnchorHereDisabledReason('1200年'));
});

it('B980: Ctrl+S を押し続けても、保存した結果の文が「変更はありません」で上書きされない', async () => {
  const app = await mount(true);
  select(app);
  await app.key('k', { ctrlKey: true });
  await app.key('s', { ctrlKey: true });
  // この書類への最初の上書きだけ、確認が出る。
  await app.click('overwrite-confirm');
  expect(app.store.getState().projectDirty).toBe(false);

  await app.moveTo(1300);
  await app.key('k', { ctrlKey: true });
  expect(app.store.getState().projectDirty).toBe(true);
  await app.key('s', { ctrlKey: true });
  expect(app.store.getState().projectDirty).toBe(false);
  const done = app.text('statusbar-result');
  expect(done).not.toContain(OVERWRITE_STRINGS.noChanges);
  await app.key('s', { ctrlKey: true, repeat: true });
  expect(app.text('statusbar-result')).toBe(done);
  // 離して押し直したら、今までどおり変更が無いと言う。
  await app.key('s', { ctrlKey: true });
  expect(app.text('statusbar-result')).toContain(OVERWRITE_STRINGS.noChanges);
});
