// 読み込んだ実データを誤って上書きしないよう、初回は保存先を確認する（開発ガイド §5.48）。


import type React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StoreApi } from 'zustand/vanilla';

import { getCalendar } from '../../domain/time/calendar';
import { serialize, type Manifest } from '../../domain/persistence/index';
import type { DomainProject } from '../../domain/persistence/index';
import {
  DEFAULT_APP_PREFS,
  type BackupCount,
  type BackupListing,
  type LoadResponse,
  type SaveResponse,
  type TimeMapApi,
} from '../../shell/ipc/contract';

import { DiagnosticLogger } from '../discovery/log';
import { createSessionStore, type SessionStore } from '../state/store';
import { CommandRegistry, COMMAND_ID } from '../shell/commands';
import { StatusMessageStore } from '../shell/status-message';

import { FileOpsController, type FileDropHandlers } from './FileOpsController';
import { buildEmptyProject, type SaveStatus } from './save-context';
import { OVERWRITE_STRINGS } from './strings';

const CAL = getCalendar('gregorian');
const LOADED_PATH = '/tmp/loaded.gimoza';

function makeStore(): StoreApi<SessionStore<DomainProject>> {
  return createSessionStore<DomainProject>({ initialDomain: buildEmptyProject() });
}

function makeApi(overrides: Partial<TimeMapApi> = {}): TimeMapApi {
  return {
    save: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: LOADED_PATH })),
    saveAs: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/named.gimoza' })),
    load: vi.fn(async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' })),
    loadDropped: vi.fn(async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' })),
    pathForDroppedFile: (file) => (file as { path?: string }).path ?? '',
    onAutoSaveTick: vi.fn(() => () => {}),
    readAppPrefs: vi.fn(async () => DEFAULT_APP_PREFS),
    writeAppPrefs: vi.fn(async () => ({ ok: true as const, prefs: DEFAULT_APP_PREFS })),
    listBackups: vi.fn(async (): Promise<BackupListing> => ({ basis: 'none' })),
    openBackup: vi.fn(async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' })),
    countBackupFeatures: vi.fn(async (): Promise<number | null> => null),
    endBackupChoice: vi.fn(async () => {}),
    countBackups: vi.fn(async (): Promise<BackupCount> => ({ basis: 'none' })),
    forgetSaveTarget: vi.fn(async () => {}),
    onCloseRequest: vi.fn(() => () => {}),
    appendLog: vi.fn(async () => {}),
    openImage: vi.fn(async () => ({ ok: false as const, reason: 'cancelled' as const })),
    commitLoadedPath: vi.fn(async () => true),
    ...overrides,
  };
}

function okLoad(): LoadResponse {
  const manifest: Manifest = serialize(buildEmptyProject());
  return {
    ok: true,
    path: LOADED_PATH,
    manifest,
    baseMapImage: new Uint8Array(),
  };
}

type ControllerProps = React.ComponentProps<typeof FileOpsController>;

async function renderWithLoadedProject(
  extra: Partial<ControllerProps> = {},
  apiOverrides: Partial<TimeMapApi> = {},
): Promise<{
  store: StoreApi<SessionStore<DomainProject>>;
  registry: CommandRegistry;
  api: TimeMapApi;
}> {
  const store = makeStore();
  const registry = new CommandRegistry();
  const api = makeApi({ load: vi.fn(async () => okLoad()), ...apiOverrides });
  render(
    <FileOpsController store={store} registry={registry} api={api} calendar={CAL} {...extra} />,
  );
  await act(async () => {
    registry.dispatch(COMMAND_ID.FileOpen);
  });
  await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
  // 変更のない上書き保存では書き込まないので、開いた後に編集する。
  await touch(store);
  return { store, registry, api };
}

async function touch(store: StoreApi<SessionStore<DomainProject>>): Promise<void> {
  await act(async () => {
    store.getState().updateProjectSetting('gridVisible', !store.getState().projectSettings.gridVisible);
  });
}

async function dispatchSaveConfirming(registry: CommandRegistry): Promise<void> {
  await act(async () => {
    registry.dispatch(COMMAND_ID.FileSave);
  });
  const confirm = screen.queryByTestId('overwrite-confirm');
  if (confirm !== null) {
    await act(async () => {
      fireEvent.click(confirm);
    });
  }
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('上書き保存の前に行き先を見せる（設計書 §H.6 / 開発ガイド §5.48 の UI 側）', () => {
  it('読み込んだファイルへの初回の上書きでは、名前とフルパスを見せて聞く', async () => {
    const { registry, api } = await renderWithLoadedProject();

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });

    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('overwrite-body')).toHaveTextContent('loaded.gimoza');
    expect(screen.getByTestId('overwrite-path')).toHaveTextContent(LOADED_PATH);
    expect(api.save).not.toHaveBeenCalled();
  });

  it('「やめる」を押すとファイルは変わらず、状態行に結果が出る', async () => {
    const statusMessages = new StatusMessageStore();
    const { registry, api } = await renderWithLoadedProject({ statusMessages });

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('overwrite-cancel'));
    });

    expect(api.save).not.toHaveBeenCalled();
    expect(statusMessages.get()?.text).toContain('ファイルは変更されていません');
  });

  it('「上書き保存する」で保存され、2 回目からは聞かない（確認は初回だけ）', async () => {
    const { store, registry, api } = await renderWithLoadedProject();

    await dispatchSaveConfirming(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));

    await touch(store);
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    expect(screen.queryByTestId('overwrite-dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
  });

  it('保存先が決まっていない新規では聞かない（名前を付けて保存へ落ちる）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi();
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });

    expect(screen.queryByTestId('overwrite-dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    expect(api.save).not.toHaveBeenCalled();
  });

  it('確認していない保存先へは、自動保存が 1 バイトも書かない（A4-a）', async () => {
    let tick: (() => void) | null = null;
    const { registry, api } = await renderWithLoadedProject(
      {},
      {
        onAutoSaveTick: vi.fn((cb: () => void) => {
          tick = cb;
          return () => {};
        }),
      },
    );

    await act(async () => {
      tick?.();
    });
    expect(api.save).not.toHaveBeenCalled();

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
  });

  it('確認が済むと自動保存が動き出す（ただし変更があるときだけ）', async () => {
    let tick: (() => void) | null = null;
    const { store, registry, api } = await renderWithLoadedProject(
      {},
      {
        onAutoSaveTick: vi.fn((cb: () => void) => {
          tick = cb;
          return () => {};
        }),
      },
    );
    await dispatchSaveConfirming(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));

    await act(async () => {
      tick?.();
    });
    expect(api.save).toHaveBeenCalledTimes(1);

    await touch(store);
    await act(async () => {
      tick?.();
    });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
  });

  describe('FR-108: 開いてから最初の保存が成功するまでは自動保存しない', () => {
    async function manualSaveWithoutPrompt(registry: CommandRegistry): Promise<void> {
      await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
      expect(screen.queryByTestId('overwrite-dialog')).toBeNull();
    }

    it.each(['open', 'drop'] as const)('同じ保存先を開き直す (%s): 手動確認は繰り返さず、保存の成功までは待機する', async (entry) => {
      let tick: (() => void) | null = null;
      const seen: SaveStatus[] = [];
      const { store, registry, api } = await renderWithLoadedProject(
        { onSaveStatusChange: (s) => seen.push(s) },
        {
          loadDropped: vi.fn(async () => okLoad()),
          onAutoSaveTick: vi.fn((cb: () => void) => { tick = cb; return () => {}; }),
        },
      );
      await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
      expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByTestId('overwrite-confirm')); });
      expect(api.save).toHaveBeenCalledTimes(1);
      expect(seen.at(-1)?.autoSaveArmed).toBe(true);
      expect(store.getState().projectDirty).toBe(false);

      const before = store.getState().projectLoadNonce;
      await act(async () => {
        if (entry === 'open') registry.dispatch(COMMAND_ID.FileOpen);
        else fireEvent.drop(screen.getByTestId('file-ops-dropzone'), {
          dataTransfer: { files: [Object.assign(new File([], 'loaded.gimoza'), { path: LOADED_PATH })] },
        });
      });
      expect(store.getState().projectLoadNonce).toBe(before + 1);
      expect(seen.at(-1)?.savedAtMs).toBeNull();
      // 変更なしの Ctrl+S ではディスクに書かない（確認も増やさない）。
      await manualSaveWithoutPrompt(registry);
      expect(api.save).toHaveBeenCalledTimes(1);
      expect(seen.at(-1)?.savedAtMs).toBeNull();
      await touch(store);
      expect(store.getState().projectDirty).toBe(true);
      expect(tick).not.toBeNull();
      await act(async () => { tick?.(); });
      expect(api.save).toHaveBeenCalledTimes(1);
      expect(seen.at(-1)?.autoSaveArmed).toBe(false);

      await manualSaveWithoutPrompt(registry);
      expect(api.save).toHaveBeenCalledTimes(2);
      expect(seen.at(-1)?.autoSaveArmed).toBe(true);
      await touch(store);
      await act(async () => { tick?.(); });
      expect(api.save).toHaveBeenCalledTimes(3);
      expect(store.getState().projectDirty).toBe(false);
    });

    it('最初の上書きを確認しても書き込みが失敗すれば、自動では書かず次の手動保存を待つ', async () => {
      let tick: (() => void) | null = null;
      const seen: SaveStatus[] = [];
      const save = vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: LOADED_PATH }))
        .mockResolvedValueOnce({ ok: false, reason: 'write-failed', message: '書き込みに失敗しました。' });
      const { store, registry } = await renderWithLoadedProject(
        { onSaveStatusChange: (s) => seen.push(s) },
        { save, onAutoSaveTick: vi.fn((cb: () => void) => { tick = cb; return () => {}; }) },
      );
      await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
      expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByTestId('overwrite-confirm')); });
      expect(save).toHaveBeenCalledTimes(1);
      expect(store.getState().projectDirty).toBe(true);
      expect(seen.at(-1)?.savedAtMs).toBeNull();
      expect(tick).not.toBeNull();
      await act(async () => { tick?.(); });
      expect(save).toHaveBeenCalledTimes(1);
      expect(seen.at(-1)?.autoSaveArmed).toBe(false);

      // 手動の上書き確認は成功・失敗で増やさない。
      await manualSaveWithoutPrompt(registry);
      expect(save).toHaveBeenCalledTimes(2);
      expect(seen.at(-1)?.autoSaveArmed).toBe(true);
      await touch(store);
      await act(async () => { tick?.(); });
      expect(save).toHaveBeenCalledTimes(3);
    });

    it('最初の手動保存の書き込みがまだ終わらない間の合図は、失敗後に自動保存を並べない', async () => {
      let tick: (() => void) | null = null;
      let finish: ((result: SaveResponse) => void) | null = null;
      const save = vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: LOADED_PATH }))
        .mockImplementationOnce(() => new Promise<SaveResponse>((resolve) => { finish = resolve; }));
      const { store, registry } = await renderWithLoadedProject(
        {},
        { save, onAutoSaveTick: vi.fn((cb: () => void) => { tick = cb; return () => {}; }) },
      );
      await dispatchSaveConfirming(registry);
      expect(save).toHaveBeenCalledTimes(1);
      expect(finish).not.toBeNull();
      expect(tick).not.toBeNull();
      await act(async () => { tick?.(); });
      await act(async () => { finish!({ ok: false, reason: 'write-failed', message: '書き込みに失敗しました。' }); });
      expect(save).toHaveBeenCalledTimes(1);
      expect(store.getState().projectDirty).toBe(true);
      await manualSaveWithoutPrompt(registry);
      expect(save).toHaveBeenCalledTimes(2);
      expect(store.getState().projectDirty).toBe(false);
    });

    it('手動の上書き確認回数は初回失敗・同じ保存先の開き直しでも今までと同じ', async () => {
      const save = vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: LOADED_PATH }))
        .mockResolvedValueOnce({ ok: false, reason: 'write-failed', message: '書き込みに失敗しました。' });
      const { store, registry, api } = await renderWithLoadedProject({}, { save });
      await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
      expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByTestId('overwrite-confirm')); });
      expect(save).toHaveBeenCalledTimes(1);
      await manualSaveWithoutPrompt(registry);
      expect(save).toHaveBeenCalledTimes(2);
      const nonce = store.getState().projectLoadNonce;
      await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
      expect(api.load).toHaveBeenCalledTimes(2);
      expect(store.getState().projectLoadNonce).toBe(nonce + 1);
      await touch(store);
      await manualSaveWithoutPrompt(registry);
      expect(save).toHaveBeenCalledTimes(3);
    });

    it('名前を付けて保存できた新規の文書は、自動保存が動き、次の上書きを確認しない', async () => {
      let tick: (() => void) | null = null;
      const seen: SaveStatus[] = [];
      const store = makeStore();
      const registry = new CommandRegistry();
      const api = makeApi({
        save: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/named.gimoza' })),
        onAutoSaveTick: vi.fn((cb: () => void) => { tick = cb; return () => {}; }),
      });
      render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} onSaveStatusChange={(s) => seen.push(s)} />);
      await touch(store);
      expect(tick).not.toBeNull();
      await act(async () => { tick?.(); });
      expect(api.save).not.toHaveBeenCalled();
      expect(api.saveAs).not.toHaveBeenCalled();
      await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
      expect(api.saveAs).toHaveBeenCalledTimes(1);
      expect(seen.at(-1)?.autoSaveArmed).toBe(true);
      await touch(store);
      await act(async () => { tick?.(); });
      expect(api.save).toHaveBeenCalledTimes(1);
      await touch(store);
      await manualSaveWithoutPrompt(registry);
      expect(api.save).toHaveBeenCalledTimes(2);
    });

    it('開き直しを中止した場合と、成功済みの文書の後続保存が失敗した場合は、自動保存の許可を失わない', async () => {
      let tick: (() => void) | null = null;
      const load = vi.fn(async (): Promise<LoadResponse> => okLoad())
        .mockResolvedValueOnce(okLoad())
        .mockResolvedValueOnce({ ok: false, reason: 'cancelled' });
      const save = vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: LOADED_PATH }))
        .mockResolvedValueOnce({ ok: true, path: LOADED_PATH })
        .mockResolvedValueOnce({ ok: false, reason: 'write-failed', message: '書き込みに失敗しました。' });
      const { store, registry } = await renderWithLoadedProject(
        {}, { load, save, onAutoSaveTick: vi.fn((cb: () => void) => { tick = cb; return () => {}; }) },
      );
      await dispatchSaveConfirming(registry);
      expect(save).toHaveBeenCalledTimes(1);
      const nonce = store.getState().projectLoadNonce;
      await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
      expect(load).toHaveBeenCalledTimes(2);
      expect(store.getState().projectLoadNonce).toBe(nonce);
      await touch(store);
      await manualSaveWithoutPrompt(registry);
      expect(save).toHaveBeenCalledTimes(2);
      expect(store.getState().projectDirty).toBe(true);
      expect(tick).not.toBeNull();
      await act(async () => { tick?.(); });
      expect(save).toHaveBeenCalledTimes(3);
      expect(store.getState().projectDirty).toBe(false);
    });
  });

  it('自動保存の成功は「直前の結果」を書き替えない（A4-c / 教訓 5.12）', async () => {
    // 利用者が読もうとしていた拒否理由が、5 分後の自動保存で勝手に消えてはいけない。
    // 更新するのは「最終保存」枠だけにする。
    let tick: (() => void) | null = null;
    const statusMessages = new StatusMessageStore();
    const seen: SaveStatus[] = [];
    const { store, registry, api } = await renderWithLoadedProject(
      { statusMessages, onSaveStatusChange: (st: SaveStatus) => seen.push(st) },
      {
        onAutoSaveTick: vi.fn((cb: () => void) => {
          tick = cb;
          return () => {};
        }),
      },
    );
    // 保存完了時刻だけを固定し、同じミリ秒に 2 回保存しても検査が失敗しないようにする。
    const manualSavedAt = 1_000;
    const autoSavedAt = 2_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(manualSavedAt);
    try {
      await dispatchSaveConfirming(registry);
      expect(api.save).toHaveBeenCalledTimes(1);
      expect(seen.at(-1)?.savedAtMs).toBe(manualSavedAt);
      expect(statusMessages.get()?.text).toBe('保存しました（loaded.gimoza）');

      statusMessages.failure('この地物は 1200 年には存在しません。');
      const previousResult = statusMessages.get();
      await touch(store);
      clock.mockReturnValue(autoSavedAt);
      await act(async () => {
        expect(tick).not.toBeNull();
        tick?.();
      });

      expect(api.save).toHaveBeenCalledTimes(2);
      expect(seen.at(-1)?.savedAtMs).toBe(autoSavedAt);
      expect(statusMessages.get()).toBe(previousResult);
    } finally {
      clock.mockRestore();
    }
  });

  it('名前を付けて保存で選んだ先は、以後このセッションでは聞かない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      save: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/named.gimoza' })),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSaveAs);
    });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    await touch(store);
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    expect(screen.queryByTestId('overwrite-dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
  });
});

describe('保存の素性と結果をホストへ上げる（V12 の ①②③）', () => {
  it('読み込みで保存先が上がり、保存で時刻が上がる', async () => {
    const seen: SaveStatus[] = [];
    const { registry } = await renderWithLoadedProject({
      onSaveStatusChange: (s: SaveStatus) => seen.push(s),
    });

    expect(seen[0]).toEqual({
      savePath: null,
      savedAtMs: null,
      autoSaveArmed: false,
      destinationRetracted: false,
      restoredFrom: null,
      autoSaveFailure: null,
    });
    const afterLoad = seen[seen.length - 1]!;
    expect(afterLoad.savePath).toBe(LOADED_PATH);
    expect(afterLoad.savedAtMs).toBeNull();

    await dispatchSaveConfirming(registry);

    await waitFor(() => {
      const afterSave = seen[seen.length - 1]!;
      expect(afterSave.savePath).toBe(LOADED_PATH);
      expect(afterSave.savedAtMs).not.toBeNull();
    });
  });

  it('保存できたら状態行に「保存しました（ファイル名）」が出る', async () => {
    const statusMessages = new StatusMessageStore();
    const { registry } = await renderWithLoadedProject({ statusMessages });

    await dispatchSaveConfirming(registry);

    await waitFor(() => {
      expect(statusMessages.get()?.text).toBe('保存しました（loaded.gimoza）');
      expect(statusMessages.get()?.tone).toBe('success');
    });
  });

  it('保存はできてバックアップが作れなかったら、保存できたことに続けて知らせる（B612）', async () => {
    const statusMessages = new StatusMessageStore();
    let tick: (() => void) | null = null;
    const { store, registry, api } = await renderWithLoadedProject({ statusMessages }, {
      save: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: LOADED_PATH, backupFailed: true })),
      onAutoSaveTick: vi.fn((cb: () => void) => { tick = cb; return () => {}; }),
    });

    await dispatchSaveConfirming(registry);
    const text = OVERWRITE_STRINGS.savedWithoutBackup('loaded.gimoza');
    await waitFor(() => expect(statusMessages.get()).toMatchObject({ text, tone: 'neutral' }));
    expect(text.startsWith('保存しました（loaded.gimoza）')).toBe(true);
    expect(store.getState().projectDirty).toBe(false);

    statusMessages.clear();
    await touch(store);
    await act(async () => { tick?.(); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
    expect(statusMessages.get()).toBeNull();
  });

  it('保存の途中で例外が起きたら、画面には理由の代わりの文を出し、元の文は診断ログに残す', async () => {
    const statusMessages = new StatusMessageStore();
    const logger = new DiagnosticLogger();
    const { registry } = await renderWithLoadedProject({ statusMessages, logger }, {
      save: vi.fn(async (): Promise<SaveResponse> => { throw new Error('bridge is gone'); }),
    });

    await dispatchSaveConfirming(registry);

    await waitFor(() => {
      expect(statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.failedWith(OVERWRITE_STRINGS.failedUnknownReason));
    });
    const [entry, ...rest] = logger.snapshot();
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ level: 'error', message: OVERWRITE_STRINGS.logException });
    expect(entry?.context.cause).toContain('bridge is gone');
  });

  it('書き込みに失敗したら理由が状態行に出る（OS の警告ボックスではなく）', async () => {
    const statusMessages = new StatusMessageStore();
    const alertSpy = vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      saveAs: vi.fn(
        async (): Promise<SaveResponse> => ({
          ok: false,
          reason: 'write-failed',
          message: 'ディスクがいっぱいです。',
        }),
      ),
    });
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        statusMessages={statusMessages}
      />,
    );

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });

    await waitFor(() => expect(statusMessages.get()?.tone).toBe('failure'));
    expect(statusMessages.get()?.text).toContain('ディスクがいっぱいです。');
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('保存をやめただけなら失敗にしない（中立の色味で出す）', async () => {
    const statusMessages = new StatusMessageStore();
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      saveAs: vi.fn(async (): Promise<SaveResponse> => ({ ok: false, reason: 'cancelled' })),
    });
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        statusMessages={statusMessages}
      />,
    );

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });

    await waitFor(() => expect(statusMessages.get()?.tone).toBe('neutral'));
    expect(statusMessages.get()?.text).toContain('ファイルは変更されていません');
  });

  it('プロジェクトを開き直すと直前の結果は消える（設計書 §H.5 の消える契機③）', async () => {
    const statusMessages = new StatusMessageStore();
    const { registry, api } = await renderWithLoadedProject({ statusMessages });
    await dispatchSaveConfirming(registry);
    await waitFor(() => expect(statusMessages.get()).not.toBeNull());

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(2));
    expect(statusMessages.get()).toBeNull();
  });
});

describe('上書き確認は排他（A1 / A2）— 確認したファイルと書かれるファイルが入れ替わらない', () => {
  it('確認を出している間に 2 回目の 保存 を押しても、ダイアログは 1 枚のまま（約束を孤児にしない）', async () => {
    // 2 枚目の確認が 1 枚目の resolve を上書きすると、1 個目の Promise が永久に解決しない。
    const { registry, api } = await renderWithLoadedProject();

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });

    expect(screen.getAllByTestId('overwrite-dialog')).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId('overwrite-confirm'));
    });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('overwrite-dialog')).not.toBeInTheDocument();
  });

  it('確認を出している間は 開く / ドラッグ＆ドロップ / 新規 が走らない（致命の根）', async () => {
    let handlers: FileDropHandlers | null = null;
    const { registry, api } = await renderWithLoadedProject({
      registerDropTarget: (h) => {
        handlers = h;
        return () => {};
      },
    });

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();

    const loadsBefore = (api.load as ReturnType<typeof vi.fn>).mock.calls.length;
    const drop = {
      preventDefault: () => {},
      dataTransfer: { files: [Object.assign(new File([], 'b.gimoza'), { path: '/tmp/b.gimoza' })] },
    } as unknown as React.DragEvent;
    for (const start of [
      () => registry.dispatch(COMMAND_ID.FileOpen),
      () => handlers!.onDrop(drop),
      () => registry.dispatch(COMMAND_ID.FileNew),
    ]) {
      await act(async () => {
        start();
      });
      expect(screen.queryByTestId('unsaved-modal-root')).not.toBeInTheDocument();
    }
    expect((api.load as ReturnType<typeof vi.fn>).mock.calls.length).toBe(loadsBefore);
    expect(api.loadDropped).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('overwrite-confirm'));
    });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
  });

  it('確認を出している間は自動保存のティックも走らない', async () => {
    let tick: (() => void) | null = null;
    const { registry, api } = await renderWithLoadedProject(
      {},
      {
        onAutoSaveTick: vi.fn((cb: () => void) => {
          tick = cb;
          return () => {};
        }),
      },
    );

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    await act(async () => {
      tick?.();
    });
    expect(api.save).not.toHaveBeenCalled();
  });

  it('確認の外（背景）を押しても何も起きない層が敷かれる（教訓 5.14）', async () => {
    const { registry } = await renderWithLoadedProject();
    expect(screen.queryByTestId('file-ops-backdrop')).not.toBeInTheDocument();
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    expect(screen.getByTestId('file-ops-backdrop')).toBeInTheDocument();
    expect(Number(screen.getByTestId('file-ops-backdrop').style.zIndex)).toBeGreaterThan(1000);
    screen.getByTestId('overwrite-cancel').focus();
    await userEvent.click(screen.getByTestId('file-ops-backdrop'));
    expect(screen.getByTestId('overwrite-cancel')).toHaveFocus();
    await act(async () => {
      fireEvent.click(screen.getByTestId('overwrite-cancel'));
    });
    expect(screen.queryByTestId('file-ops-backdrop')).not.toBeInTheDocument();
  });
});

describe('未保存警告の「保存して続行」（A3）', () => {
  it('どのファイルへ書くのかを押す前に見せる', async () => {
    const { registry } = await renderWithLoadedProject();
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    expect(screen.getByTestId('unsaved-destination')).toHaveTextContent(LOADED_PATH);
  });

  it('「保存して続行」も上書き確認を通る（この枝だけが素通りしていた）', async () => {
    const { registry, api } = await renderWithLoadedProject();
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('unsaved-save'));
    });

    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('overwrite-confirm'));
    });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
  });

  it('上書き確認で「やめる」を押したら、続行もしない（未保存のまま読み込みへ進まない）', async () => {
    const { registry, api } = await renderWithLoadedProject();
    const loadsBefore = (api.load as ReturnType<typeof vi.fn>).mock.calls.length;
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('unsaved-save'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('overwrite-cancel'));
    });

    expect(api.save).not.toHaveBeenCalled();
    expect((api.load as ReturnType<typeof vi.fn>).mock.calls.length).toBe(loadsBefore);
  });
});

describe('未保存警告を出す 6 経路すべてが同じ上書き確認を通る（A3）', () => {
  // 開く / 新規 / ドラッグ＆ドロップ / × / Alt+F4 / OS シャットダウン の 6 経路は、
  // **すべて runUnsavedGuard の同じ「保存して続行」の枝**を通る（教訓 5.6 同一フロー）。
  // 経路ごとに別のゲートを書いていないことを、入口の違う 4 つで実際に確かめる
  // （× / Alt+F4 / OS シャットダウンは main から見ると同じ close 要求なので、
  // registerWindowClose の 1 本で 3 経路ぶんになる）。

  it('開く', async () => {
    const { registry, api } = await renderWithLoadedProject();
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('unsaved-save'));
    });
    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();
  });

  it('新規', async () => {
    const { registry, api } = await renderWithLoadedProject();
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileNew);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('unsaved-save'));
    });
    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();
  });

  it('ドラッグ＆ドロップ', async () => {
    const { api } = await renderWithLoadedProject();
    const dropzone = screen.getByTestId('file-ops-dropzone');
    await act(async () => {
      fireEvent.drop(dropzone, {
        dataTransfer: { files: [Object.assign(new File([], 'x.gimoza'), { path: '/tmp/x.gimoza' })] },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('unsaved-save'));
    });
    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();
  });

  it('× / Alt+F4 / OS シャットダウン（main から見ると同じ close 要求）', async () => {
    let runGuard: (() => Promise<boolean>) | null = null;
    const { api } = await renderWithLoadedProject({
      registerWindowClose: (run: () => Promise<boolean>) => {
        runGuard = run;
        return () => {};
      },
    });
    expect(runGuard).not.toBeNull();
    let closed: boolean | undefined;
    await act(async () => {
      void runGuard!().then((v) => {
        closed = v;
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('unsaved-save'));
    });
    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('overwrite-cancel'));
    });
    await waitFor(() => expect(closed).toBe(false));
  });
});

describe('名前を付けて保存の「確認済み」判定は intent で決める（A7）', () => {
  it('既に保存先があるプロジェクトからの 名前を付けて保存 でも、以後は聞かれない', async () => {
    const { store, registry, api } = await renderWithLoadedProject(
      {},
      {
        saveAs: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/other.gimoza' })),
        save: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/other.gimoza' })),
      },
    );

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSaveAs);
    });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    await touch(store);
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    expect(screen.queryByTestId('overwrite-dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
  });
});

describe('保存完了の世代ガード（A6）', () => {
  it('保存中に別のプロジェクトを開いたら、その保存の結果は今の文書に書かない', async () => {
    const statusMessages = new StatusMessageStore();
    const seen: SaveStatus[] = [];
    let releaseLoad: ((r: LoadResponse) => void) | null = null;
    let releaseSave: ((r: SaveResponse) => void) | null = null;
    const { store, registry, api } = await renderWithLoadedProject(
      { statusMessages, onSaveStatusChange: (st: SaveStatus) => seen.push(st) },
      {
        load: vi
          .fn<() => Promise<LoadResponse>>()
          .mockImplementationOnce(async () => okLoad())
          .mockImplementationOnce(
            () =>
              new Promise<LoadResponse>((resolve) => {
                releaseLoad = resolve;
              }),
          ),
        save: vi
          .fn<() => Promise<SaveResponse>>()
          .mockImplementationOnce(async () => ({ ok: true, path: LOADED_PATH }))
          .mockImplementationOnce(
            () =>
              new Promise<SaveResponse>((resolve) => {
                releaseSave = resolve;
              }),
          ),
      },
    );

    await dispatchSaveConfirming(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));

    await touch(store);
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('unsaved-discard'));
    });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(2));

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));

    await act(async () => {
      releaseLoad?.(okLoad());
    });
    await waitFor(() => expect(seen[seen.length - 1]!.savedAtMs).toBeNull());

    await act(async () => {
      releaseSave?.({ ok: true, path: LOADED_PATH });
      await Promise.resolve();
    });
    await waitFor(() => expect(seen[seen.length - 1]!.savedAtMs).toBeNull());
    expect(statusMessages.get()).toBeNull();
  });
});
