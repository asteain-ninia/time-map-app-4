// B602: 設定の画面で、世代の数を減らす確認の間と書き込みを待つ間に入力した値が黙って消えないこと。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import type { DomainProject } from '../domain/persistence/index';
import { DEFAULT_APP_PREFS, type AppPrefs, type AppPrefsWriteResult } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { BACKUP_SETTINGS_STRINGS } from './settings/strings';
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

const WRITE_FAILED = '書き込み失敗';

interface Bench {
  readonly app: AppBench;
  readonly writes: Partial<AppPrefs>[];
  /** いちばん古い、答えていない書き込みに答える。書き込めたときだけディスクの値が変わる。 */
  readonly answer: (ok: boolean) => Promise<void>;
}

/** 書き込みの応答を検査が決めるまで返さない App。 */
async function mount(): Promise<Bench> {
  let disk: AppPrefs = { ...DEFAULT_APP_PREFS, showFirstRunGuide: false };
  const writes: Partial<AppPrefs>[] = [];
  const waiting: ((ok: boolean) => void)[] = [];
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    buildEmptyProject(),
    (bench) => {
      Object.assign(bench.api, {
        readAppPrefs: async () => disk,
        writeAppPrefs: (patch: Partial<AppPrefs>) => {
          writes.push(patch);
          return new Promise<AppPrefsWriteResult>((resolve) => {
            waiting.push((ok) => {
              if (ok) disk = { ...disk, ...patch };
              resolve(ok ? { ok, prefs: disk } : { ok, prefs: disk, message: WRITE_FAILED });
            });
          });
        },
      });
    },
  );
  await app.click('mode-view');
  const answer = async (ok: boolean): Promise<void> => {
    await act(async () => waiting.shift()!(ok));
    await app.flush();
  };
  return { app, writes, answer };
}

async function openSettings(app: AppBench, tab: string): Promise<void> {
  await app.click('menu-tools');
  act(() => {
    fireEvent.click(document.querySelector('[data-command="tools.settings"]')!);
  });
  await app.flush();
  await app.click(tab);
}

const type = (field: HTMLElement, value: string): void => {
  act(() => {
    fireEvent.change(field, { target: { value } });
  });
};

const interval = (): HTMLElement => screen.getByTestId('settings-backup-interval');
const generations = (): HTMLElement => screen.getByTestId('settings-backup-generations');

/** 設定の画面の中で操作できる部品（全部のタブと、下のボタン）。 */
const operable = (): Element[] =>
  Array.from(screen.getByTestId('settings-dialog').querySelectorAll('button, input, select, textarea')).filter(
    (el) => !el.matches(':disabled, fieldset:disabled *'),
  );

/** 設定の画面を閉じる操作を全部試す。 */
async function tryToClose(app: AppBench): Promise<void> {
  await app.click('settings-cancel');
  await app.click('settings-backdrop');
  await app.key('Escape');
}

describe('B602: 世代の数を減らす確認の間は、設定のほかの操作を受け付けない', () => {
  it('［適用］でも［保存］でも、ほかと同じ確認の画面が出て、設定の部品はどれも操作できない', async () => {
    const { app, writes } = await mount();
    await openSettings(app, 'settings-tab-backup');
    for (const button of ['settings-backup-apply', 'settings-save']) {
      type(generations(), '3');
      await app.click(button);
      const yes = screen.getByRole('button', { name: BACKUP_SETTINGS_STRINGS.shrinkConfirmYes });
      expect(operable()).toEqual([]);
      const confirm = yes.closest('[role="alertdialog"]');
      expect(confirm).toHaveAttribute('aria-modal', 'true');
      expect(confirm).toContainElement(document.activeElement as HTMLElement);
      // 設定の画面の枠の中に置くと、枠の中しか覆わない。
      expect(screen.getByTestId('settings-dialog')).not.toContainElement(confirm as HTMLElement);

      // Esc は確認だけを閉じ、数を戻す。設定の画面は残り、また操作できる。
      await app.key('Escape');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(generations()).toHaveValue(DEFAULT_APP_PREFS.backupGenerations);
      expect(generations()).toBeEnabled();
      expect(screen.getByTestId('settings-dialog')).toContainElement(document.activeElement as HTMLElement);
    }
    expect(writes).toEqual([]);
  });
});

describe('B602: 書き込みを待つ間は、設定の操作を受け付けない', () => {
  it('［保存］: 応答が来るまで入力も閉じることもできず、書けたら閉じる', async () => {
    const { app, answer } = await mount();
    await openSettings(app, 'settings-tab-backup');
    type(interval(), '8');
    await app.click('settings-save');
    expect(operable()).toEqual([]);
    await tryToClose(app);
    expect(app.has('settings-dialog')).toBe(true);
    await answer(true);
    expect(app.has('settings-dialog')).toBe(false);
  });

  it('確認で変更を選んだ後の書き込みも、同じように待つ', async () => {
    const { app, writes, answer } = await mount();
    await openSettings(app, 'settings-tab-backup');
    type(generations(), '3');
    await app.click('settings-save');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: BACKUP_SETTINGS_STRINGS.shrinkConfirmYes }));
    });
    await app.flush();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(writes).toEqual([expect.objectContaining({ backupGenerations: 3 })]);
    expect(operable()).toEqual([]);
    await tryToClose(app);
    expect(app.has('settings-dialog')).toBe(true);
    await answer(true);
    expect(app.has('settings-dialog')).toBe(false);
  });

  it('書けなければ画面も入力も残り、また操作できる。キーボードの操作も設定の画面に届く', async () => {
    const { app, answer } = await mount();
    await openSettings(app, 'settings-tab-backup');
    type(interval(), '8');
    await app.click('settings-save');
    // ブラウザは、押せなくなった部品から焦点を外す（jsdom は外さないので、画面の枠へ移してから外す）。
    act(() => {
      screen.getByTestId('settings-dialog').focus();
      screen.getByTestId('settings-dialog').blur();
    });
    expect(document.activeElement).toBe(document.body);
    await answer(false);
    expect(app.text('settings-backup-write-error')).toBe(WRITE_FAILED);
    expect(interval()).toHaveValue(8);
    expect(interval()).toBeEnabled();
    expect(screen.getByTestId('settings-dialog')).toContainElement(document.activeElement as HTMLElement);
    await app.key('Escape');
    expect(app.has('settings-dialog')).toBe(false);
  });
});
