import type React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StoreApi } from 'zustand/vanilla';

// 再び修復を求める画面を確認するため、最初の修復だけでは食い違いが残るようにする。
const applyOutcomeQueue: unknown[] = [];
vi.mock('./repair-flow', async (importActual) => {
  const actual = await importActual<typeof import('./repair-flow')>();
  return {
    ...actual,
    applyChosenRepairs: vi.fn((...args: unknown[]) =>
      applyOutcomeQueue.length > 0
        ? applyOutcomeQueue.shift()
        : (actual.applyChosenRepairs as (...a: never[]) => unknown)(...(args as never[])),
    ),
  };
});

import { getCalendar } from '../../domain/time/calendar';
import {
  checkConsistency,
  detectRecordsOutsideOwnSeries,
  projectsEqual,
  REPAIR_OPTION,
  serialize,
  type Manifest,
} from '../../domain/persistence/index';
import type { DomainProject } from '../../domain/persistence/index';
import { PERSISTENCE_MESSAGES } from '../../domain/persistence/messages';
import {
  DEFAULT_APP_PREFS,
  type BackupCount,
  type BackupEntry,
  type BackupListing,
  type LoadResponse,
  type OpenImageResponse,
  type SaveRequest,
  type SaveResponse,
  type TimeMapApi,
} from '../../shell/ipc/contract';

import { createSessionStore, type SessionStore } from '../state/store';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';
import { CommandRegistry, COMMAND_ID } from '../shell/commands';

import {
  FileOpsController,
  type FileDropHandlers,
  type DropTargetHook,
  type WindowCloseHook,
  type BasemapReplaceHook,
} from './FileOpsController';
import { REPLACED_BASEMAP_SOURCE } from './basemap-replace';
import { BasemapStaging } from './basemap-staging';
import { PRESET_BASEMAP_ID } from '../../domain/basemap/index';
import { buildEmptyProject, type SaveStatus } from './save-context';
import { REPAIR_OUTCOME } from './repair-flow';
import { BASEMAP_ASPECT_STRINGS, CLOSE_REFUSED_STRINGS, FILE_DROP_STRINGS, INCONSISTENCY_LABEL_TEXT, OVERWRITE_STRINGS, REPAIR_STRINGS } from './strings';
import { STATUS_TONE, StatusMessageStore } from '../shell/status-message';
import { createCommandResult } from '../../domain/command/result';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';

const CAL = getCalendar('gregorian');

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

function makeStore(): StoreApi<SessionStore<DomainProject>> {
  return createSessionStore<DomainProject>({ initialDomain: buildEmptyProject() });
}

function makeApi(overrides: Partial<TimeMapApi> = {}): TimeMapApi {
  const SAVE_AS_PATH = '/tmp/p.gimoza';
  let mainTarget: string | null = null;
  let staged: { readonly token: string; readonly path: string; readonly restored: boolean } | null = null;
  const stageFrom = (res: LoadResponse): LoadResponse => {
    if (res.ok && res.commitToken !== undefined) {
      staged = { token: res.commitToken, path: res.path, restored: res.restoredFrom !== undefined };
    }
    return res;
  };
  const merged: TimeMapApi = {
    save: vi.fn(async (): Promise<SaveResponse> => {
      mainTarget ??= SAVE_AS_PATH;
      return { ok: true, path: mainTarget };
    }),
    saveAs: vi.fn(async (): Promise<SaveResponse> => {
      mainTarget = SAVE_AS_PATH;
      return { ok: true, path: SAVE_AS_PATH };
    }),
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
    forgetSaveTarget: vi.fn(async () => {
      mainTarget = null;
      staged = null;
    }),
    onCloseRequest: vi.fn(() => () => {}),
    appendLog: vi.fn(async () => {}),
    openImage: vi.fn(async (): Promise<OpenImageResponse> => ({ ok: false, reason: 'cancelled' })),
    commitLoadedPath: vi.fn(async (token: string) => {
      if (staged === null || staged.token !== token) return false;
      mainTarget = staged.restored ? null : staged.path;
      staged = null;
      return true;
    }),
    ...overrides,
  };
  const { load, loadDropped, openBackup } = merged;
  return {
    ...merged,
    load: vi.fn(async () => stageFrom(await load())),
    loadDropped: vi.fn(async (p: string) => stageFrom(await loadDropped(p))),
    openBackup: vi.fn(async (id: string) => stageFrom(await openBackup(id))),
  };
}

function picked(bytes: Uint8Array): OpenImageResponse {
  return { ok: true, bytes };
}

/** A minimal valid PNG header (sig + IHDR 4096×2048) that passes the image guard. */
function validPng(): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.set([0x00, 0x00, 0x00, 0x0d], 8);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  b.set([0x00, 0x00, 0x10, 0x00], 16); // width 4096
  b.set([0x00, 0x00, 0x08, 0x00], 20); // height 2048
  return b;
}

function okLoad(): LoadResponse {
  const manifest: Manifest = serialize(buildEmptyProject());
  return { ok: true, path: '/tmp/loaded.gimoza', manifest, baseMapImage: new Uint8Array() };
}

afterEach(() => {
  applyOutcomeQueue.length = 0;
  vi.clearAllMocks();
});

async function touch(store: StoreApi<SessionStore<DomainProject>>): Promise<void> {
  await act(async () => {
    store.getState().updateProjectSetting('gridVisible', !store.getState().projectSettings.gridVisible);
  });
}

// 上書きの確認を待つ間は保存が終わらないので、表示されたら答える。
async function dispatchSave(
  reg: CommandRegistry,
  edited?: StoreApi<SessionStore<DomainProject>>,
): Promise<void> {
  if (edited !== undefined) await touch(edited);
  await act(async () => {
    reg.dispatch(COMMAND_ID.FileSave);
  });
  const confirm = screen.queryAllByTestId('overwrite-confirm')[0];
  if (confirm !== undefined) {
    await act(async () => {
      fireEvent.click(confirm);
    });
  }
}

describe('保存中の編集は dirty を失わない (finding 2: lost-edit guard)', () => {
  it('初回保存中に編集してもう一度保存すると、決まった保存先に編集分を書く', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let finish!: (result: SaveResponse) => void;
    const api = makeApi({
      saveAs: vi.fn(() => new Promise<SaveResponse>((resolve) => { finish = resolve; })),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await dispatchSave(registry);
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledOnce());
    await touch(store);
    await dispatchSave(registry);
    expect(api.save).not.toHaveBeenCalled();
    await act(async () => { finish({ ok: true, path: '/tmp/p.gimoza' }); });
    expect(api.saveAs).toHaveBeenCalledOnce();
    expect(api.save).toHaveBeenCalledOnce();
    expect(vi.mocked(api.save).mock.calls[0]![0].manifest)
      .not.toEqual(vi.mocked(api.saveAs).mock.calls[0]![0].manifest);
    expect(store.getState().projectDirty).toBe(false);
  });

  it('an edit landing DURING the async save keeps projectDirty after onSaved', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let resolveSave!: (r: SaveResponse) => void;
    const saveAs = vi.fn(
      () => new Promise<SaveResponse>((resolve) => { resolveSave = resolve; }),
    );
    const api = makeApi({ saveAs });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    act(() => { store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    await dispatchSave(registry);
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));

    act(() => { store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({})); });

    await act(async () => { resolveSave({ ok: true, path: '/tmp/p.gimoza' }); });

    await waitFor(() => expect(store.getState().projectDirty).toBe(true));
  });

  it('a project-SETTING change landing DURING the async save keeps projectDirty (settings half of the lost-edit guard)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let resolveSave!: (r: SaveResponse) => void;
    const saveAs = vi.fn(
      () => new Promise<SaveResponse>((resolve) => { resolveSave = resolve; }),
    );
    const api = makeApi({ saveAs });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    act(() => { store.getState().updateProjectSetting('zoomMax', 20); });
    expect(store.getState().projectDirty).toBe(true);
    await dispatchSave(registry);
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));

    act(() => { store.getState().updateProjectSetting('zoomMax', 35); });

    await act(async () => { resolveSave({ ok: true, path: '/tmp/p.gimoza' }); });

    await waitFor(() => expect(store.getState().projectDirty).toBe(true));
    expect(store.getState().projectSettings.zoomMax).toBe(35);
  });

  it('saves are serialized: 保存A→設定変更→保存B→A完了 does not clear dirty against B (interleave guard)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const resolvers: Array<(r: SaveResponse) => void> = [];
    const save = vi.fn(
      () => new Promise<SaveResponse>((resolve) => { resolvers.push(resolve); }),
    );
    // Pre-establish a save path so 保存 routes to save (not saveAs).
    const api = makeApi({ save });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    act(() => { store.getState().updateProjectSetting('zoomMax', 20); });
    await dispatchSave(registry);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    act(() => { store.getState().updateProjectSetting('zoomMax', 30); });
    await dispatchSave(registry);
    expect(save).toHaveBeenCalledTimes(1); // B is queued behind A, not started

    await act(async () => { resolvers[0]!({ ok: true, path: '/tmp/p.gimoza' }); });
    expect(store.getState().projectDirty).toBe(true);

    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await act(async () => { resolvers[1]!({ ok: true, path: '/tmp/p.gimoza' }); });
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
  });

  it('a save with NO concurrent edit clears dirty (normal path)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi();
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    act(() => { store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    await dispatchSave(registry);
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
  });
});

describe('キュー済み保存の宛先は直列化「実行時」に再評価する (HIGH-1: dispatch 時固定の data-loss 回帰)', () => {
  it('保存先の確定の返事を待つ間に保存A・保存B → 確定が失敗して取り下げ → A は saveAs、B は A が決めた先へ', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const save = vi.fn(async () => ({ ok: true as const, path: '/tmp/saveas.gimoza' }));
    let releaseSaveAs!: (r: SaveResponse) => void;
    const saveAs = vi.fn(() => new Promise<SaveResponse>((resolve) => { releaseSaveAs = resolve; }));
    let rejectCommit!: (e: unknown) => void;
    const commitLoadedPath = vi.fn(
      () => new Promise<boolean>((_resolve, reject) => { rejectCommit = reject; }),
    );
    const load = vi.fn(async (): Promise<LoadResponse> => ({
      ok: true,
      path: '/tmp/a.gimoza',
      manifest: serialize(buildEmptyProject()),
      baseMapImage: new Uint8Array(),
      commitToken: 'tok-a',
    }));
    const api = makeApi({ save, saveAs, load, commitLoadedPath });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(commitLoadedPath).toHaveBeenCalledWith('tok-a'));

    await dispatchSave(registry, store);
    await dispatchSave(registry, store);
    expect(save).not.toHaveBeenCalled();
    expect(saveAs).not.toHaveBeenCalled();

    await act(async () => { rejectCommit(new Error('commit failed')); await Promise.resolve(); });

    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));
    await touch(store);
    await act(async () => { releaseSaveAs({ ok: true, path: '/tmp/saveas.gimoza' }); });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(saveAs.mock.invocationCallOrder[0]!).toBeLessThan(save.mock.invocationCallOrder[0]!);
  });

  it('保存A in-flight → 保存B キュー → 新規: 新規は保存が終わるのを待ち、新規の中身をどこへも書かない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const saveResolvers: Array<(r: SaveResponse) => void> = [];
    const saveReqs: SaveRequest[] = [];
    const save = vi.fn((req: SaveRequest) => {
      saveReqs.push(req);
      return new Promise<SaveResponse>((resolve) => { saveResolvers.push(resolve); });
    });
    const load = vi.fn(async (): Promise<LoadResponse> => ({
      ok: true,
      path: '/tmp/a.gimoza',
      manifest: serialize(oneTileDomain()),
      baseMapImage: new Uint8Array(),
      commitToken: 'tok-a',
    }));
    const api = makeApi({ save, load });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    await dispatchSave(registry, store);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await dispatchSave(registry, store);

    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull();
    await act(async () => { saveResolvers[0]!({ ok: true, path: '/tmp/a.gimoza' }); });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await act(async () => { saveResolvers[1]!({ ok: true, path: '/tmp/a.gimoza' }); });

    await waitFor(() => expect(store.getState().domain.histories).toHaveLength(0));
    expect(saveReqs.map((r) => r.manifest.histories.length)).toEqual([1, 1]);
    expect(api.saveAs).not.toHaveBeenCalled();
  });
});

describe('読み込み: same flow, reflects into the U16 store (受け入れ基準 1/3 / 教訓 5.6)', () => {
  it('a clean Open reaches U15 load and reflects the project (no warning)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => okLoad()) });
    const reflect = vi.spyOn(store.getState(), 'reflectLoadedProject');
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    // Empty-project manifest ⇒ empty consistency report ⇒ ReflectDirect (no modal).
    await waitFor(() => expect(reflect).toHaveBeenCalledTimes(1));
    expect(store.getState().projectDirty).toBe(false);
    expect(screen.queryByTestId('unsaved-modal-root')).not.toBeInTheDocument();
    expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument();
  });
});

describe('未保存警告ダイアログ (FR-107 / 受け入れ基準 2)', () => {
  it('dirty Open opens the 3-choice warning; キャンセル aborts the load', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => okLoad()) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    // Simulate a domain edit: swap the domain reference (any edit path does this),
    // which re-arms dirty on the RESULT STATE (教訓 5.6).
    act(() => {
      store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({}));
    });

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() => expect(screen.getByTestId('unsaved-modal-root')).toBeInTheDocument());
    expect(screen.getByTestId('unsaved-save')).toBeInTheDocument();
    expect(screen.getByTestId('unsaved-discard')).toBeInTheDocument();
    expect(screen.getByTestId('unsaved-cancel')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    await waitFor(() =>
      expect(screen.queryByTestId('unsaved-modal-root')).not.toBeInTheDocument(),
    );
    expect(api.load).not.toHaveBeenCalled();
  });

  it('a project-SETTING change alone arms the unsaved warning on Open (受け入れ基準 2 / 単一基準)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => okLoad()) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    act(() => {
      store.getState().updateProjectSetting('zoomMax', 25);
    });
    expect(store.getState().projectDirty).toBe(true);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() => expect(screen.getByTestId('unsaved-modal-root')).toBeInTheDocument());
    expect(api.load).not.toHaveBeenCalled();
  });

  it('the quit guard also sees a settings-only change (受け入れ基準 2 三経路)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi();
    let runGuard: (() => Promise<boolean>) | null = null;
    const registerWindowClose: WindowCloseHook = (g) => {
      runGuard = g;
      return () => {};
    };
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        registerWindowClose={registerWindowClose}
      />,
    );

    act(() => {
      store.getState().updateProjectSetting('zoomMax', 25);
    });
    expect(runGuard).not.toBeNull();
    let resolved: boolean | null = null;
    await act(async () => {
      void runGuard!().then((v) => {
        resolved = v;
      });
    });
    await waitFor(() => expect(screen.getByTestId('unsaved-modal-root')).toBeInTheDocument());
    expect(resolved).toBeNull(); // still awaiting the user's choice, not auto-closed
    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    await waitFor(() => expect(resolved).toBe(false));
  });

  it('dirty Open → 保存せず続行 proceeds with the load (受け入れ基準 2)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => okLoad()) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    act(() => {
      store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({}));
    });
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() => expect(screen.getByTestId('unsaved-modal-root')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('unsaved-discard'));
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
  });
});

describe('ドラッグ＆ドロップ読み込み: same flow as the menu load (FR-105 / 教訓 5.6)', () => {
  it('exposes the drop handlers to the host (the real, pointer-active drop target)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const loadDropped = vi.fn(async () => okLoad());
    const api = makeApi({ loadDropped });
    const reflect = vi.spyOn(store.getState(), 'reflectLoadedProject');

    let handlers: FileDropHandlers | null = null;
    const registerDropTarget: DropTargetHook = (h) => {
      handlers = h;
      return () => {};
    };
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        registerDropTarget={registerDropTarget}
      />,
    );

    expect(handlers).not.toBeNull();
    const dropEvent = {
      preventDefault: vi.fn(),
      dataTransfer: {
        files: [Object.assign(new File([], 'p.gimoza'), { path: '/abs/p.gimoza' })],
      },
    };
    await act(async () => {
      handlers!.onDrop(dropEvent as unknown as React.DragEvent);
    });
    expect(dropEvent.preventDefault).toHaveBeenCalled();
    await waitFor(() => expect(loadDropped).toHaveBeenCalledWith('/abs/p.gimoza'));
    await waitFor(() => expect(reflect).toHaveBeenCalledTimes(1));
  });
});

async function expectFocusStaysOnBackdropPress(rootTestId: string): Promise<void> {
  const root = screen.getByTestId(rootTestId);
  const button = within(root).getAllByRole('button').find((b) => !b.hasAttribute('disabled'))!;
  button.focus();
  await userEvent.click(screen.getByTestId('file-ops-backdrop'));
  expect(button).toHaveFocus();
  button.blur();
  await userEvent.click(screen.getByTestId('file-ops-backdrop'));
  expect(root.contains(document.activeElement)).toBe(true);
}

describe('自動修復オプション UI (FR-106 / 受け入れ基準 3)', () => {
  it('a load with inconsistencies opens the repair modal', async () => {
    // A manifest that deserializes to a project with a missing-vertex reference.
    const store = makeStore();
    const registry = new CommandRegistry();
    const broken = brokenLoad();
    const api = makeApi({ load: vi.fn(async () => broken) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    await expectFocusStaysOnBackdropPress('repair-modal-root');
    fireEvent.click(screen.getByTestId('repair-abort'));
    await waitFor(() =>
      expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument(),
    );
  });

  async function chooseAllAndApply(): Promise<void> {
    for (const radio of screen.queryAllByRole('radio')) {
      fireEvent.click(radio);
    }
    await act(async () => {
      fireEvent.click(screen.getByTestId('repair-apply'));
    });
  }

  it('BUG #2: a first Unresolved re-opens the dialog WITH the unresolved banner (live flow)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => brokenLoad()) });
    applyOutcomeQueue.push(
      { outcome: REPAIR_OUTCOME.Unresolved, project: buildEmptyProject(), remaining: { ok: false, inconsistencies: [{ kind: 'shape-preservation', featureIds: [], featureNames: ['A'], detail: 'x' }] } },
    );
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    expect(screen.queryByTestId('repair-unresolved')).not.toBeInTheDocument();

    await chooseAllAndApply();
    await waitFor(() =>
      expect(screen.getByTestId('repair-unresolved')).toHaveTextContent(REPAIR_STRINGS.unresolved),
    );
  });

  it('BUG #5: BOTH attempts Unresolved → the load aborts with a notice (no silent success)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => brokenLoad()) });
    const reflect = vi.spyOn(store.getState(), 'reflectLoadedProject');
    const alertSpy = vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    const stillBroken = { ok: false as const, inconsistencies: [{ kind: 'shape-preservation' as const, featureIds: [], featureNames: ['A'], detail: 'x' }] };
    applyOutcomeQueue.push(
      { outcome: REPAIR_OUTCOME.Unresolved, project: buildEmptyProject(), remaining: stillBroken },
      { outcome: REPAIR_OUTCOME.Unresolved, project: buildEmptyProject(), remaining: stillBroken },
    );
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    await chooseAllAndApply(); // 1st apply Unresolved → retry dialog opens
    await waitFor(() => expect(screen.getByTestId('repair-unresolved')).toBeInTheDocument());
    await chooseAllAndApply(); // 2nd apply ALSO Unresolved → explicit abort

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(REPAIR_STRINGS.abortedUnresolved));
    expect(reflect).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument(),
    );
    alertSpy.mockRestore();
  });
});

describe('ズーム制限を U17 へ供給 (FR-10 / 受け入れ基準 5)', () => {
  it('supplies the current clamp range on mount and on settings change', () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const supplyZoomRange = vi.fn();
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={makeApi()}
        calendar={CAL}
        supplyZoomRange={supplyZoomRange}
      />,
    );
    expect(supplyZoomRange).toHaveBeenCalledWith({ minZoom: 1, maxZoom: 50 });

    act(() => {
      store.getState().updateProjectSetting('zoomMax', 25);
    });
    expect(supplyZoomRange).toHaveBeenLastCalledWith({ minZoom: 1, maxZoom: 25 });
  });
});

describe('プロジェクト設定の永続化 + ロード時反映 (二重真実源 回帰)', () => {

  it('地物が全部無くなった頂点の吸着の書き置きは、ファイルに書かず、編集中の記録には残す（B500）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const saved: Manifest[] = [];
    const saveAs = vi.fn(async (req: SaveRequest): Promise<SaveResponse> => {
      saved.push(req.manifest);
      return { ok: true, path: '/tmp/p.gimoza' };
    });
    render(<FileOpsController store={store} registry={registry} api={makeApi({ saveAs })} calendar={CAL} />);
    const tile = oneTileDomain();
    const present = [...tile.histories[0]!.series.entries[0]!.anchor.snapshot.vertices.byId.keys()][0]!;
    const kept = { at: timePointYear(100), from: present, to: asVertexId('moved'), trackedBefore: null };
    const orphan = { at: timePointYear(100), from: asVertexId('gone-1'), to: asVertexId('gone-2'), trackedBefore: null };
    act(() => { store.setState({ domain: { ...tile, snapMarks: [kept, orphan] } }); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));
    expect(saved[0]!.snapMarks?.map((m) => m.to)).toEqual(['moved']);
    expect(store.getState().domain.snapMarks).toEqual([kept, orphan]);
  });

  it('a settings-panel change is SERIALIZED into the saved manifest (save の取りこぼし防止)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let savedManifest: Manifest | null = null;
    const saveAs = vi.fn(async (req: SaveRequest): Promise<SaveResponse> => {
      savedManifest = req.manifest;
      return { ok: true, path: '/tmp/p.gimoza' };
    });
    const api = makeApi({ saveAs });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    act(() => {
      store.getState().updateProjectSetting('gridSpacingDeg', 30);
      store.getState().updateProjectSetting('zoomMax', 25);
      store.getState().updateProjectSetting('areaLabelOccupancyThreshold', 0.5);
    });

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave); // fresh project → saveAs
    });
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));

    expect(savedManifest).not.toBeNull();
    expect(savedManifest!.ui?.project.gridSpacingDeg).toBe(30);
    expect(savedManifest!.ui?.project.zoomMax).toBe(25);
    expect(savedManifest!.ui?.project.areaLabelOccupancyThreshold).toBe(0.5);
  });

  it('saved settings ROUND-TRIP through a re-load into the store (load 反映)', async () => {
    const storeA = makeStore();
    const registryA = new CommandRegistry();
    let savedManifest: Manifest | null = null;
    const apiA = makeApi({
      saveAs: vi.fn(async (req: SaveRequest) => {
        savedManifest = req.manifest;
        return { ok: true as const, path: '/tmp/p.gimoza' };
      }),
    });
    render(<FileOpsController store={storeA} registry={registryA} api={apiA} calendar={CAL} />);
    act(() => {
      storeA.getState().updateProjectSetting('zoomMax', 25);
      storeA.getState().updateAppSetting('renderFps', 30);
    });
    await dispatchSave(registryA);
    await waitFor(() => expect(savedManifest).not.toBeNull());
    cleanup();

    expect(JSON.stringify(savedManifest)).not.toContain('renderFps');

    const storeB = makeStore();
    const registryB = new CommandRegistry();
    expect(storeB.getState().projectSettings.zoomMax).toBe(50); // default before load
    expect(storeB.getState().appSettings.renderFps).toBe(60);
    const apiB = makeApi({
      load: vi.fn(async () => ({
        ok: true as const,
        path: '/tmp/p.gimoza',
        manifest: savedManifest!,
        baseMapImage: new Uint8Array(),
      })),
    });
    render(<FileOpsController store={storeB} registry={registryB} api={apiB} calendar={CAL} />);

    await act(async () => registryB.dispatch(COMMAND_ID.FileOpen));
    await waitFor(() => expect(storeB.getState().projectSettings.zoomMax).toBe(25));
    expect(storeB.getState().appSettings.renderFps).toBe(60);
    expect(storeB.getState().projectDirty).toBe(false);
  });

  it('loading another project REPLACES the previous project settings (持ち越し防止)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    act(() => {
      store.getState().updateProjectSetting('zoomMax', 9999);
      store.getState().markProjectSaved();
    });
    expect(store.getState().projectSettings.zoomMax).toBe(9999);

    const loaded = buildEmptyProject();
    const loadedWithUi: DomainProject = {
      ...loaded,
      uiSettings: {
        project: { ...loaded.uiSettings.project, zoomMax: 12 },
      },
    };
    const api = makeApi({
      load: vi.fn(async () => ({
        ok: true as const,
        path: '/tmp/other.gimoza',
        manifest: serialize(loadedWithUi),
        baseMapImage: new Uint8Array(),
      })),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => registry.dispatch(COMMAND_ID.FileOpen));
    await waitFor(() => expect(store.getState().projectSettings.zoomMax).toBe(12));
  });

  it('loading a project replaces EVERY setting, not only the ones that differ from the defaults (持ち越し防止)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    act(() => {
      store.getState().updateProjectSetting('zoomMax', 9999);
      store.getState().updateProjectSetting('gridSpacingDeg', 1.5);
      store.getState().updateProjectSetting('timelineMinYear', -500);
      store.getState().updateProjectSetting('timelineMaxYear', 500);
      store.getState().updateAppSetting('renderFps', 15);
      store.getState().markProjectSaved();
    });
    expect(store.getState().projectSettings.zoomMax).toBe(9999);
    expect(store.getState().appSettings.renderFps).toBe(15);

    const api = makeApi({
      load: vi.fn(async () => ({
        ok: true as const,
        path: '/tmp/defaults.gimoza',
        manifest: serialize(buildEmptyProject()),
        baseMapImage: new Uint8Array(),
      })),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => registry.dispatch(COMMAND_ID.FileOpen));
    await waitFor(() => expect(store.getState().projectSettings.zoomMax).toBe(DEFAULT_PROJECT_SETTINGS.zoomMax));
    const s = store.getState();
    expect(s.projectSettings.gridSpacingDeg).toBe(DEFAULT_PROJECT_SETTINGS.gridSpacingDeg);
    expect(s.projectSettings.timelineMinYear).toBe(DEFAULT_PROJECT_SETTINGS.timelineMinYear);
    expect(s.projectSettings.timelineMaxYear).toBe(DEFAULT_PROJECT_SETTINGS.timelineMaxYear);
    expect(s.appSettings.renderFps).toBe(15);
    expect(s.timelineMin).toEqual(timePointYear(DEFAULT_PROJECT_SETTINGS.timelineMinYear));
    expect(s.timelineMax).toEqual(timePointYear(DEFAULT_PROJECT_SETTINGS.timelineMaxYear));
    expect(s.projectDirty).toBe(false);
  });
});

describe('自動保存ティックの購読 (FR-108 / 受け入れ基準 3 — BUG #5)', () => {
  it('subscribes to onAutoSaveTick on mount and detaches on unmount', () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const unsubscribe = vi.fn();
    const onAutoSaveTick = vi.fn(() => unsubscribe);
    const api = makeApi({ onAutoSaveTick });
    const view = render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL} />,
    );
    expect(onAutoSaveTick).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('保存先が未確定なら、ティックはネイティブの保存ダイアログを勝手に開かない (A4-a)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let fireTick: (() => void) | null = null;
    const onAutoSaveTick = vi.fn((listener: () => void) => {
      fireTick = listener;
      return () => {};
    });
    const api = makeApi({ onAutoSaveTick });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    expect(fireTick).not.toBeNull();
    await act(async () => {
      fireTick!();
    });
    expect(api.saveAs).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
  });

  it('the tick saves to the current path once the project has one (auto-save loop closes)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let fireTick: (() => void) | null = null;
    const api = makeApi({ onAutoSaveTick: vi.fn((l: () => void) => { fireTick = l; return () => {}; }) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    // 変更がないと自動保存は書き込まない。
    await act(async () => { fireTick!(); });
    expect(api.save).not.toHaveBeenCalled();

    await act(async () => {
      store.getState().updateProjectSetting('gridVisible', false);
    });
    await act(async () => { fireTick!(); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.saveAs).toHaveBeenCalledTimes(1);
  });

  it('名前を付けて保存の画面を開いている間に来た自動保存は見送り、キャンセル直後に元のファイルへ書かない（B1532）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let fireTick: (() => void) | null = null;
    let finishSaveAs: ((res: SaveResponse) => void) | null = null;
    let saveAsCalls = 0;
    const api = makeApi({
      onAutoSaveTick: vi.fn((l: () => void) => { fireTick = l; return () => {}; }),
      saveAs: vi.fn((): Promise<SaveResponse> => {
        saveAsCalls += 1;
        if (saveAsCalls === 1) return Promise.resolve({ ok: true, path: '/tmp/p.gimoza' });
        return new Promise((resolve) => { finishSaveAs = resolve; });
      }),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    await act(async () => {
      store.getState().updateProjectSetting('gridVisible', false);
    });

    // 保存先の画面を開いたまま、自動保存の時刻が来る。
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(2));
    await act(async () => { fireTick!(); });
    // キャンセルする。待っていた自動保存が元のファイルへ書いてはいけない。
    await act(async () => { finishSaveAs!({ ok: false, reason: 'cancelled' }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(api.save).not.toHaveBeenCalled();

    // 次の時刻には、変更が自動保存される。
    await act(async () => { fireTick!(); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));

    // 保存が成功した後も、その後の変更の自動保存は止まらない。
    await act(async () => {
      store.getState().updateProjectSetting('gridVisible', true);
    });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(3));
    await act(async () => { finishSaveAs!({ ok: true, path: '/tmp/q.gimoza' }); });
    await act(async () => {
      store.getState().updateProjectSetting('gridVisible', false);
    });
    await act(async () => { fireTick!(); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
  });
});

describe('変更の無い上書き保存は書かない', () => {
  async function renderLoaded(load: () => Promise<LoadResponse>, path = '/tmp/loaded.gimoza'): Promise<{
    store: StoreApi<SessionStore<DomainProject>>;
    registry: CommandRegistry;
    api: TimeMapApi;
    statusMessages: StatusMessageStore;
  }> {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    const api = makeApi({
      load: vi.fn(load),
      save: vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path })),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL} statusMessages={statusMessages} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    return { store, registry, api, statusMessages };
  }

  async function settle(): Promise<void> {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  }

  it('開いたまま何も変えずに保存: 上書きの確認も出さず、書かずに「変更はありません」と言う', async () => {
    const { store, registry, api, statusMessages } = await renderLoaded(async () => okLoad());
    expect(store.getState().projectDirty).toBe(false);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await settle();
    expect(screen.queryByTestId('overwrite-confirm')).toBeNull();
    expect(api.save).not.toHaveBeenCalled();
    expect(api.saveAs).not.toHaveBeenCalled();
    expect(statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.noChanges);
  });

  it('一度保存したあと、何も変えずにもう一度保存しても書かない', async () => {
    const { store, registry, api } = await renderLoaded(async () => okLoad());
    await act(async () => { store.getState().updateProjectSetting('gridVisible', false); });
    await dispatchSave(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await settle();
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it('保存の途中で取り消した: 書き終わったあとの保存は、いまの中身で書き直す', async () => {
    const releases: ((r: SaveResponse) => void)[] = [];
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      load: vi.fn(async () => okLoad()),
      save: vi.fn(() => new Promise<SaveResponse>((resolve) => { releases.push(resolve); })),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    const a = store.getState().domain;
    await act(async () => { store.getState().applyCommandResult({ ...a }, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);
    await dispatchSave(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await act(async () => { store.getState().applyUndoRedoResult(a, createCommandResult({})); });
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await waitFor(() => expect(store.getState().projectDirty).toBe(true));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
  });

  it('中身が同じで印だけが立っているときの Ctrl+S: 書かずに「変更はありません」と言い、未保存の印を下ろす', async () => {
    const { store, registry, api, statusMessages } = await renderLoaded(async () => okLoad());
    await act(async () => { store.getState().markBaseMapBytesDirty(); });
    expect(store.getState().projectDirty).toBe(true);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    expect(statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.noChanges);
    expect(api.save).not.toHaveBeenCalled();
    expect(store.getState().projectDirty).toBe(false);
  });

  it('中身が同じで印だけが立っているときの未保存の確認で［保存して続行］: 書かずに先へ進む（同じ確認を出し続けない）', async () => {
    const { store, registry, api } = await renderLoaded(async () => okLoad());
    await act(async () => { store.getState().markBaseMapBytesDirty(); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    await act(async () => { fireEvent.click(screen.getByTestId('unsaved-save')); });
    const confirm = screen.queryByTestId('overwrite-confirm');
    if (confirm !== null) await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(api.forgetSaveTarget).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull();
    expect(api.save).not.toHaveBeenCalled();
    expect(store.getState().projectDirty).toBe(false);
  });

  it('名前を付けて保存は、変更が無くても今までどおり書く', async () => {
    const { registry, api } = await renderLoaded(async () => okLoad());
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
  });

  it('修復して開いた直後は、印が無くても上書き保存で書く（直した中身はまだファイルに無い）', async () => {
    const { registry, api } = await renderLoaded(async () => brokenLoad(), '/tmp/broken.gimoza');
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId('repair-apply')); });
    await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument());
    await dispatchSave(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await settle();
    expect(api.save).toHaveBeenCalledTimes(1);
  });
});

describe('file-ops エントリは相互排他: ダイアログ表示中の並行コマンドを握り潰さない (5th bughunt #1/#2/#3)', () => {
  it('#2 [data-loss]: 進行中の読み込み(transport await)中の2つ目の読み込みはドロップされる（並行 load の直列化）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let resolveLoad!: (r: LoadResponse) => void;
    const load = vi.fn(() => new Promise<LoadResponse>((res) => { resolveLoad = res; }));
    const api = makeApi({ load });
    const reflect = vi.spyOn(store.getState(), 'reflectLoadedProject');
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => { resolveLoad(okLoad()); });
    await waitFor(() => expect(reflect).toHaveBeenCalledTimes(1));
  });

  it('#3 [ux]: 未保存警告の表示中に発火した自動保存ティックは書かず、警告を閉じた後のティックは書く', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let fireTick: (() => void) | null = null;
    const api = makeApi({
      onAutoSaveTick: vi.fn((l: () => void) => {
        fireTick = l;
        return () => {};
      }),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    act(() => { store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('unsaved-modal-root')).toBeInTheDocument());

    await act(async () => { fireTick!(); });
    expect(api.save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    await waitFor(() =>
      expect(screen.queryByTestId('unsaved-modal-root')).not.toBeInTheDocument(),
    );
    await act(async () => { fireTick!(); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.saveAs).toHaveBeenCalledTimes(1);
  });
});

describe('baseMapImage を load→save で保持 (BUG #6 — 0バイト書き込み=地図画像消失の回帰)', () => {
  it('a loaded project re-saves the loaded base-map bytes, not zero bytes', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const mapBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]); // PNG-ish marker
    const loaded: LoadResponse = {
      ok: true,
      path: '/tmp/loaded.gimoza',
      manifest: serialize(buildEmptyProject()),
      baseMapImage: mapBytes,
    };
    let savedReq: SaveRequest | null = null;
    const api = makeApi({
      load: vi.fn(async () => loaded),
      save: vi.fn(async (req: SaveRequest) => { savedReq = req; return { ok: true as const, path: '/tmp/loaded.gimoza' }; }),
      saveAs: vi.fn(async (req: SaveRequest) => { savedReq = req; return { ok: true as const, path: '/tmp/loaded.gimoza' }; }),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));

    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReq).not.toBeNull());
    expect(savedReq!.baseMapImage).toEqual(mapBytes);
    expect(savedReq!.baseMapImage.length).toBeGreaterThan(0);
  });

  it('a NEW project saves zero base-map bytes (no carry-over from a previous load)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const mapBytes = new Uint8Array([1, 2, 3, 4]);
    let savedReq: SaveRequest | null = null;
    const api = makeApi({
      load: vi.fn(async () => ({
        ok: true as const,
        path: '/tmp/loaded.gimoza',
        manifest: serialize(buildEmptyProject()),
        baseMapImage: mapBytes,
      })),
      save: vi.fn(async (req: SaveRequest) => { savedReq = req; return { ok: true as const, path: '/tmp/p.gimoza' }; }),
      saveAs: vi.fn(async (req: SaveRequest) => { savedReq = req; return { ok: true as const, path: '/tmp/p.gimoza' }; }),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });

    await dispatchSave(registry);
    await waitFor(() => expect(savedReq).not.toBeNull());
    expect(savedReq!.baseMapImage.length).toBe(0);
  });
});

describe('UC1: asset は「ドメイン確定後」にだけ昇格する (混在 .gimoza = 旧manifest+新asset の回帰)', () => {
  const BYTES_A = new Uint8Array([0xa1, 0xa2, 0xa3]);
  const BYTES_B = new Uint8Array([0xb1, 0xb2, 0xb3]);

  function cleanLoadA(): LoadResponse {
    return {
      ok: true,
      path: '/tmp/a.gimoza',
      manifest: serialize(buildEmptyProject()),
      baseMapImage: BYTES_A,
    };
  }

  /** An INCONSISTENT project B carrying different asset bytes (the repair-gated load). */
  function brokenLoadB(): LoadResponse {
    const base = brokenLoad();
    if (!base.ok) throw new Error('brokenLoad must be a successful transport');
    return {
      ok: true,
      path: base.path,
      manifest: base.manifest,
      baseMapImage: BYTES_B,
    };
  }

  function mountWithQueue(responses: readonly LoadResponse[]): {
    store: StoreApi<SessionStore<DomainProject>>;
    registry: CommandRegistry;
    api: TimeMapApi;
    savedReqs: SaveRequest[];
    pushes: Uint8Array[];
  } {
    const store = makeStore();
    const registry = new CommandRegistry();
    const queue = [...responses];
    const savedReqs: SaveRequest[] = [];
    const pushes: Uint8Array[] = [];
    const record = (req: SaveRequest): SaveResponse => {
      savedReqs.push(req);
      return { ok: true as const, path: '/tmp/a.gimoza' };
    };
    const api = makeApi({
      load: vi.fn(async () => queue.shift() ?? ({ ok: false as const, reason: 'cancelled' as const })),
      save: vi.fn(async (req: SaveRequest) => record(req)),
      saveAs: vi.fn(async (req: SaveRequest) => record(req)),
    });
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        onBaseMapImageChange={(image) => pushes.push(image)}
      />,
    );
    return { store, registry, api, savedReqs, pushes };
  }

  async function chooseAllAndApply(): Promise<void> {
    for (const radio of screen.queryAllByRole('radio')) fireEvent.click(radio);
    await act(async () => {
      fireEvent.click(screen.getByTestId('repair-apply'));
    });
  }

  it('修復ダイアログを中止した読み込みは、保存 asset も表示も直前プロジェクトのまま (混在 .gimoza を作らない)', async () => {
    const { store, registry, api, savedReqs, pushes } = mountWithQueue([cleanLoadA(), brokenLoadB()]);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    expect(pushes).toEqual([BYTES_A]);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId('repair-abort')); });
    await waitFor(() =>
      expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument(),
    );

    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.manifest.histories).toHaveLength(0); // still project A (domain never swapped)
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);

    expect(pushes).toEqual([BYTES_A]);
  });

  it('修復ダイアログ表示中の保存も、まだ確定していない新 asset を混ぜない', async () => {
    const { store, registry, api, savedReqs } = mountWithQueue([cleanLoadA(), brokenLoadB()]);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    savedReqs.length = 0;

    await touch(store);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await act(async () => { fireEvent.click(screen.getByTestId('unsaved-discard')); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());

    await dispatchSave(registry);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.manifest.histories).toHaveLength(0);
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);
  });

  it('二度とも Unresolved で読み込みが中断した時も、直前プロジェクトの asset のまま', async () => {
    const stillBroken = {
      ok: false as const,
      inconsistencies: [
        { kind: 'shape-preservation' as const, featureIds: [], featureNames: ['A'], detail: 'x' },
      ],
    };
    applyOutcomeQueue.push(
      { outcome: REPAIR_OUTCOME.Unresolved, project: buildEmptyProject(), remaining: stillBroken },
      { outcome: REPAIR_OUTCOME.Unresolved, project: buildEmptyProject(), remaining: stillBroken },
    );
    const alertSpy = vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    const { store, registry, api, savedReqs, pushes } = mountWithQueue([cleanLoadA(), brokenLoadB()]);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    await chooseAllAndApply(); // 1st: Unresolved → retry dialog
    await waitFor(() => expect(screen.getByTestId('repair-unresolved')).toBeInTheDocument());
    await chooseAllAndApply(); // 2nd: Unresolved → explicit abort
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(REPAIR_STRINGS.abortedUnresolved));

    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);
    expect(pushes).toEqual([BYTES_A]);
    alertSpy.mockRestore();
  });

  it('修復を適用して確定したら、新ファイルの asset が昇格する (保存 bytes + 表示 push)', async () => {
    applyOutcomeQueue.push({ outcome: REPAIR_OUTCOME.Applied, project: buildEmptyProject() });
    const { registry, api, savedReqs, pushes } = mountWithQueue([cleanLoadA(), brokenLoadB()]);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    await chooseAllAndApply(); // Applied → reflected → the assets are now B's
    await waitFor(() =>
      expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument(),
    );

    expect(pushes).toEqual([BYTES_A, BYTES_B]);
    await dispatchSave(registry);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_B);
  });

  it('D&D 経路でも同じ: 修復中止したドロップは旧 asset / 旧表示を保つ (教訓 5.6 同一フロー)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const savedReqs: SaveRequest[] = [];
    const pushes: Uint8Array[] = [];
    const record = (req: SaveRequest): SaveResponse => {
      savedReqs.push(req);
      return { ok: true as const, path: '/tmp/a.gimoza' };
    };
    const api = makeApi({
      load: vi.fn(async () => cleanLoadA()),
      loadDropped: vi.fn(async () => brokenLoadB()),
      save: vi.fn(async (req: SaveRequest) => record(req)),
      saveAs: vi.fn(async (req: SaveRequest) => record(req)),
    });
    let handlers: FileDropHandlers | null = null;
    const registerDropTarget: DropTargetHook = (h) => { handlers = h; return () => {}; };
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        registerDropTarget={registerDropTarget}
        onBaseMapImageChange={(image) => pushes.push(image)}
      />,
    );

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    const dropEvent = {
      preventDefault: vi.fn(),
      dataTransfer: { files: [Object.assign(new File([], 'b.gimoza'), { path: '/abs/b.gimoza' })] },
    };
    await act(async () => { handlers!.onDrop(dropEvent as unknown as React.DragEvent); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId('repair-abort')); });
    await waitFor(() =>
      expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument(),
    );

    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.manifest.histories).toHaveLength(0);
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);
    expect(pushes).toEqual([BYTES_A]);
  });

  it('ファイルダイアログのキャンセル (ok:false) は既存どおり旧 asset を無傷で残す', async () => {
    const { store, registry, api, savedReqs, pushes } = mountWithQueue([cleanLoadA()]);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(2));

    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);
    expect(pushes).toEqual([BYTES_A]);
  });

  it('LOW#3(a): loadDropped の成功経路は新 asset を保存に載せ、宛先トークンをコミットする', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const savedReqs: SaveRequest[] = [];
    const pushes: Uint8Array[] = [];
    const dropped: LoadResponse = {
      ok: true,
      path: '/tmp/dropped.gimoza',
      manifest: serialize(buildEmptyProject()), // consistent ⇒ reflects directly
      baseMapImage: BYTES_B,
      commitToken: 'tok-drop',
    };
    const api = makeApi({
      loadDropped: vi.fn(async () => dropped),
      save: vi.fn(async (req: SaveRequest) => { savedReqs.push(req); return { ok: true as const, path: '/tmp/dropped.gimoza' }; }),
      saveAs: vi.fn(async (req: SaveRequest) => { savedReqs.push(req); return { ok: true as const, path: '/tmp/dropped.gimoza' }; }),
    });
    let handlers: FileDropHandlers | null = null;
    const registerDropTarget: DropTargetHook = (h) => { handlers = h; return () => {}; };
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        registerDropTarget={registerDropTarget}
        onBaseMapImageChange={(image) => pushes.push(image)}
      />,
    );

    const dropEvent = {
      preventDefault: vi.fn(),
      dataTransfer: { files: [Object.assign(new File([], 'd.gimoza'), { path: '/abs/d.gimoza' })] },
    };
    await act(async () => { handlers!.onDrop(dropEvent as unknown as React.DragEvent); });
    await waitFor(() => expect(api.loadDropped).toHaveBeenCalledWith('/abs/d.gimoza'));
    await waitFor(() => expect(pushes).toEqual([BYTES_B]));
    expect(api.commitLoadedPath).toHaveBeenCalledWith('tok-drop');

    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_B);
  });

  it('LOW#3(b): 修復ダイアログ表示中に発火した2度目の開くは B の staged capture を破棄しない (runExclusive 早期 return)', async () => {
    applyOutcomeQueue.push({ outcome: REPAIR_OUTCOME.Applied, project: buildEmptyProject() });
    const { registry, api, savedReqs, pushes } = mountWithQueue([cleanLoadA(), brokenLoadB()]);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    expect(api.load).toHaveBeenCalledTimes(2);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    expect(api.load).toHaveBeenCalledTimes(2);
    await chooseAllAndApply();
    await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument());
    expect(pushes).toEqual([BYTES_A, BYTES_B]);
    await dispatchSave(registry);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_B);
  });

  it('LOW#3(c): reflect が例外を投げた読み込みは stage を破棄し、次の保存へ持ち越さない (runExclusive finally)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const savedReqs: SaveRequest[] = [];
    const pushes: Uint8Array[] = [];
    const record = (req: SaveRequest): SaveResponse => { savedReqs.push(req); return { ok: true as const, path: '/tmp/a.gimoza' }; };
    const loadB: LoadResponse = {
      ok: true,
      path: '/tmp/b.gimoza',
      manifest: serialize(buildEmptyProject()),
      baseMapImage: BYTES_B,
    };
    const queue: LoadResponse[] = [cleanLoadA(), loadB];
    const api = makeApi({
      load: vi.fn(async () => queue.shift() ?? ({ ok: false as const, reason: 'cancelled' as const })),
      save: vi.fn(async (req: SaveRequest) => record(req)),
      saveAs: vi.fn(async (req: SaveRequest) => record(req)),
    });
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        onBaseMapImageChange={(image) => pushes.push(image)}
      />,
    );

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    expect(pushes).toEqual([BYTES_A]);

    const reflectSpy = vi
      .spyOn(store.getState(), 'reflectLoadedProject')
      .mockImplementation(() => { throw new Error('inverted timeline rolls back'); });
    const swallow = (e: PromiseRejectionEvent): void => { e.preventDefault(); };
    globalThis.addEventListener('unhandledrejection', swallow);
    const onNodeRej = (): void => {};
    process.on('unhandledRejection', onNodeRej);
    try {
      await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
      await waitFor(() => expect(reflectSpy).toHaveBeenCalledTimes(1));
    } finally {
      globalThis.removeEventListener('unhandledrejection', swallow);
      process.off('unhandledRejection', onNodeRej);
      reflectSpy.mockRestore();
    }

    expect(pushes).toEqual([BYTES_A]);
    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);
  });
});

describe('HIGH-2 fail-safe: commitLoadedPath の失敗を握り潰さず、宛先を安全側へ倒す', () => {
  function okLoadWithToken(token: string, path = '/tmp/b.gimoza'): LoadResponse {
    return {
      ok: true,
      path,
      manifest: serialize(buildEmptyProject()),
      baseMapImage: new Uint8Array(),
      commitToken: token,
    };
  }

  it('commit が reject したら savePath を退避し、次の保存は saveAs へ落ちる（B の内容を A へ書かない）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let rejectCommit!: (e: unknown) => void;
    const commitLoadedPath = vi.fn(
      () => new Promise<boolean>((_resolve, reject) => { rejectCommit = reject; }),
    );
    const api = makeApi({ load: vi.fn(async () => okLoadWithToken('tok-b')), commitLoadedPath });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(commitLoadedPath).toHaveBeenCalledWith('tok-b'));

    await act(async () => { rejectCommit(new Error('commit failed')); await Promise.resolve(); });

    await dispatchSave(registry);
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    expect(api.save).not.toHaveBeenCalled();
  });

  it('commit が false を返したら（保存先を動かさなかった）savePath を退避し、次の保存は saveAs へ落ちる', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const commitLoadedPath = vi.fn(async () => false);
    const api = makeApi({ load: vi.fn(async () => okLoadWithToken('tok-b')), commitLoadedPath });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(commitLoadedPath).toHaveBeenCalledWith('tok-b'));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await dispatchSave(registry, store);
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    expect(api.save).not.toHaveBeenCalled();
  });

  // B206: 確定の返事が来る前に押した上書き保存も、返事を待ってから行き先を決める。返事が「動かさなかった」
  // なら名前を付けて保存へ落ちる（主プロセスが指したままの前のファイルへ書かない）。
  it('確定の返事を待つ間に押した保存は、返事が false なら saveAs へ落ちる', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let answerCommit!: (moved: boolean) => void;
    const commitLoadedPath = vi.fn(() => new Promise<boolean>((resolve) => { answerCommit = resolve; }));
    const api = makeApi({ load: vi.fn(async () => okLoadWithToken('tok-b')), commitLoadedPath });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(commitLoadedPath).toHaveBeenCalledWith('tok-b'));
    await dispatchSave(registry, store);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(api.save).not.toHaveBeenCalled();
    expect(api.saveAs).not.toHaveBeenCalled();
    await act(async () => { answerCommit(false); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    expect(api.save).not.toHaveBeenCalled();
  });

  it('非退行: commit が成功した通常経路は宛先を保持し、次の保存は plain save のまま', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => okLoadWithToken('tok-ok')) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.commitLoadedPath).toHaveBeenCalledWith('tok-ok'));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    await dispatchSave(registry, store);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.saveAs).not.toHaveBeenCalled();
  });

  it('reject が後続の load による context 差し替え後に届いても、新しい宛先を巻き戻さない（identity ガード）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let rejectFirst!: (e: unknown) => void;
    let firstCommitSeen = false;
    const commitLoadedPath = vi.fn((token: string) => {
      if (token === 'tok-first') {
        firstCommitSeen = true;
        return new Promise<boolean>((_resolve, reject) => { rejectFirst = reject; });
      }
      return Promise.resolve(true);
    });
    const loads: LoadResponse[] = [
      okLoadWithToken('tok-first', '/tmp/first.gimoza'),
      okLoadWithToken('tok-second', '/tmp/second.gimoza'),
    ];
    const api = makeApi({
      load: vi.fn(async () => loads.shift() ?? ({ ok: false as const, reason: 'cancelled' as const })),
      commitLoadedPath,
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(firstCommitSeen).toBe(true));
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(commitLoadedPath).toHaveBeenCalledWith('tok-second'));

    await act(async () => { rejectFirst(new Error('late failure')); await Promise.resolve(); });

    await dispatchSave(registry, store);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.saveAs).not.toHaveBeenCalled();
  });
});

describe('FR-04 base-map差し替え runner (registerBasemapReplace)', () => {
  it('1-4: 選んだ画像は置くだけで店の背景地図は変わらず、確定（根の背景地図の参照の入れ替え）で表示・保存のバイトが合い、戻すと元のバイトへ戻る', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const png = validPng();
    let savedReq: SaveRequest | null = null;
    const api = makeApi({
      openImage: vi.fn(async () => picked(png)),
      save: vi.fn(async (req: SaveRequest) => { savedReq = req; return { ok: true as const, path: '/tmp/p.gimoza' }; }),
      saveAs: vi.fn(async (req: SaveRequest) => { savedReq = req; return { ok: true as const, path: '/tmp/p.gimoza' }; }),
    });
    let run: (() => Promise<void>) | null = null;
    const registerBasemapReplace: BasemapReplaceHook = (r) => { run = r; return () => {}; };
    const onBaseMapImageChange = vi.fn();
    const staging = new BasemapStaging();
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        registerBasemapReplace={registerBasemapReplace}
        onBaseMapImageChange={onBaseMapImageChange}
        basemapStaging={staging}
      />,
    );

    // The runner registered on mount — an enabled起動点, not a dead button (教訓 5.7).
    expect(run).not.toBeNull();

    await act(async () => { await run!(); });

    expect(store.getState().domain.baseMap.source).toBe(PRESET_BASEMAP_ID);
    expect(store.getState().projectDirty).toBe(false);
    expect(onBaseMapImageChange).not.toHaveBeenCalled();
    expect(staging.has()).toBe(true);

    const before = store.getState().domain;
    const staged = staging.take()!;
    expect(staged.source).toBe(REPLACED_BASEMAP_SOURCE);
    expect(staged.meta).toEqual({ lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 });
    const original = staging.readCurrentBytes()!;
    staging.remember(before.baseMap, original);
    const nextRef = { source: staged.source, meta: staged.meta };
    staging.remember(nextRef, staged.bytes);
    act(() => { store.getState().applyCommandResult({ ...before, baseMap: nextRef }, createCommandResult({})); });

    expect(onBaseMapImageChange).toHaveBeenLastCalledWith(png);
    await dispatchSave(registry);
    await waitFor(() => expect(savedReq).not.toBeNull());
    expect(savedReq!.baseMapImage).toBe(png);

    act(() => { store.getState().applyCommandResult(before, createCommandResult({})); });
    expect(onBaseMapImageChange).toHaveBeenLastCalledWith(original);
  });

  it('B180: 選んで置いただけ（地図に出しているあいだ）の上書き保存は元のバイトを書き、捨てても未保存の印・表示用のバイトは動かない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const png = validPng();
    const saved: SaveRequest[] = [];
    const save = vi.fn(async (req: SaveRequest) => { saved.push(req); return { ok: true as const, path: '/tmp/p.gimoza' }; });
    const api = makeApi({ openImage: vi.fn(async () => picked(png)), save, saveAs: save });
    let run: (() => Promise<void>) | null = null;
    const registerBasemapReplace: BasemapReplaceHook = (r) => { run = r; return () => {}; };
    const onBaseMapImageChange = vi.fn();
    const staging = new BasemapStaging();
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        registerBasemapReplace={registerBasemapReplace} onBaseMapImageChange={onBaseMapImageChange}
        basemapStaging={staging} />,
    );
    const original = staging.readCurrentBytes()!;
    const domainBefore = store.getState().domain;

    await act(async () => { await run!(); });
    expect(staging.peek()?.bytes).toBe(png);
    expect(staging.readCurrentBytes()).toBe(original);
    expect(store.getState().domain).toBe(domainBefore);
    expect(store.getState().projectDirty).toBe(false);

    await dispatchSave(registry);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.baseMapImage).toBe(original);
    expect(saved[0]!.baseMapImage).not.toBe(png);
    expect(staging.peek()?.bytes).toBe(png);

    act(() => { staging.discard(); });
    expect(staging.peek()).toBeNull();
    expect(staging.readCurrentBytes()).toBe(original);
    expect(store.getState().domain).toBe(domainBefore);
    expect(store.getState().projectDirty).toBe(false);
    expect(onBaseMapImageChange).not.toHaveBeenCalled();
  });

  describe('B180: 置いたまま別のプロジェクトへ替わったら、置いた画像を捨てる', () => {
    async function mountAndStage(apiOverrides: Parameters<typeof makeApi>[0] = {}): Promise<{
      registry: CommandRegistry;
      staging: BasemapStaging;
      handlers: FileDropHandlers;
    }> {
      const store = makeStore();
      const registry = new CommandRegistry();
      const api = makeApi({ openImage: vi.fn(async () => picked(validPng())), ...apiOverrides });
      let run: (() => Promise<void>) | null = null;
      const registerBasemapReplace: BasemapReplaceHook = (r) => { run = r; return () => {}; };
      let handlers: FileDropHandlers | null = null;
      const registerDropTarget: DropTargetHook = (h) => { handlers = h; return () => {}; };
      const staging = new BasemapStaging();
      render(
        <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
          registerBasemapReplace={registerBasemapReplace} registerDropTarget={registerDropTarget}
          onBaseMapImageChange={vi.fn()} basemapStaging={staging} />,
      );
      await act(async () => { await run!(); });
      expect(staging.has()).toBe(true);
      return { registry, staging, handlers: handlers! };
    }
    const dropEvent = (): React.DragEvent =>
      ({
        preventDefault: vi.fn(),
        dataTransfer: { files: [Object.assign(new File([], 'p.gimoza'), { path: '/abs/p.gimoza' })] },
      }) as unknown as React.DragEvent;

    it('落としたファイルの読み込みが反映されたら捨てる', async () => {
      const loadDropped = vi.fn(async () => okLoad());
      const { staging, handlers } = await mountAndStage({ loadDropped });
      await act(async () => { handlers.onDrop(dropEvent()); });
      await waitFor(() => expect(loadDropped).toHaveBeenCalled());
      await waitFor(() => expect(staging.has()).toBe(false));
    });

    it('新規でも捨てる', async () => {
      const { registry, staging } = await mountAndStage();
      await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
      await waitFor(() => expect(staging.has()).toBe(false));
    });

    it('読み込みが修復の中止で反映されなかったら、置いたものは残る（プロジェクトは替わっていない）', async () => {
      const { staging, handlers } = await mountAndStage({ loadDropped: vi.fn(async () => brokenLoad()) });
      await act(async () => { handlers.onDrop(dropEvent()); });
      await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
      await act(async () => { fireEvent.click(screen.getByTestId('repair-abort')); });
      await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument());
      expect(staging.has()).toBe(true);
    });
  });

  it('F1: a basemap replace is DROPPED while a load holds the file-ops mutex (repair dialog open)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const openImage = vi.fn(async () => picked(validPng()));
    const api = makeApi({ load: vi.fn(async () => brokenLoad()), openImage });
    let run: (() => Promise<void>) | null = null;
    const registerBasemapReplace: BasemapReplaceHook = (r) => { run = r; return () => {}; };
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        registerBasemapReplace={registerBasemapReplace} onBaseMapImageChange={vi.fn()} />,
    );

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());

    await act(async () => { await run!(); });
    expect(openImage).not.toHaveBeenCalled();
    expect(store.getState().domain.baseMap.source).not.toBe(REPLACED_BASEMAP_SOURCE);
    expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument();
  });

  it('F1: a load is DROPPED while a basemap replace holds the mutex (never interleave)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let resolveImage!: (r: OpenImageResponse) => void;
    const openImage = vi.fn(() => new Promise<OpenImageResponse>((res) => { resolveImage = res; }));
    const load = vi.fn(async () => okLoad());
    const api = makeApi({ openImage, load });
    let run: (() => Promise<void>) | null = null;
    const registerBasemapReplace: BasemapReplaceHook = (r) => { run = r; return () => {}; };
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        registerBasemapReplace={registerBasemapReplace} onBaseMapImageChange={vi.fn()} />,
    );

    let runPromise!: Promise<void>;
    await act(async () => { runPromise = run!(); await Promise.resolve(); });
    await waitFor(() => expect(openImage).toHaveBeenCalledTimes(1));

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    expect(load).not.toHaveBeenCalled();

    await act(async () => { resolveImage(picked(validPng())); await runPromise; });
    expect(store.getState().domain.baseMap.source).toBe(PRESET_BASEMAP_ID);
  });

  describe('B611: 選んだ画像を捨てたのに、選択できたと知らせない', () => {
    function mountPicking(): {
      staging: BasemapStaging;
      statusMessages: StatusMessageStore;
      openImage: ReturnType<typeof vi.fn>;
      run: () => Promise<void>;
      resolveImage: (r: OpenImageResponse) => void;
    } {
      let resolveImage!: (r: OpenImageResponse) => void;
      const openImage = vi.fn(() => new Promise<OpenImageResponse>((res) => { resolveImage = res; }));
      const staging = new BasemapStaging();
      const statusMessages = new StatusMessageStore();
      let run!: () => Promise<void>;
      const registerBasemapReplace: BasemapReplaceHook = (r) => { run = r; return () => {}; };
      render(
        <FileOpsController store={makeStore()} registry={new CommandRegistry()} api={makeApi({ openImage })} calendar={CAL}
          registerBasemapReplace={registerBasemapReplace} basemapStaging={staging} statusMessages={statusMessages} />,
      );
      return { staging, statusMessages, openImage, run: () => run(), resolveImage: (r) => resolveImage(r) };
    }

    it('続けて 2 回押しても、1 回目で選んだ画像が置かれる', async () => {
      const { staging, statusMessages, openImage, run, resolveImage } = mountPicking();
      const png = validPng();
      await act(async () => {
        const first = run();
        const second = run();
        resolveImage(picked(png));
        await Promise.all([first, second]);
      });
      expect(openImage).toHaveBeenCalledTimes(1);
      expect(staging.peek()?.bytes).toBe(png);
      expect(statusMessages.get()?.text).toBe(BASEMAP_ASPECT_STRINGS.applied);
    });

    it('選んでいる間に設定が閉じて捨てられたら、使わなかったことを知らせる', async () => {
      const { staging, statusMessages, run, resolveImage } = mountPicking();
      await act(async () => {
        const picking = run();
        staging.discard();
        resolveImage(picked(validPng()));
        await picking;
      });
      expect(staging.has()).toBe(false);
      expect(statusMessages.get()).toMatchObject({ text: BASEMAP_ASPECT_STRINGS.settingsClosed, tone: STATUS_TONE.Neutral });
    });
  });

  it('cancel leaves the project unchanged (no dirty, no display push)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ openImage: vi.fn(async () => ({ ok: false as const, reason: 'cancelled' as const })) });
    let run: (() => Promise<void>) | null = null;
    const registerBasemapReplace: BasemapReplaceHook = (r) => { run = r; return () => {}; };
    const onBaseMapImageChange = vi.fn();
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        registerBasemapReplace={registerBasemapReplace} onBaseMapImageChange={onBaseMapImageChange} />,
    );

    await act(async () => { await run!(); });

    const s = store.getState();
    expect(s.domain.baseMap.source).toBe(PRESET_BASEMAP_ID); // unchanged
    expect(s.projectDirty).toBe(false);
    expect(onBaseMapImageChange).not.toHaveBeenCalled();
  });

  it('an unreadable image is rejected: notify + no change (適用前に拒否, honest)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ openImage: vi.fn(async () => picked(new Uint8Array([1, 2, 3, 4]))) });
    let run: (() => Promise<void>) | null = null;
    const registerBasemapReplace: BasemapReplaceHook = (r) => { run = r; return () => {}; };
    const onBaseMapImageChange = vi.fn();
    const alertSpy = vi.fn();
    vi.stubGlobal('alert', alertSpy);
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        registerBasemapReplace={registerBasemapReplace} onBaseMapImageChange={onBaseMapImageChange} />,
    );

    await act(async () => { await run!(); });

    const s = store.getState();
    expect(s.domain.baseMap.source).toBe(PRESET_BASEMAP_ID); // unchanged
    expect(s.projectDirty).toBe(false);
    expect(onBaseMapImageChange).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1); // FR-115 honest notify
    vi.unstubAllGlobals();
  });
});

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createPointFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asVertexId } from '../../domain/ids';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import type { FeatureHistory } from '../../domain/persistence/index';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

function brokenLoad(): LoadResponse {
  const color = createColorInfo(true, '#102030', '#405060', '#708090');
  const point = createPointFeature(
    asFeatureId('pt-1'),
    createBasicAttributes('首都', 0, 50),
    pointLineColorOf(color),
    asVertexId('pt-v'),
    { kindLabel: '都市' },
  );
  const store = createVertexStore([createVertex(asVertexId('other-v'), createCoordinate(0, 0))]);
  const anchor = createAnchor(asAnchorId('pt-1-anc'), createAnchorSnapshot([point], store));
  const history: FeatureHistory = {
    featureId: asFeatureId('pt-1'),
    series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], CAL),
  };
  const project: DomainProject = {
    histories: [history],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: {
      source: '@preset/equirectangular-world',
      meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
    },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  const manifest: Manifest = serialize(project);
  return { ok: true, path: '/tmp/broken.gimoza', manifest, baseMapImage: new Uint8Array() };
}

describe('E2E 専用の投入口 window.__E2E__.loadProject（E2E_TEST=1 のときだけ）', () => {
  type HarnessWindow = {
    timeMapE2E?: { harness: true };
    __E2E__?: { loadProject?: (p: string) => Promise<string> };
  };
  const win = (): HarnessWindow => globalThis as unknown as HarnessWindow;

  afterEach(() => {
    delete win().timeMapE2E;
    delete win().__E2E__;
  });

  it('preload のブリッジが無ければ（本番ビルド）window に何も生えない', () => {
    render(
      <FileOpsController store={makeStore()} registry={new CommandRegistry()} api={makeApi()} calendar={CAL} />,
    );
    expect(win().__E2E__).toBeUndefined();
  });

  it('ブリッジがあれば loadProject が生え、D&D と同じ loadDropped → reflect の流れで読み込んで "loaded" を返す', async () => {
    win().timeMapE2E = { harness: true };
    const store = makeStore();
    const loadDropped = vi.fn(async () => okLoad());
    const api = makeApi({ loadDropped });
    const reflect = vi.spyOn(store.getState(), 'reflectLoadedProject');
    const view = render(
      <FileOpsController store={store} registry={new CommandRegistry()} api={api} calendar={CAL} />,
    );

    const loadProject = win().__E2E__?.loadProject;
    expect(typeof loadProject).toBe('function');
    let outcome = '';
    await act(async () => {
      outcome = await loadProject!('/abs/real.gimoza');
    });
    expect(loadDropped).toHaveBeenCalledWith('/abs/real.gimoza');
    expect(reflect).toHaveBeenCalledTimes(1);
    expect(outcome).toBe('loaded');

    // unmount で登録が外れ、グローバルごと消える（教訓 5.2 全経路で破棄）。
    view.unmount();
    expect(win().__E2E__).toBeUndefined();
  });

  it('読み込みが成立しなかった（キャンセル相当）ときは "not-loaded" を返し、ドメインは現状維持', async () => {
    win().timeMapE2E = { harness: true };
    const store = makeStore();
    const before = store.getState().domain;
    const api = makeApi({ loadDropped: vi.fn(async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' })) });
    render(<FileOpsController store={store} registry={new CommandRegistry()} api={api} calendar={CAL} />);

    let outcome = '';
    await act(async () => {
      outcome = await win().__E2E__!.loadProject!('/abs/missing.gimoza');
    });
    expect(outcome).toBe('not-loaded');
    expect(store.getState().domain).toBe(before);
  });
});

describe('バックアップから開く — 世代は保存先にならない', () => {
  const ENTRY: BackupEntry = {
    id: 'b-1',
    savedAtMs: Date.UTC(2026, 9, 3, 5, 3, 0),
    byteSize: 2048,
    featureCount: 3,
    sourceName: 'w.gimoza',
  };
  const LISTING: BackupListing = { basis: 'file', sourceName: 'w.gimoza', entries: [ENTRY] };

  // 世代を開いたときは保存先が未定になる。
  function restoredLoad(): LoadResponse {
    return {
      ok: true,
      path: '/d/w.gimoza.bak.0001790000000000-0000',
      manifest: serialize(buildEmptyProject()),
      baseMapImage: new Uint8Array(),
      commitToken: 'tok-backup',
      restoredFrom: { sourceName: 'w.gimoza', savedAtMs: ENTRY.savedAtMs },
    };
  }

  async function openFirstBackup(registry: CommandRegistry): Promise<void> {
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpenBackup);
    });
    const row = await screen.findByTestId('backup-row');
    await act(async () => {
      fireEvent.click(row);
    });
  }

  it('メニューの口が登録され、一覧の行を押すとその id で開いて reflect する（未保存が無ければ確認なし）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      listBackups: vi.fn(async () => LISTING),
      openBackup: vi.fn(async () => restoredLoad()),
    });
    const before = store.getState().domain;
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    expect(registry.isRunnable(COMMAND_ID.FileOpenBackup)).toBe(true);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpenBackup); });
    const row = await screen.findByTestId('backup-row');
    await expectFocusStaysOnBackdropPress('backup-modal-root');
    await act(async () => { fireEvent.click(row); });
    await waitFor(() => expect(api.openBackup).toHaveBeenCalledWith('b-1'));
    await waitFor(() => expect(store.getState().domain).not.toBe(before));
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull();
    expect(screen.queryByTestId('backup-dialog')).toBeNull();
    await waitFor(() => expect(api.commitLoadedPath).toHaveBeenCalledWith('tok-backup'));
  });

  it('開いた直後の保存は「名前を付けて保存」へ落ちる（世代そのものへは書かない）・自動保存も動かない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const onSaveStatusChange = vi.fn();
    const api = makeApi({
      listBackups: vi.fn(async () => LISTING),
      openBackup: vi.fn(async () => restoredLoad()),
    });
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        onSaveStatusChange={onSaveStatusChange}
      />,
    );
    await openFirstBackup(registry);
    await waitFor(() =>
      expect(onSaveStatusChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          savePath: null,
          autoSaveArmed: false,
          restoredFrom: { sourceName: 'w.gimoza', savedAtMs: ENTRY.savedAtMs },
        }),
      ),
    );

    await dispatchSave(registry);
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    expect(api.save).not.toHaveBeenCalled();
    expect(screen.queryByTestId('overwrite-dialog')).toBeNull();
    await waitFor(() =>
      expect(onSaveStatusChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ savePath: '/tmp/p.gimoza', restoredFrom: null }),
      ),
    );
  });

  it('未保存の変更があれば、行を押したあとに未保存の確認が出る。キャンセルなら世代を読まない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      listBackups: vi.fn(async () => LISTING),
      openBackup: vi.fn(async () => restoredLoad()),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    act(() => {
      store.getState().updateProjectSetting('projectName', '変更あり');
    });

    await openFirstBackup(registry);
    expect(await screen.findByTestId('unsaved-dialog')).toBeTruthy();
    expect(screen.queryByTestId('backup-dialog')).toBeNull();
    await expectFocusStaysOnBackdropPress('unsaved-modal-root');
    expect(api.openBackup).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('unsaved-cancel'));
    });
    expect(api.openBackup).not.toHaveBeenCalled();
    expect(store.getState().projectDirty).toBe(true);
  });

  it('世代を開いたあとで普通のファイルを開けば「世代から復旧」の印は残らない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const onSaveStatusChange = vi.fn();
    const api = makeApi({
      listBackups: vi.fn(async () => LISTING),
      openBackup: vi.fn(async () => restoredLoad()),
      load: vi.fn(async () => okLoad()),
    });
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        onSaveStatusChange={onSaveStatusChange}
      />,
    );
    await openFirstBackup(registry);
    await waitFor(() => expect(api.openBackup).toHaveBeenCalled());
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() =>
      expect(onSaveStatusChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ savePath: '/tmp/loaded.gimoza', restoredFrom: null }),
      ),
    );
  });

  it('世代が無ければ空の案内を出し、［キャンセル］で閉じる。板が出ている間は鍵盤の持ち主を名乗る', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const onBackupListModalChange = vi.fn();
    const api = makeApi({
      listBackups: vi.fn(async (): Promise<BackupListing> => ({
        basis: 'file',
        sourceName: 'w.gimoza',
        entries: [],
      })),
    });
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={api}
        calendar={CAL}
        onBackupListModalChange={onBackupListModalChange}
      />,
    );
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpenBackup);
    });
    expect(await screen.findByTestId('backup-empty')).toBeTruthy();
    expect(onBackupListModalChange).toHaveBeenLastCalledWith(true);
    await act(async () => {
      fireEvent.click(screen.getByTestId('backup-cancel'));
    });
    expect(screen.queryByTestId('backup-dialog')).toBeNull();
    expect(onBackupListModalChange).toHaveBeenLastCalledWith(false);
    expect(api.openBackup).not.toHaveBeenCalled();
  });

  it('やめても開いても、最後に「1 回の終わり」を主プロセスへ伝える（一覧の世代を間引きの対象に戻す）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ listBackups: vi.fn(async () => LISTING) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpenBackup);
    });
    await screen.findByTestId('backup-row');
    expect(api.endBackupChoice).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('backup-cancel'));
    });
    await waitFor(() => expect(api.endBackupChoice).toHaveBeenCalledTimes(1));
  });

  it('基準が無いときは「元のファイルを選ぶ…」を出し、選ぶと主プロセスに選ばせてその世代で板を差し替える', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const listBackups = vi.fn(async (request?: { pickSource?: boolean }): Promise<BackupListing> =>
      request?.pickSource === true ? LISTING : { basis: 'none' },
    );
    const api = makeApi({ listBackups, openBackup: vi.fn(async () => restoredLoad()) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpenBackup);
    });
    expect(await screen.findByTestId('backup-no-basis')).toBeTruthy();
    expect(screen.queryByTestId('backup-empty')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId('backup-pick-source'));
    });
    expect(listBackups).toHaveBeenLastCalledWith({ pickSource: true });
    const row = await screen.findByTestId('backup-row');
    await act(async () => {
      fireEvent.click(row);
    });
    await waitFor(() => expect(api.openBackup).toHaveBeenCalledWith('b-1'));
  });

  it('地物数は板を出したあとで 1 行ずつ埋まる（数えている間は「…」）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let release: ((n: number) => void) | null = null;
    const pending: BackupEntry = { id: 'b-2', savedAtMs: ENTRY.savedAtMs, byteSize: 10, sourceName: 'w.gimoza' };
    const api = makeApi({
      listBackups: vi.fn(async (): Promise<BackupListing> => ({
        basis: 'file',
        sourceName: 'w.gimoza',
        entries: [pending],
      })),
      countBackupFeatures: vi.fn(
        () =>
          new Promise<number | null>((resolve) => {
            release = resolve;
          }),
      ),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpenBackup);
    });
    expect((await screen.findByTestId('backup-row-features')).textContent).toBe('…');
    expect(api.countBackupFeatures).toHaveBeenCalledWith('b-2');
    await act(async () => {
      release?.(42);
    });
    await waitFor(() => expect(screen.getByTestId('backup-row-features').textContent).toBe('42 件'));
  });

  it('新規にすると主プロセスへ「保存先なし」を伝える（前のファイルの名前・一覧を持ち越さない）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      listBackups: vi.fn(async () => LISTING),
      openBackup: vi.fn(async () => restoredLoad()),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await openFirstBackup(registry);
    await waitFor(() => expect(api.commitLoadedPath).toHaveBeenCalled());
    expect(api.forgetSaveTarget).not.toHaveBeenCalled();
    await act(async () => {
      registry.dispatch(COMMAND_ID.FileNew);
    });
    await waitFor(() => expect(api.forgetSaveTarget).toHaveBeenCalledTimes(1));
  });

  it('世代から開いて **修復した** 中身は未保存として始まる（どのファイルにも無いので）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const repairedRestore = (): LoadResponse => ({
      ...brokenLoad(),
      path: '/d/w.gimoza.bak.0001790000000000-0000',
      commitToken: 'tok-backup',
      restoredFrom: { sourceName: 'w.gimoza', savedAtMs: ENTRY.savedAtMs },
    } as LoadResponse);
    const api = makeApi({
      listBackups: vi.fn(async () => LISTING),
      openBackup: vi.fn(async () => repairedRestore()),
    });
    applyOutcomeQueue.push({ outcome: REPAIR_OUTCOME.Applied, project: buildEmptyProject() });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await openFirstBackup(registry);
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    expect(screen.getByTestId('repair-row-0')).toHaveTextContent('首都');
    await act(async () => {
      fireEvent.click(screen.getByTestId('repair-apply'));
    });
    await waitFor(() => expect(api.commitLoadedPath).toHaveBeenCalledWith('tok-backup'));
    expect(store.getState().projectDirty).toBe(true);
  });

  it('修復せずに開いた世代は clean のまま（元のファイルも世代もディスクに残っている）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      listBackups: vi.fn(async () => LISTING),
      openBackup: vi.fn(async () => restoredLoad()),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await openFirstBackup(registry);
    await waitFor(() => expect(api.commitLoadedPath).toHaveBeenCalledWith('tok-backup'));
    expect(store.getState().projectDirty).toBe(false);
  });
});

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

// 手動保存の確認中には書き込みが始まっていないので、自動保存と重なる可能性がある。
describe('保存の前の確認の板が出ている間の自動保存', () => {
  it('板で［キャンセル］を選んでも、板が出ている間に来たティックはあとから書かない', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let fireTick: (() => void) | null = null;
    const api = makeApi({
      onAutoSaveTick: vi.fn((l: () => void) => {
        fireTick = l;
        return () => {};
      }),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    await act(async () => { store.getState().applyCommandResult(askingDomain(), createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());

    await expectFocusStaysOnBackdropPress('pre-save-modal-root');
    await act(async () => { fireTick!(); });
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-cancel')); });
    await waitFor(() => expect(screen.queryByTestId('pre-save-dialog')).not.toBeInTheDocument());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(api.save).not.toHaveBeenCalled();

    await act(async () => { fireTick!(); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
  });
});

describe('B608: 保存の前の確認でキャンセルした保存は、上書きの確認も済んでいない扱いに戻す', () => {
  async function openAndAskOverwrite(): Promise<{
    registry: CommandRegistry;
    api: TimeMapApi;
    statuses: SaveStatus[];
    tick: () => Promise<void>;
  }> {
    const store = makeStore();
    const registry = new CommandRegistry();
    let fireTick: (() => void) | null = null;
    const api = makeApi({
      load: vi.fn(async () => ({ ...okLoad(), commitToken: 'tok' }) as LoadResponse),
      onAutoSaveTick: vi.fn((l: () => void) => {
        fireTick = l;
        return () => {};
      }),
    });
    const statuses: SaveStatus[] = [];
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        onSaveStatusChange={(s) => { statuses.push(s); }} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { store.getState().applyCommandResult(askingDomain(), createCommandResult({})); });
    const tick = async (): Promise<void> => {
      await act(async () => { fireTick!(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    };
    return { registry, api, statuses, tick };
  }

  async function saveUntilPreSave(registry: CommandRegistry): Promise<void> {
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await act(async () => { fireEvent.click(screen.getByTestId('overwrite-confirm')); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());
  }

  it('その後の自動保存は書かず、状態は「待機中」に戻り、次の保存でもう一度上書きを確認する', async () => {
    const { registry, api, statuses, tick } = await openAndAskOverwrite();
    await saveUntilPreSave(registry);
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-cancel')); });
    await waitFor(() => expect(screen.queryByTestId('pre-save-dialog')).toBeNull());

    await tick();
    expect(api.save).not.toHaveBeenCalled();
    expect(statuses.at(-1)?.autoSaveArmed).toBe(false);

    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    expect(screen.getByTestId('overwrite-dialog')).toBeInTheDocument();
  });

  it('未保存の確認と、続けて出る上書きの確認は、1 つずつ中央に出る（B949）', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200);
    const at = (id: string): readonly number[] => {
      const { left, top } = screen.getByTestId(`panel-${id}`).style;
      return [parseFloat(left), parseFloat(top)];
    };
    const center = [(window.innerWidth - 300) / 2, (window.innerHeight - 200) / 2];
    try {
      const { registry } = await openAndAskOverwrite();
      await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
      expect(at('unsaved-warning')).toEqual(center);
      await act(async () => { fireEvent.click(screen.getByTestId('unsaved-save')); });
      expect(screen.queryByTestId('panel-unsaved-warning')).toBeNull();
      expect(at('overwrite-confirm')).toEqual(center);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it('未保存の確認の［保存して続行］から入った保存でも同じ', async () => {
    const { registry, api, statuses, tick } = await openAndAskOverwrite();
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    await act(async () => { fireEvent.click(screen.getByTestId('unsaved-save')); });
    await act(async () => { fireEvent.click(screen.getByTestId('overwrite-confirm')); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-cancel')); });

    await tick();
    expect(api.save).not.toHaveBeenCalled();
    expect(statuses.at(-1)?.autoSaveArmed).toBe(false);
  });

  it('［このまま保存する］を選べば確認は済んだままで、次の保存では聞かない', async () => {
    const { registry, api, statuses } = await openAndAskOverwrite();
    await saveUntilPreSave(registry);
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-confirm')); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(statuses.at(-1)?.autoSaveArmed).toBe(true);
  });
});

describe('B609: 保存の前の確認が開いている間は、窓を閉じる要求を断る', () => {
  it.each([
    ['名前を付けて保存', COMMAND_ID.FileSaveAs, 'saveAs'],
    ['上書きを確認済みの保存', COMMAND_ID.FileSave, 'save'],
  ] as const)('%s: 理由を出して断り、その後に保存しても終了しない', async (_name, command, method) => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    const api = makeApi();
    let requestClose!: () => Promise<boolean>;
    const registerWindowClose: WindowCloseHook = (g) => { requestClose = g; return () => {}; };
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        statusMessages={statusMessages} registerWindowClose={registerWindowClose} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    await act(async () => { store.getState().applyCommandResult(askingDomain(), createCommandResult({})); });
    await act(async () => { registry.dispatch(command); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());
    statusMessages.clear();
    const before = vi.mocked(api[method]).mock.calls.length;

    const verdicts: boolean[] = [];
    await act(async () => { void requestClose().then((v) => verdicts.push(v)); });
    expect(statusMessages.get()?.text).toBe(CLOSE_REFUSED_STRINGS.blockedByDialog);
    expect(verdicts).toEqual([false]);
    expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-confirm')); });
    await waitFor(() => expect(api[method]).toHaveBeenCalledTimes(before + 1));
    await act(async () => { await new Promise((res) => setTimeout(res, 20)); });
    expect(verdicts).toEqual([false]);

    await act(async () => { void requestClose().then((v) => verdicts.push(v)); });
    expect(verdicts).toEqual([false, true]);
  });
});

describe('保存済みの背景地図へ取り消すと未保存の印が消える', () => {
  it('保存 → 差し替えを確定 → 取り消し で projectDirty が false に戻り、バイトも元へ戻る', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({
      save: vi.fn(async () => ({ ok: true as const, path: '/tmp/p.gimoza' })),
      saveAs: vi.fn(async () => ({ ok: true as const, path: '/tmp/p.gimoza' })),
    });
    const staging = new BasemapStaging();
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        basemapStaging={staging} onBaseMapImageChange={vi.fn()} />,
    );
    await dispatchSave(registry, store);
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));

    const before = store.getState().domain;
    staging.remember(before.baseMap, staging.readCurrentBytes()!);
    const nextRef = { source: REPLACED_BASEMAP_SOURCE, meta: before.baseMap.meta };
    staging.remember(nextRef, validPng());
    act(() => { store.getState().applyCommandResult({ ...before, baseMap: nextRef }, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    act(() => { store.getState().applyUndoRedoResult(before, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(false);
  });
});

describe('B180 ①: 一度も保存していない新規でも、差し替えを取り消して新規の背景地図へ戻れば未保存の印が消える', () => {
  it('新規 → 差し替えを確定 → 取り消し で projectDirty が false に戻る', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const staging = new BasemapStaging();
    render(
      <FileOpsController store={store} registry={registry} api={makeApi()} calendar={CAL}
        basemapStaging={staging} onBaseMapImageChange={vi.fn()} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));

    const before = store.getState().domain;
    staging.remember(before.baseMap, staging.readCurrentBytes()!);
    const nextRef = { source: REPLACED_BASEMAP_SOURCE, meta: before.baseMap.meta };
    staging.remember(nextRef, validPng());
    act(() => { store.getState().applyCommandResult({ ...before, baseMap: nextRef }, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    act(() => { store.getState().applyUndoRedoResult(before, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(false);
  });
});

describe('B195: 起動直後の空のプロジェクト（［新規］を押していない）も、取り消して元へ戻せば未保存の印が消える', () => {
  /** App と同じ作り方の店（起動直後の空のプロジェクトを保存済みの基準にする）。 */
  function startupStore(): StoreApi<SessionStore<DomainProject>> {
    return createSessionStore<DomainProject>({
      initialDomain: buildEmptyProject(),
      initialDomainIsSaved: true,
      domainEquals: projectsEqual,
    });
  }

  it('起動直後 → 地物を足す → 取り消し で projectDirty が false に戻る', async () => {
    const store = startupStore();
    const registry = new CommandRegistry();
    render(<FileOpsController store={store} registry={registry} api={makeApi()} calendar={CAL} />);

    const before = store.getState().domain;
    act(() => { store.getState().applyCommandResult(oneTileDomain(), createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    act(() => { store.getState().applyUndoRedoResult(before, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(false);
  });

  it('起動直後 → 背景地図を差し替え → 取り消し で projectDirty が false に戻る', async () => {
    const store = startupStore();
    const registry = new CommandRegistry();
    const staging = new BasemapStaging();
    render(
      <FileOpsController store={store} registry={registry} api={makeApi()} calendar={CAL}
        basemapStaging={staging} onBaseMapImageChange={vi.fn()} />,
    );

    const before = store.getState().domain;
    staging.remember(before.baseMap, staging.readCurrentBytes()!);
    const nextRef = { source: REPLACED_BASEMAP_SOURCE, meta: before.baseMap.meta };
    staging.remember(nextRef, validPng());
    act(() => { store.getState().applyCommandResult({ ...before, baseMap: nextRef }, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    act(() => { store.getState().applyUndoRedoResult(before, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(false);
  });
});

describe('B180: 書いている間の取り消しと、世代から開いた中身', () => {
  function replaceTo(
    store: StoreApi<SessionStore<DomainProject>>,
    staging: BasemapStaging,
    nextRef: { source: string; meta: DomainProject['baseMap']['meta'] },
    bytes: Uint8Array,
  ): DomainProject {
    const before = store.getState().domain;
    if (staging.bytesOf(before.baseMap) === undefined) staging.remember(before.baseMap, staging.readCurrentBytes()!);
    staging.remember(nextRef, bytes);
    act(() => { store.getState().applyCommandResult({ ...before, baseMap: nextRef }, createCommandResult({})); });
    return before;
  }

  it('差し替え B を書いている間に A へ取り消すと、書き終わった後も未保存のまま（表示は A、ディスクは B）', async () => {
    // 領域は App と同じく値で比べる（B の参照は A と同じ source・meta なので、領域の比べ方では見分けが付かない）。
    const store = createSessionStore<DomainProject>({ initialDomain: buildEmptyProject(), domainEquals: projectsEqual });
    const registry = new CommandRegistry();
    const staging = new BasemapStaging();
    const saveResolvers: Array<(r: SaveResponse) => void> = [];
    const api = makeApi({
      saveAs: vi.fn(async () => ({ ok: true as const, path: '/tmp/p.gimoza' })),
      save: vi.fn(() => new Promise<SaveResponse>((resolve) => { saveResolvers.push(resolve); })),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        basemapStaging={staging} onBaseMapImageChange={vi.fn()} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });

    const refA = { source: REPLACED_BASEMAP_SOURCE, meta: store.getState().domain.baseMap.meta };
    const bytesA = validPng();
    replaceTo(store, staging, refA, bytesA);
    await dispatchSave(registry);
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
    const domainA = store.getState().domain;

    const refB = { source: refA.source, meta: refA.meta };
    const bytesB = validPng();
    replaceTo(store, staging, refB, bytesB);
    await dispatchSave(registry);
    await waitFor(() => expect(saveResolvers).toHaveLength(1));

    act(() => { store.getState().applyUndoRedoResult(domainA, createCommandResult({})); });

    await act(async () => { saveResolvers[0]!({ ok: true, path: '/tmp/p.gimoza' }); });
    expect(store.getState().projectDirty).toBe(true);
  });

  it('世代から開いた（修復していない）中身でも、差し替えを取り消して元へ戻れば未保存の印が消える', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const staging = new BasemapStaging();
    const entry: BackupEntry = { id: 'b-1', savedAtMs: Date.UTC(2026, 9, 3), byteSize: 2048, featureCount: 3, sourceName: 'w.gimoza' };
    const api = makeApi({
      listBackups: vi.fn(async (): Promise<BackupListing> => ({ basis: 'file', sourceName: 'w.gimoza', entries: [entry] })),
      openBackup: vi.fn(async (): Promise<LoadResponse> => ({
        ok: true,
        path: '/d/w.gimoza.bak.0001790000000000-0000',
        manifest: serialize(buildEmptyProject()),
        baseMapImage: new Uint8Array(),
        commitToken: 'tok-backup',
        restoredFrom: { sourceName: 'w.gimoza', savedAtMs: entry.savedAtMs },
      })),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        basemapStaging={staging} onBaseMapImageChange={vi.fn()} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpenBackup); });
    const row = await screen.findByTestId('backup-row');
    await act(async () => { fireEvent.click(row); });
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));

    const before = replaceTo(store, staging, { source: REPLACED_BASEMAP_SOURCE, meta: store.getState().domain.baseMap.meta }, validPng());
    expect(store.getState().projectDirty).toBe(true);
    act(() => { store.getState().applyUndoRedoResult(before, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(false);
  });
});

describe('B197 / B210: 保存の前の確認の板を出している間に落としたファイルは開かず、そのファイルへ書かない', () => {
  function loadOf(path: string, token: string): LoadResponse {
    return {
      ok: true,
      path,
      manifest: serialize(buildEmptyProject()),
      baseMapImage: new Uint8Array(),
      commitToken: token,
    };
  }

  function dropOn(el: Element, path: string): void {
    fireEvent.drop(el, {
      dataTransfer: { files: [Object.assign(new File([], 'b.gimoza'), { path })] },
    });
  }

  async function dropWhilePreSave(): Promise<{
    store: StoreApi<SessionStore<DomainProject>>;
    api: TimeMapApi;
    saveReqs: SaveRequest[];
    statusMessages: StatusMessageStore;
  }> {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    const saveReqs: SaveRequest[] = [];
    const api = makeApi({
      load: vi.fn(async () => loadOf('/tmp/a.gimoza', 'tok-a')),
      loadDropped: vi.fn(async (p: string) => loadOf(p, 'tok-b')),
      save: vi.fn(async (req: SaveRequest): Promise<SaveResponse> => {
        saveReqs.push(req);
        return { ok: true, path: '/tmp/a.gimoza' };
      }),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL} statusMessages={statusMessages} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await dispatchSave(registry, store);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));

    await act(async () => { store.getState().applyCommandResult(askingDomain(), createCommandResult({})); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());
    expect(screen.queryByTestId('overwrite-confirm')).toBeNull();

    statusMessages.clear();
    await act(async () => { dropOn(screen.getByTestId('file-ops-backdrop'), '/tmp/b.gimoza'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull();
    expect(api.loadDropped).not.toHaveBeenCalled();
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(statusMessages.get()?.text).toBe(FILE_DROP_STRINGS.blockedByDialog);
    return { store, api, saveReqs, statusMessages };
  }

  it('A の板 → B を落とす → 板で［このまま保存する］: A の中身を A へ書き、B は開かない', async () => {
    const { store, api, saveReqs } = await dropWhilePreSave();

    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-confirm')); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
    expect(saveReqs[1]!.manifest.histories).toHaveLength(2);

    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(api.loadDropped).not.toHaveBeenCalled();
    expect(store.getState().domain.histories).toHaveLength(2);
    expect(api.save).toHaveBeenCalledTimes(2);
  });

  it('A の板 → B を落とす → 板で［キャンセル］: 何も書かず、B は開かない', async () => {
    const { store, api } = await dropWhilePreSave();

    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-cancel')); });
    await waitFor(() => expect(screen.queryByTestId('pre-save-dialog')).toBeNull());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull();
    expect(api.loadDropped).not.toHaveBeenCalled();
    expect(store.getState().domain.histories).toHaveLength(2);
    expect(store.getState().projectDirty).toBe(true);
  });

  it('板を閉じたあとに落としたファイルは、いつもどおり開く', async () => {
    const { store, api } = await dropWhilePreSave();
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-confirm')); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));

    await waitFor(() => expect(screen.queryByTestId('pre-save-dialog')).toBeNull());
    await act(async () => { dropOn(screen.getByTestId('file-ops-dropzone'), '/tmp/b.gimoza'); });
    await waitFor(() => expect(api.loadDropped).toHaveBeenCalledWith('/tmp/b.gimoza'));
    await waitFor(() => expect(store.getState().domain.histories).toHaveLength(0));
    expect(api.save).toHaveBeenCalledTimes(2);
  });
});

describe('B202: 書いている間の編集を、未保存の確認と「変更はありません」が取りこぼさない', () => {
  async function renderOpenedWithHeldSave(): Promise<{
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
      load: vi.fn(async () => okLoad()),
      save: vi.fn(() => new Promise<SaveResponse>((resolve) => { releases.push(resolve); })),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL} statusMessages={statusMessages} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    return { store, registry, api, statusMessages, releases };
  }

  async function settle(): Promise<void> {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  }

  it('(a) 未保存の確認で［保存して続行］→ 書いている間に編集 → 書き終わっても、新規にせずもう一度聞く', async () => {
    const { store, registry, api, releases } = await renderOpenedWithHeldSave();
    await touch(store);
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    await act(async () => { fireEvent.click(screen.getByTestId('unsaved-save')); });
    const confirm = screen.queryByTestId('overwrite-confirm');
    if (confirm !== null) await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await touch(store);
    const edited = store.getState().projectSettings;
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await settle();
    expect(store.getState().projectSettings).toBe(edited);
    expect(store.getState().projectDirty).toBe(true);
    expect(screen.getByTestId('unsaved-dialog')).toBeInTheDocument();
  });

  it('(b) 書いている間に保存前の中身へ取り消してから新規: 書き終わるのを待ち、未保存として聞く', async () => {
    const { store, registry, api, releases } = await renderOpenedWithHeldSave();
    const a = store.getState().domain;
    await act(async () => { store.getState().applyCommandResult({ ...a }, createCommandResult({})); });
    await dispatchSave(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await act(async () => { store.getState().applyUndoRedoResult(a, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(false);
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    await settle();
    expect(store.getState().domain).toBe(a);
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await settle();
    expect(store.getState().domain).toBe(a);
    expect(screen.getByTestId('unsaved-dialog')).toBeInTheDocument();
  });

  it('(c) 書いている間に保存前の中身へ取り消して Ctrl+S: 「変更はありません」と言わず、書き終わったあとで書く', async () => {
    const { store, registry, api, statusMessages, releases } = await renderOpenedWithHeldSave();
    const a = store.getState().domain;
    await act(async () => { store.getState().applyCommandResult({ ...a }, createCommandResult({})); });
    await dispatchSave(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await act(async () => { store.getState().applyUndoRedoResult(a, createCommandResult({})); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    expect(statusMessages.get()?.text).not.toBe(OVERWRITE_STRINGS.noChanges);
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
    await act(async () => { releases[1]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
  });

  it('(d) 書いている間に、何も変えずに Ctrl+S: 書き終わったあとで「変更はありません」と言い、もう 1 回は書かない', async () => {
    const { store, registry, api, statusMessages, releases } = await renderOpenedWithHeldSave();
    const a = store.getState().domain;
    await act(async () => { store.getState().applyCommandResult({ ...a }, createCommandResult({})); });
    await dispatchSave(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await settle();
    await waitFor(() => expect(statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.noChanges));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(store.getState().projectDirty).toBe(false);
  });

  it('(e) 書いている間に何も変えずに Ctrl+S したが、前の書き込みが失敗した: 並んだ保存が書く', async () => {
    const { store, registry, api, releases } = await renderOpenedWithHeldSave();
    const a = store.getState().domain;
    await act(async () => { store.getState().applyCommandResult({ ...a }, createCommandResult({})); });
    await dispatchSave(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await act(async () => { releases[0]!({ ok: false, reason: 'write-failed', message: 'disk full' }); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
    await act(async () => { releases[1]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
  });
});

describe('B201: 自動保存が書けなかったことを「最終保存」の枠へ出す', () => {
  async function renderArmed(save: TimeMapApi['save']): Promise<{
    store: StoreApi<SessionStore<DomainProject>>;
    registry: CommandRegistry;
    statusMessages: StatusMessageStore;
    seen: SaveStatus[];
    tick: () => Promise<void>;
    fire: () => Promise<void>;
  }> {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    const seen: SaveStatus[] = [];
    let fireTick: (() => void) | null = null;
    const api = makeApi({
      save,
      onAutoSaveTick: vi.fn((l: () => void) => { fireTick = l; return () => {}; }),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL}
        statusMessages={statusMessages} onSaveStatusChange={(st) => seen.push(st)} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    const fire = async (): Promise<void> => {
      await act(async () => { fireTick!(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    };
    const tick = async (): Promise<void> => {
      await touch(store);
      await fire();
    };
    return { store, registry, statusMessages, seen, tick, fire };
  }

  it('書き込みに失敗したら、理由つきで枠に出す。「直前の結果」は書き替えない', async () => {
    const save = vi.fn(async (): Promise<SaveResponse> => ({ ok: false, reason: 'write-failed', message: 'ディスクがいっぱいです。' }));
    const { statusMessages, seen, tick } = await renderArmed(save);
    const before = statusMessages.get();
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(seen[seen.length - 1]!.autoSaveFailure).toBe(OVERWRITE_STRINGS.failedWith('ディスクがいっぱいです。'));
    expect(statusMessages.get()).toBe(before);
  });

  it('次に書けたら消える', async () => {
    const save = vi
      .fn<TimeMapApi['save']>()
      .mockResolvedValueOnce({ ok: false, reason: 'write-failed', message: '使用中です。' })
      .mockResolvedValueOnce({ ok: true, path: '/tmp/p.gimoza' });
    const { seen, tick } = await renderArmed(save);
    await tick();
    expect(seen[seen.length - 1]!.autoSaveFailure).not.toBeNull();
    await tick();
    expect(save).toHaveBeenCalledTimes(2);
    expect(seen[seen.length - 1]!.autoSaveFailure).toBeNull();
  });

  it('保存済みの中身へ取り消して Ctrl+S: 「変更はありません」と言い、失敗の表示も消える', async () => {
    const save = vi.fn(async (): Promise<SaveResponse> => ({ ok: false, reason: 'write-failed', message: '使用中です。' }));
    const { store, registry, statusMessages, seen, fire } = await renderArmed(save);
    const saved = store.getState().domain;
    await act(async () => { store.getState().applyCommandResult({ ...saved }, createCommandResult({})); });
    await fire();
    expect(seen[seen.length - 1]!.autoSaveFailure).not.toBeNull();
    await act(async () => { store.getState().applyUndoRedoResult(saved, createCommandResult({})); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    expect(statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.noChanges);
    expect(save).toHaveBeenCalledTimes(1);
    expect(seen[seen.length - 1]!.autoSaveFailure).toBeNull();
  });

  it('保存を止める種類の食い違いで書かなかったときも出す', async () => {
    const save = vi.fn(async (): Promise<SaveResponse> => ({ ok: true, path: '/tmp/p.gimoza' }));
    const { store, seen, fire } = await renderArmed(save);
    const orphan = leafTile('o', 0, 0, 10, 10, 'nobody');
    await act(async () => {
      store.getState().applyCommandResult({
        ...buildEmptyProject(),
        histories: [
          {
            featureId: fid('o'),
            series: { entries: [{ anchor: anchorOf('anchor-o', [orphan.feature], orphan.vertices), start: timePointYear(1000), end: null, secondary: false }] },
          },
        ],
      }, createCommandResult({}));
    });
    await fire();
    expect(save).not.toHaveBeenCalled();
    expect(seen[seen.length - 1]!.autoSaveFailure).toEqual(expect.any(String));
  });
});

describe('開くときに、上位領域の歴史の錨の中の下位領域の記録を揃える（B58。計画 §2 の案 C）', () => {
  /** 上位領域 P の歴史の錨の中に、下位領域 a・b が書かれている（実データと同じ形）。 */
  function nestedDomain(): DomainProject {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const b = leafTile('b', 10, 0, 10, 10, 'P', [a]);
    return {
      ...buildEmptyProject(),
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              {
                anchor: anchorOf('anchor-P', [a.feature, b.feature, aggregate('P')], [...a.vertices, ...b.vertices]),
                start: timePointYear(1000),
                end: null,
                secondary: false,
              },
            ],
          },
        },
      ],
    };
  }

  const PATH = '/tmp/nested.gimoza';
  const loadOf = (domain: DomainProject) => async (): Promise<LoadResponse> => ({
    ok: true,
    path: PATH,
    manifest: serialize(domain),
    baseMapImage: new Uint8Array(),
    commitToken: 'tok-nested',
  });

  async function openWith(load: () => Promise<LoadResponse>, saved: SaveRequest[]) {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    const api = makeApi({
      load: vi.fn(load),
      save: vi.fn(async (req: SaveRequest): Promise<SaveResponse> => {
        saved.push(req);
        return { ok: true, path: PATH };
      }),
    });
    render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL} statusMessages={statusMessages} />,
    );
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(store.getState().domain.histories.length).toBeGreaterThan(0));
    return { store, registry, api, statusMessages };
  }

  it('修復のダイアログを出さずに揃え、件数を 1 回言い、未保存の印は付けない。次の上書き保存は揃えた形を書く', async () => {
    const saved: SaveRequest[] = [];
    const { store, registry, api, statusMessages } = await openWith(loadOf(nestedDomain()), saved);
    expect(screen.queryByTestId('repair-dialog')).toBeNull();
    expect(store.getState().domain.histories.map((h) => String(h.featureId))).toEqual(['P', 'a', 'b']);
    expect(statusMessages.get()?.text).toBe(REPAIR_STRINGS.movedToOwnSeries(2));
    expect(store.getState().projectDirty).toBe(false);

    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    expect(screen.queryAllByTestId('overwrite-confirm')).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getAllByTestId('overwrite-confirm')[0]!); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    const written = saved[0]!.manifest;
    expect(written.histories.map((h) => h.featureId)).toEqual(['P', 'a', 'b']);
    expect(written.histories[0]!.entries[0]!.anchor.snapshot.features.map((f) => f.id)).toEqual(['P']);
  });

  it('揃えた形で書いたファイルをもう一度開くと、件数を言わず、そのまま反映する', async () => {
    const saved: SaveRequest[] = [];
    const first = await openWith(loadOf(nestedDomain()), saved);
    const lifted = first.store.getState().domain;
    cleanup();
    const again = await openWith(loadOf(lifted), []);
    expect(again.statusMessages.get()).toBeNull();
    expect(again.store.getState().domain.histories.map((h) => String(h.featureId))).toEqual(['P', 'a', 'b']);
    await act(async () => { again.registry.dispatch(COMMAND_ID.FileSave); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(again.api.save).not.toHaveBeenCalled();
    expect(again.statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.noChanges);
  });

  function conflictingRecordDomain(): DomainProject {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const other = { ...c.feature, attributes: createBasicAttributes('別の名前', 0, 1) };
    return {
      ...buildEmptyProject(),
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              { anchor: anchorOf('P-100', [p.feature], p.vertices), start: timePointYear(100), end: null, secondary: false },
              { anchor: anchorOf('P-150', [p.feature, other], [...p.vertices, ...c.vertices]), start: timePointYear(150), end: null, secondary: false },
            ],
          },
        },
        { featureId: fid('c'), series: { entries: [{ anchor: anchorOf('c-100', [c.feature], c.vertices), start: timePointYear(100), end: null, secondary: false }] } },
      ],
    };
  }

  function orphanCarrierDomain(): DomainProject {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const b = leafTile('b', 20, 0, 10, 10, 'P');
    return {
      ...buildEmptyProject(),
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              {
                anchor: anchorOf('P-100', [b.feature, a.feature, aggregate('P')], [...b.vertices, ...a.vertices]),
                start: timePointYear(100),
                end: null,
                secondary: false,
              },
            ],
          },
        },
        { featureId: fid('O'), series: { entries: [{ anchor: anchorOf('O-200', [a.feature], a.vertices), start: timePointYear(200), end: null, secondary: false }] } },
      ],
    };
  }

  async function openToDialog(domain: DomainProject) {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    const api = makeApi({ load: vi.fn(loadOf(domain)) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} statusMessages={statusMessages} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    return { store, statusMessages };
  }

  const placementRowText = INCONSISTENCY_LABEL_TEXT.recordOutsideOwnSeries;

  it('(a) 同じ年に中身の違う記録が 2 か所にある形: 開く前に行が出て、移すと揃い、捨てた件数を言う', async () => {
    const { store, statusMessages } = await openToDialog(conflictingRecordDomain());
    // 置き場の行と、前からある「同じ地物が複数あります」（150 年に c が 2 か所）の行。
    const rows = screen.getAllByTestId(/^repair-row-\d+$/);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(placementRowText);
    expect(rows[0]).toHaveTextContent(PERSISTENCE_MESSAGES.repairMoveRecordsToOwnSeries);
    expect(store.getState().domain.histories).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByTestId('repair-apply')); });
    await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).toBeNull());
    const domain = store.getState().domain;
    expect(domain.histories.map((h) => String(h.featureId))).toEqual(['P', 'c']);
    expect(detectRecordsOutsideOwnSeries(domain.histories)).toEqual([]);
    expect(checkConsistency(domain, CAL).inconsistencies).toEqual([]);
    expect(statusMessages.get()?.text).toBe(REPAIR_STRINGS.loaded({ repaired: 1, discarded: 1, kept: 0 }));
  });

  it('(b) 持ち主の居ない歴史にも載っている形: 孤立した歴史の行と置き場の行が出て、既定のまま当てると揃う', async () => {
    const { store } = await openToDialog(orphanCarrierDomain());
    // 孤立した歴史の行、置き場の行、前からある「同じ地物が複数あります」（200 年に a が 2 か所）の行。
    const rows = screen.getAllByTestId(/^repair-row-\d+$/);
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent(placementRowText);
    expect(screen.getByTestId(`repair-option-0-${REPAIR_OPTION.MaterializeOrphanHistory}`)).toBeChecked();
    await act(async () => { fireEvent.click(screen.getByTestId('repair-apply')); });
    await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).toBeNull());
    const domain = store.getState().domain;
    expect(domain.histories.map((h) => String(h.featureId)).sort()).toEqual(['P', 'a', 'b']);
    expect(detectRecordsOutsideOwnSeries(domain.histories)).toEqual([]);
    expect(checkConsistency(domain, CAL).inconsistencies).toEqual([]);
    const a = domain.histories.find((h) => h.featureId === fid('a'))!;
    expect(a.series.entries.map((e) => e.start.year)).toEqual([100, 200]);
    expect(a.series.entries.map((e) => e.anchor.snapshot.features[0]!.parentId)).toEqual([fid('P'), fid('P')]);
  });

  it('(b) 孤立した歴史の行で「捨てる」を選ぶと、その歴史の記録は揃える処理で救われずに消え、ほかは揃う', async () => {
    const { store } = await openToDialog(orphanCarrierDomain());
    await act(async () => { fireEvent.click(screen.getByTestId(`repair-option-0-${REPAIR_OPTION.DropOrphanHistory}`)); });
    await act(async () => { fireEvent.click(screen.getByTestId('repair-apply')); });
    await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).toBeNull());
    const domain = store.getState().domain;
    expect(domain.histories.map((h) => String(h.featureId)).sort()).toEqual(['P', 'a', 'b']);
    expect(checkConsistency(domain, CAL).inconsistencies).toEqual([]);
    const a = domain.histories.find((h) => h.featureId === fid('a'))!;
    expect(a.series.entries.map((e) => e.start.year)).toEqual([100]);
  });

  it.each([
    ['中身の違う記録が 2 か所にある形', conflictingRecordDomain],
    ['持ち主の居ない歴史にも載っている形', orphanCarrierDomain],
  ])('中止すると何も反映しない（%s）', async (_name, broken) => {
    const { store } = await openToDialog(broken());
    await act(async () => { fireEvent.click(screen.getByTestId('repair-abort')); });
    await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).toBeNull());
    expect(store.getState().domain.histories).toEqual([]);
  });
});
