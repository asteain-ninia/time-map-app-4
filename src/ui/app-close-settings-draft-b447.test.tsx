import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_APP_PREFS } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { UNSAVED_STRINGS } from './file-ops/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { APP_FIELD_STRINGS, PROJECT_FIELD_STRINGS } from './settings/strings';

const harness = vi.hoisted(() => ({
  close: null as null | (() => Promise<boolean>),
}));
vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  vi.restoreAllMocks();
});

async function mountWithSettings(backupCount = 0): Promise<AppBench> {
  const app = await mountApp(
    latestStore,
    buildEmptyProject(),
    (bench) => {
      Object.assign(bench.api, {
        onCloseRequest: (run: () => Promise<boolean>) => {
          harness.close = run;
          return () => {};
        },
        writeAppPrefs: async (patch: object) => ({
          ok: true as const,
          prefs: { ...DEFAULT_APP_PREFS, showFirstRunGuide: false, ...patch },
        }),
        ...(backupCount === 0
          ? {}
          : { countBackups: async () => ({ basis: 'file', sourceName: 'bench.gimoza', count: backupCount }) }),
      });
    },
  );
  // 「読むだけ」ではプロジェクト設定の欄を操作できないので、ロックを解除してから設定を開く。
  await app.click('mode-view');
  await app.click('menu-tools');
  act(() => {
    fireEvent.click(document.querySelector('[data-command="tools.settings"]')!);
  });
  await app.flush();
  expect(app.has('settings-dialog')).toBe(true);
  return app;
}

/** 窓を閉じる要求を出し、答えを読む口を返す（まだ答えていなければ undefined）。 */
async function askClose(app: AppBench): Promise<() => boolean | undefined> {
  let result: boolean | undefined;
  act(() => {
    void harness.close!().then((v) => {
      result = v;
    });
  });
  await app.flush();
  return () => result;
}

const type = async (app: AppBench, field: HTMLElement, value: string): Promise<void> => {
  act(() => {
    fireEvent.change(field, { target: { value } });
  });
  await app.flush();
};

const projectField = (): HTMLElement => screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm);
const appField = (): HTMLElement => screen.getByLabelText(APP_FIELD_STRINGS.snapDistancePx);

describe('B447: 設定の画面で変えた値を終了の確認に数える', () => {
  it.each([
    ['プロジェクト設定', null, projectField, '12345'],
    ['アプリ全体設定', 'settings-tab-app', appField, '33'],
    ['保存とバックアップ', 'settings-tab-backup', () => screen.getByTestId('settings-backup-interval'), '7'],
  ] as const)('%s: 聞いてから閉じる。［キャンセル］なら入力が残る', async (_name, tab, field, value) => {
    const app = await mountWithSettings();
    if (tab !== null) await app.click(tab);
    await type(app, field(), value);

    const kept = await askClose(app);
    expect(app.has('unsaved-dialog')).toBe(true);
    expect(app.text('unsaved-body')).toBe('終了すると、設定画面の未確定の変更は失われます。');
    expect(app.text('unsaved-discard')).toBe(UNSAVED_STRINGS.discardDraftsQuit);
    expect(app.has('unsaved-save')).toBe(false);
    await app.click('unsaved-cancel');
    expect(kept()).toBe(false);
    expect((field() as HTMLInputElement).value).toBe(value);

    const discarded = await askClose(app);
    await app.click('unsaved-discard');
    expect(discarded()).toBe(true);
  });

  it('開いただけ・変えて元に戻した・［キャンセル］した後は聞かない', async () => {
    const app = await mountWithSettings();
    expect((await askClose(app))()).toBe(true);

    const original = (projectField() as HTMLInputElement).value;
    await type(app, projectField(), '12345');
    await type(app, projectField(), original);
    expect((await askClose(app))()).toBe(true);

    await type(app, projectField(), '12345');
    await app.click('settings-cancel');
    expect(app.has('settings-dialog')).toBe(false);
    expect((await askClose(app))()).toBe(true);
  });

  it('［保存］で世代が消える確認を待っている間も、確認でやめた後も、確定していない設定を数える', async () => {
    const app = await mountWithSettings(9);
    await app.click('settings-tab-app');
    await type(app, appField(), '33');
    await app.click('settings-tab-backup');
    await type(app, screen.getByTestId('settings-backup-generations'), '2');
    await app.click('settings-save');
    expect(app.has('backup-shrink')).toBe(true);
    expect(app.store.getState().appSettings.snapDistancePx).not.toBe(33);
    await askClose(app);
    expect(app.has('unsaved-dialog')).toBe(true);
    await app.click('unsaved-cancel');
    await app.click('backup-shrink-cancel');
    expect(app.has('settings-dialog')).toBe(true);
    expect(app.store.getState().appSettings.snapDistancePx).not.toBe(33);
    await askClose(app);
    expect(app.has('unsaved-dialog')).toBe(true);
    await app.click('unsaved-cancel');
    await app.click('settings-cancel');
    expect((await askClose(app))()).toBe(true);
  });

  it('選んで［保存］を待つ背景地図の画像も数える', async () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x10, 0, 0, 0, 0x08, 0]);
    const app = await mountWithSettings();
    Object.assign(app.api.api, { openImage: async () => ({ ok: true, bytes: png }) });
    await app.click('settings-basemap-replace');
    await askClose(app);
    expect(app.text('unsaved-body')).toBe('終了すると、設定画面の未確定の変更は失われます。');
    await app.click('unsaved-cancel');
    await app.click('settings-cancel');
    expect((await askClose(app))()).toBe(true);
  });
});
