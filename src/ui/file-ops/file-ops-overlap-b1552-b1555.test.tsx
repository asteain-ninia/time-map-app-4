// ファイル操作が重なったときの検査（B1552・B1554・B1555）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StoreApi } from 'zustand/vanilla';

import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { serialize, type DomainProject } from '../../domain/persistence/index';
import { createCommandResult } from '../../domain/command/result';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import {
  DEFAULT_APP_PREFS,
  type LoadResponse,
  type SaveResponse,
  type TimeMapApi,
} from '../../shell/ipc/contract';
import { createSessionStore, type SessionStore } from '../state/store';
import { CommandRegistry, COMMAND_ID } from '../shell/commands';
import { StatusMessageStore } from '../shell/status-message';
import { ADD_STRINGS } from '../add/strings';

import { FileOpsController } from './FileOpsController';
import { buildEmptyProject } from './save-context';
import { FILE_DROP_STRINGS, OVERWRITE_STRINGS } from './strings';

const CAL = getCalendar('gregorian');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeStore(): StoreApi<SessionStore<DomainProject>> {
  return createSessionStore<DomainProject>({ initialDomain: buildEmptyProject() });
}

function makeApi(overrides: Partial<TimeMapApi> = {}): TimeMapApi {
  return {
    save: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/p.gimoza' })),
    saveAs: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/p.gimoza' })),
    load: vi.fn(async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' })),
    loadDropped: vi.fn(async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' })),
    pathForDroppedFile: (file) => (file as { path?: string }).path ?? '',
    openImage: vi.fn(async () => ({ ok: false as const, reason: 'cancelled' as const })),
    onAutoSaveTick: vi.fn(() => () => {}),
    onCloseRequest: vi.fn(() => () => {}),
    appendLog: vi.fn(async () => {}),
    commitLoadedPath: vi.fn(async () => true),
    readAppPrefs: vi.fn(async () => DEFAULT_APP_PREFS),
    writeAppPrefs: vi.fn(async () => ({ ok: true as const, prefs: DEFAULT_APP_PREFS })),
    listBackups: vi.fn(async () => ({ basis: 'none' as const })),
    openBackup: vi.fn(async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' })),
    countBackupFeatures: vi.fn(async () => null),
    endBackupChoice: vi.fn(async () => {}),
    countBackups: vi.fn(async () => ({ basis: 'none' as const })),
    forgetSaveTarget: vi.fn(async () => {}),
    ...overrides,
  };
}

function oneTileDomain(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      {
        featureId: fid('a'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: timePointYear(1000), end: null, secondary: false },
          ],
        },
      },
    ],
  };
}

/** 保存の前の確認が出る文書。 */
function askingDomain(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      {
        featureId: fid('agg'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-agg-1000', [aggregate('agg')], []), start: timePointYear(1000), end: null, secondary: false },
          ],
        },
      },
      {
        featureId: fid('a'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: timePointYear(1000), end: null, secondary: false },
          ],
        },
      },
    ],
  };
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

describe('B1552: 読み込み中に始めた名前を付けて保存が前の文書を書かない', () => {
  it('読み込みが終わって文書が替わったら、保存先を選ぶ画面を出さずに中止を知らせる', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    let finishLoad!: (r: LoadResponse) => void;
    const api = makeApi({
      load: vi.fn(() => new Promise<LoadResponse>((resolve) => { finishLoad = resolve; })),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        statusMessages={statusMessages} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await act(async () => {
      finishLoad({
        ok: true,
        path: '/tmp/loaded.gimoza',
        manifest: serialize(buildEmptyProject()),
        baseMapImage: new Uint8Array(),
      });
    });
    await settle();
    expect(api.saveAs).not.toHaveBeenCalled();
    expect(statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.documentChanged);
  });

  it('読み込みをやめたら、頼んでいた保存は今の文書で進む', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let finishLoad!: (r: LoadResponse) => void;
    const api = makeApi({
      load: vi.fn(() => new Promise<LoadResponse>((resolve) => { finishLoad = resolve; })),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await act(async () => { finishLoad({ ok: false, reason: 'cancelled' }); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
  });
});

describe('B1554: 保存を続けて押しても、キャンセルの後に同じ確認・画面をもう一度出さない', () => {
  it('保存前の確認でキャンセルしたら、並んでいた2回目の保存も同じ確認を出さない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi();
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    await act(async () => { store.getState().applyCommandResult(askingDomain(), createCommandResult({})); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-cancel')); });
    await settle();
    expect(screen.queryByTestId('pre-save-dialog')).toBeNull();
    expect(api.save).not.toHaveBeenCalled();
    // キャンセルの後に改めて押した保存は、通常どおり確認を出す。
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-cancel')); });
  });

  it('保存先を選ぶ画面をキャンセルしたら、並んでいた2回目の名前を付けて保存も画面を出さない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const releases: ((r: SaveResponse) => void)[] = [];
    const api = makeApi({
      saveAs: vi.fn(() => new Promise<SaveResponse>((resolve) => { releases.push(resolve); })),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    await act(async () => { releases[0]!({ ok: false, reason: 'cancelled' }); });
    await settle();
    expect(api.saveAs).toHaveBeenCalledTimes(1);
  });
});

describe('B1555: 保存先を選ぶ画面が出ている間の新規作成・ドロップを遅れて実行しない', () => {
  async function renderWithHeldSaveAs(): Promise<{
    store: StoreApi<SessionStore<DomainProject>>;
    registry: CommandRegistry;
    api: TimeMapApi;
    statusMessages: StatusMessageStore;
    releases: ((r: SaveResponse) => void)[];
  }> {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    const releases: ((r: SaveResponse) => void)[] = [];
    const api = makeApi({
      load: vi.fn(async (): Promise<LoadResponse> => ({
        ok: true,
        path: '/tmp/loaded.gimoza',
        manifest: serialize(oneTileDomain()),
        baseMapImage: new Uint8Array(),
      })),
      saveAs: vi.fn(() => new Promise<SaveResponse>((resolve) => { releases.push(resolve); })),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        statusMessages={statusMessages} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(store.getState().domain.histories).toHaveLength(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    return { store, registry, api, statusMessages, releases };
  }

  it('新規作成はその場で断り、保存が終わった後にも実行しない', async () => {
    const { store, registry, statusMessages, releases } = await renderWithHeldSaveAs();
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    expect(statusMessages.get()?.text).toBe(ADD_STRINGS.saveNavigationNotApplied('other'));
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/p.gimoza' }); });
    await settle();
    expect(store.getState().domain.histories).toHaveLength(1);
  });

  it('落としたファイルはその場で断り、保存が終わった後にも開かない', async () => {
    const { api, statusMessages, releases } = await renderWithHeldSaveAs();
    await act(async () => {
      fireEvent.drop(screen.getByTestId('file-ops-dropzone'), {
        dataTransfer: { files: [Object.assign(new File([], 'b.gimoza'), { path: '/tmp/b.gimoza' })] },
      });
    });
    expect(statusMessages.get()?.text).toBe(FILE_DROP_STRINGS.blockedByDialog);
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/p.gimoza' }); });
    await settle();
    expect(api.loadDropped).not.toHaveBeenCalled();
  });
});
