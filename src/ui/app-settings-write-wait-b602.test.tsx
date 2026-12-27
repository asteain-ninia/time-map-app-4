// B602・B603: 設定の画面で、世代の数を減らす確認の間と書き込みを待つ間に入力した値が黙って消えないこと、
// 書き込めなかったアプリ全体設定の値が、開き直した設定の画面の欄に残らないこと。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import type { DomainProject } from '../domain/persistence/index';
import { DEFAULT_APP_PREFS, type AppPrefs, type AppPrefsWriteResult } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { APP_FIELD_STRINGS, BACKUP_SETTINGS_STRINGS } from './settings/strings';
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
const fps = (): HTMLElement => screen.getByLabelText(APP_FIELD_STRINGS.renderFps);
const snap = (): HTMLElement => screen.getByLabelText(APP_FIELD_STRINGS.snapDistancePx);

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

/** ブラウザは、押せなくなった部品から焦点を外す。jsdom は外さないので、押す前に外しておく。 */
function dropFocus(): void {
  act(() => {
    screen.getByTestId('settings-dialog').focus();
    screen.getByTestId('settings-dialog').blur();
  });
  expect(document.activeElement).toBe(document.body);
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
    dropFocus();
    await app.click('settings-save');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: BACKUP_SETTINGS_STRINGS.shrinkConfirmYes }));
    });
    await app.flush();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // 確認が消えても操作は止まったまま。フォーカスが背面の画面へ移ると、Tab で背面の部品へ
    // 進めてしまう。
    expect(screen.getByTestId('settings-dialog')).toContainElement(document.activeElement as HTMLElement);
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
    dropFocus();
    await app.click('settings-save');
    // 待つ間の Tab は設定の画面から出ない（後ろの画面の部品へ進まない）。
    expect(screen.getByTestId('settings-dialog')).toHaveFocus();
    expect(fireEvent.keyDown(screen.getByTestId('settings-dialog'), { key: 'Tab' })).toBe(false);
    expect(screen.getByTestId('settings-dialog')).toHaveFocus();
    dropFocus();
    await answer(false);
    expect(app.text('settings-backup-write-error')).toBe(WRITE_FAILED);
    expect(interval()).toHaveValue(8);
    expect(interval()).toBeEnabled();
    expect(screen.getByTestId('settings-dialog')).toContainElement(document.activeElement as HTMLElement);
    await app.key('Escape');
    expect(app.has('settings-dialog')).toBe(false);
  });
});

describe('B603: 書き込めなかったアプリ全体設定の値は、開き直した設定の画面の欄にも残らない', () => {
  /** 描画更新頻度を 23 にして保存し、応答の前に設定を開き直す。 */
  async function reopenedWhileWriting(): Promise<Bench> {
    const bench = await mount();
    await openSettings(bench.app, 'settings-tab-app');
    type(fps(), '23');
    await bench.app.click('settings-save');
    expect(bench.app.has('settings-dialog')).toBe(false);
    await openSettings(bench.app, 'settings-tab-app');
    expect(fps()).toHaveValue(23);
    return bench;
  }

  it('変えていない欄は、有効な値へ戻る。そのまま保存しても何も書かない', async () => {
    const { app, writes, answer } = await reopenedWhileWriting();
    await answer(false);
    expect(app.store.getState().appSettings.renderFps).toBe(DEFAULT_APP_PREFS.renderFps);
    expect(fps()).toHaveValue(DEFAULT_APP_PREFS.renderFps);
    await app.click('settings-save');
    expect(app.has('settings-dialog')).toBe(false);
    expect(writes).toHaveLength(1);
  });

  it('自分で入力した欄は残り、保存すればその欄だけを書く', async () => {
    const { app, writes, answer } = await reopenedWhileWriting();
    type(snap(), '31');
    await answer(false);
    expect(snap()).toHaveValue(31);
    expect(fps()).toHaveValue(DEFAULT_APP_PREFS.renderFps);
    await app.click('settings-save');
    expect(writes.slice(1)).toEqual([{ snapDistancePx: 31 }]);
  });

  it('同じ欄に入力していれば、失敗の後もその入力が残る', async () => {
    const { app, writes, answer } = await reopenedWhileWriting();
    type(fps(), '40');
    await answer(false);
    expect(fps()).toHaveValue(40);
    await app.click('settings-save');
    expect(writes.slice(1)).toEqual([{ renderFps: 40 }]);
  });
});
