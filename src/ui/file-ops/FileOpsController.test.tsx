// U39 integration test (jsdom): the FileOpsController BRIDGE (受け入れ基準 1-6).
// Proves the file-ops flows are actually wired to the live ports: the ファイル
// commands register on the U20 registry and reach U15's typed IPC; the FR-107
// unsaved warning + FR-106 repair modals open and drive the flow; a loaded
// project reflects into the U16 store; the FR-10 zoom clamp range is supplied to
// U17; and the window-close quit guard is registered. This is the seam the review
// flagged as missing — the modules are no longer dead code behind App.tsx.

import type React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StoreApi } from 'zustand/vanilla';

// BUG #2 (repair retry banner) needs a load whose FIRST chosen repair leaves the
// project inconsistent so the SECOND repair dialog re-opens with the unresolved
// banner. Crafting a domain project that provably fails to self-heal is brittle, so
// we override ONLY repair-flow's apply step with a per-test outcome queue; the rest
// of repair-flow (buildRepairRows / allChoicesMade / setRepairChoice / labels /
// REPAIR_OUTCOME) stays REAL so the RepairDialog still renders real, pickable rows.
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
import { BUNDLE_KIND } from '../discovery/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';

const CAL = getCalendar('gregorian');

/** 地物 1 つ（最上位の末端地物）だけの企画。保存の前の検査に何も掛からない。 */
function oneTileDomain(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      {
        featureId: fid('a'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: timePointYear(1000), end: null },
          ],
        },
      },
    ],
  };
}

function makeStore(): StoreApi<SessionStore<DomainProject>> {
  return createSessionStore<DomainProject>({ initialDomain: buildEmptyProject() });
}

/**
 * A stub TimeMapApi where each call's outcome is overridable per test.
 *
 * 既定の保存と確定は、主プロセスの保存先を本物と同じ規則で写す（横断レビュー 2026-11-21 の「検査が
 * 確かめていないもの」）: 読んだだけでは保存先は動かず、読み込みの印（commitToken）を確定したときに
 * 動く（世代から開いたものは未確定へ戻す）。名前を付けて保存は選んだ先へ動かす。上書き保存は主プロセスの
 * いまの保存先を返す（保存先が無ければ本物は保存の画面を出すので、選んだ先として既定のパスを返す）。
 * 以前は上書き保存がいつも `/tmp/p.gimoza` を返し、開いたパスと保存後のパスが食い違ったまま回っていた。
 * 読み込みの口を上書きした検査でも、返した印は預かる（確定の既定が合わせられるように）。
 */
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
    // 決定 (2): アプリ側の設定（初回ガイドの覚え書き）。ここでは使わないスタブ。
    readAppPrefs: vi.fn(async () => DEFAULT_APP_PREFS),
    writeAppPrefs: vi.fn(async () => ({ ok: true as const, prefs: DEFAULT_APP_PREFS })),
    // 増分 8D: 世代の一覧と、一覧の id で開く口（既定は基準なし）。
    listBackups: vi.fn(async (): Promise<BackupListing> => ({ basis: 'none' })),
    openBackup: vi.fn(async (): Promise<LoadResponse> => ({ ok: false, reason: 'cancelled' })),
    // 増分 8D の手直し: 地物数を後から埋める・1 回の終わり・数だけ・新規。
    countBackupFeatures: vi.fn(async (): Promise<number | null> => null),
    endBackupChoice: vi.fn(async () => {}),
    countBackups: vi.fn(async (): Promise<BackupCount> => ({ basis: 'none' })),
    forgetSaveTarget: vi.fn(async () => {
      mainTarget = null;
      staged = null;
    }),
    // FR-107 close ブリッジ購読（このコントローラは購読しない — App.tsx が host 側で
    // 繋ぐ）。契約の全面を満たすためのスタブ。
    onCloseRequest: vi.fn(() => () => {}),
    appendLog: vi.fn(async () => {}),
    openImage: vi.fn(async (): Promise<OpenImageResponse> => ({ ok: false, reason: 'cancelled' })),
    // UC1 round-2: the renderer commits a loaded file's token at the reflect commit point.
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

/** 画像を選んだときの主プロセスの答え。 */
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

/** A LoadResponse that succeeds, carrying a fresh empty-project manifest. */
function okLoad(): LoadResponse {
  const manifest: Manifest = serialize(buildEmptyProject());
  return { ok: true, path: '/tmp/loaded.gimoza', manifest, baseMapImage: new Uint8Array() };
}

afterEach(() => {
  cleanup();
  applyOutcomeQueue.length = 0;
  vi.clearAllMocks();
});


/** 設定を 1 つ切り替えて未保存の印を立てる（上書き保存が書く状態にする）。 */
async function touch(store: StoreApi<SessionStore<DomainProject>>): Promise<void> {
  await act(async () => {
    store.getState().updateProjectSetting('gridVisible', !store.getState().projectSettings.gridVisible);
  });
}

/**
 * 保存を実行する。**上書き確認**（設計書 §H.6 / 実装計画 増分 1 の中身 3）が出たら
 * 「上書き保存する」を押して先へ進める。保存先が未確定の新規では確認は出ない（名前を
 * 付けて保存へ落ち、main のネイティブダイアログが聞く）。同じセッションで 2 回目以降の
 * 同じ先への保存でも出ない（確認は初回だけ）。
 */
async function dispatchSave(
  reg: CommandRegistry,
  edited?: StoreApi<SessionStore<DomainProject>>,
): Promise<void> {
  // 変更の無い上書き保存は書かない（バグ狩り 2026-11-08-3 の 1-5）。保存の中身を見る検査では、
  // 先に設定を 1 つ切り替えて未保存の印を立ててから押す。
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

describe('FileOpsController registers the ファイル commands on the U20 registry (受け入れ基準 1/6)', () => {
  it('registers New / Open / Save / Save As', () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    render(
      <FileOpsController store={store} registry={registry} api={makeApi()} calendar={CAL} />,
    );
    expect(registry.isRegistered(COMMAND_ID.FileNew)).toBe(true);
    expect(registry.isRegistered(COMMAND_ID.FileOpen)).toBe(true);
    expect(registry.isRegistered(COMMAND_ID.FileSave)).toBe(true);
    expect(registry.isRegistered(COMMAND_ID.FileSaveAs)).toBe(true);
  });
});

describe('保存 reaches U15 typed IPC (受け入れ基準 1 / FR-105)', () => {
  it('a new (never-saved) project routes 保存 → 名前を付けて保存', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi();
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave);
    });
    // First save of a fresh project委譲s to Save As (no path yet, spec §A).
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    expect(api.save).not.toHaveBeenCalled();
  });
});

describe('保存中の編集は dirty を失わない (finding 2: lost-edit guard)', () => {
  it('an edit landing DURING the async save keeps projectDirty after onSaved', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    // A deferred saveAs we resolve manually, so we can edit mid-write.
    let resolveSave!: (r: SaveResponse) => void;
    const saveAs = vi.fn(
      () => new Promise<SaveResponse>((resolve) => { resolveSave = resolve; }),
    );
    const api = makeApi({ saveAs });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    // Mark dirty (a domain edit) so a save has something to clear.
    act(() => { store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    // Start the save (fresh project → Save As). It serializes the CURRENT domain.
    await dispatchSave(registry);
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));

    // The user edits DURING the in-flight write: swap to a NEW domain reference.
    act(() => { store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({})); });

    // Now the IPC write completes.
    await act(async () => { resolveSave({ ok: true, path: '/tmp/p.gimoza' }); });

    // The post-write state contains the mid-save edit, which is NOT on disk, so
    // dirty MUST stay set — the edit is not silently marked saved.
    await waitFor(() => expect(store.getState().projectDirty).toBe(true));
  });

  it('a project-SETTING change landing DURING the async save keeps projectDirty (settings half of the lost-edit guard)', async () => {
    // Regression for the lost-edit guard's SETTINGS hole: the save folds the store's
    // projectSettings/appSettings into the manifest's uiSettings, so a mid-write
    // setting change (e.g. zoomMax) is NOT on disk. markClean used to compare the
    // domain reference ALONE, which is unchanged by updateProjectSetting, so it
    // wrongly cleared dirty and silently dropped the new setting. Now markClean also
    // compares both settings slices, so a settings-only mid-write change keeps dirty.
    const store = makeStore();
    const registry = new CommandRegistry();
    let resolveSave!: (r: SaveResponse) => void;
    const saveAs = vi.fn(
      () => new Promise<SaveResponse>((resolve) => { resolveSave = resolve; }),
    );
    const api = makeApi({ saveAs });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    // Mark dirty via a project-SETTING change only (no domain edit) and start a save.
    act(() => { store.getState().updateProjectSetting('zoomMax', 20); });
    expect(store.getState().projectDirty).toBe(true);
    await dispatchSave(registry);
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));

    // The user changes ANOTHER project setting DURING the in-flight write. This
    // re-arms projectDirty but leaves the domain reference untouched.
    act(() => { store.getState().updateProjectSetting('zoomMax', 35); });

    // The IPC write (carrying zoomMax=20) completes.
    await act(async () => { resolveSave({ ok: true, path: '/tmp/p.gimoza' }); });

    // The mid-save setting (zoomMax=35) is NOT on disk, so dirty MUST stay set —
    // the setting change is not silently marked saved.
    await waitFor(() => expect(store.getState().projectDirty).toBe(true));
    expect(store.getState().projectSettings.zoomMax).toBe(35);
  });

  it('saves are serialized: 保存A→設定変更→保存B→A完了 does not clear dirty against B (interleave guard)', async () => {
    // Regression for the single-snapshot interleave hole: with overlapping saves, a
    // second save's snapshot used to overwrite the first's, so the first save's
    // completion marked the project clean against the WRONG snapshot. Serializing
    // saves ensures save B does not even start until save A completes, so A's
    // completion compares against A's own snapshot.
    const store = makeStore();
    const registry = new CommandRegistry();
    const resolvers: Array<(r: SaveResponse) => void> = [];
    const save = vi.fn(
      () => new Promise<SaveResponse>((resolve) => { resolvers.push(resolve); }),
    );
    // Pre-establish a save path so 保存 routes to save (not saveAs).
    const api = makeApi({ save });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    // Give the project a save path (a successful saveAs) so subsequent saves use save().
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    // Dirty via a setting, start save A.
    act(() => { store.getState().updateProjectSetting('zoomMax', 20); });
    await dispatchSave(registry);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    // Change a setting, then dispatch save B — but B must NOT start while A is still
    // in flight (serialized): save() is still called only once.
    act(() => { store.getState().updateProjectSetting('zoomMax', 30); });
    await dispatchSave(registry);
    expect(save).toHaveBeenCalledTimes(1); // B is queued behind A, not started

    // A completes. Its snapshot held zoomMax=20, but the live store is now zoomMax=30,
    // so A's completion must NOT clear dirty.
    await act(async () => { resolvers[0]!({ ok: true, path: '/tmp/p.gimoza' }); });
    expect(store.getState().projectDirty).toBe(true);

    // Now B actually starts (the chain advanced) and completes; its snapshot matches
    // the live state (zoomMax=30, no further change), so dirty clears.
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
    // No edit during the (immediate) write ⇒ dirty cleared.
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
  });
});

describe('キュー済み保存の宛先は直列化「実行時」に再評価する (HIGH-1: dispatch 時固定の data-loss 回帰)', () => {
  // The repro Codex flagged: a plain 保存 that queues behind an in-flight save fixed its
  // save/saveAs decision AT DISPATCH. If the save target goes away while it waits, running it as a
  // plain `save` atomic-writes to main's currentPath — a file the renderer no longer targets.
  // The destination MUST be re-evaluated at serialized EXECUTION time.
  //
  // B197 / B202 のあと: 新規・開くで文書が差し替わる場合は、開く・新規が走っている保存を待ってから
  // 差し替え（B202 (b)）、列の保存は頼まれた文書が変わっていればやめる（B197）。同じ文書のまま
  // 保存先だけが外れるのは、読み込みの保存先の確定に失敗して取り下げた場合で、ここではその形を見る。
  it('保存先の確定の返事を待つ間に保存A・保存B → 確定が失敗して取り下げ → A は saveAs、B は A が決めた先へ', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const save = vi.fn(async () => ({ ok: true as const, path: '/tmp/saveas.gimoza' }));
    // 保存A の書き込みは止めておく（書いている間に編集して、保存B に書く中身を持たせる。B210 (1)）。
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

    // 1) A を開く。保存先の確定（commitLoadedPath）は返事を止めておく。
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(commitLoadedPath).toHaveBeenCalledWith('tok-a'));

    // 2) 保存A・保存B を頼む。どちらも needsSaveAs=false で頼まれ、確定の返事を待つ。
    await dispatchSave(registry, store);
    await dispatchSave(registry, store);
    expect(save).not.toHaveBeenCalled();
    expect(saveAs).not.toHaveBeenCalled();

    // 3) 確定が失敗する → 描画側は保存先を取り下げる（savePath=null）。文書は A のまま。
    await act(async () => { rejectCommit(new Error('commit failed')); await Promise.resolve(); });

    // 4) 保存A は実行時に生の保存先（null）を読み直して名前を付けて保存へ落ちる。保存B は、A が決めた
    //    新しい先へ上書き保存する。前のファイル（主プロセスが指したまま）へ plain-save した保存は無い。
    //    保存B は番が来たときに中身を比べる（A と同じなら書かない）ので、A を書いている間に 1 つ変える。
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

    // 新規: 保存が走っている間は差し替えない（未保存の確認もまだ出さない）。
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull();
    await act(async () => { saveResolvers[0]!({ ok: true, path: '/tmp/a.gimoza' }); });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await act(async () => { saveResolvers[1]!({ ok: true, path: '/tmp/a.gimoza' }); });

    // 書き終わって未保存の印が下りたので、新規はそのまま進む。書いたのは 2 本とも A の中身。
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
    // A clean Open now reflects via the atomic whole-state swap reflectLoadedProject
    // (finding 4 + bughunt2): it discards stale selection/tool/focus, hydrates the
    // settings, AND clears dirty in one rollback-safe transition, rather than the
    // bare domain swap (which left them dangling) or the earlier non-atomic
    // two-call pair of swapping the domain and then the settings (which could strand a swapped domain
    // alongside old settings if the hydrate threw).
    const reflect = vi.spyOn(store.getState(), 'reflectLoadedProject');
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    // Empty-project manifest ⇒ empty consistency report ⇒ ReflectDirect (no modal).
    await waitFor(() => expect(reflect).toHaveBeenCalledTimes(1));
    // A fresh load is a CLEAN baseline (reflectLoadedProject clears dirty).
    expect(store.getState().projectDirty).toBe(false);
    expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument();
  });
});

describe('未保存警告ダイアログ (FR-107 / 受け入れ基準 2)', () => {
  it('clean Open proceeds directly (no warning, 受け入れ基準 2 末項)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => okLoad()) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    await waitFor(() => expect(api.load).toHaveBeenCalled());
    expect(screen.queryByTestId('unsaved-modal-root')).not.toBeInTheDocument();
  });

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
    // dirty ⇒ the 3-choice warning appears (受け入れ基準 2).
    await waitFor(() => expect(screen.getByTestId('unsaved-modal-root')).toBeInTheDocument());
    expect(screen.getByTestId('unsaved-save')).toBeInTheDocument();
    expect(screen.getByTestId('unsaved-discard')).toBeInTheDocument();
    expect(screen.getByTestId('unsaved-cancel')).toBeInTheDocument();

    // キャンセル aborts: the load is NOT performed (未保存データ保護).
    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    await waitFor(() =>
      expect(screen.queryByTestId('unsaved-modal-root')).not.toBeInTheDocument(),
    );
    expect(api.load).not.toHaveBeenCalled();
  });

  it('a project-SETTING change alone arms the unsaved warning on Open (受け入れ基準 2 / 単一基準)', async () => {
    // Regression for the split-truth dirty bug: a setting change (e.g. ズーム制限,
    // FR-109) sets store.projectDirty but did NOT used to reach the guard's isDirty().
    // Now the guard reads the SAME projectDirty, so a settings-only change warns.
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => okLoad()) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    // Change ONLY a project setting — no domain edit. This marks projectDirty.
    act(() => {
      store.getState().updateProjectSetting('zoomMax', 25);
    });
    expect(store.getState().projectDirty).toBe(true);

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileOpen);
    });
    // dirty (settings-only) ⇒ the 3-choice warning appears, all 3 paths guarded.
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
    // The quit guard opens the warning on a settings-only dirty state (it does not
    // close immediately) — proving the THIRD path observes the same single basis.
    let resolved: boolean | null = null;
    await act(async () => {
      void runGuard!().then((v) => {
        resolved = v;
      });
    });
    await waitFor(() => expect(screen.getByTestId('unsaved-modal-root')).toBeInTheDocument());
    expect(resolved).toBeNull(); // still awaiting the user's choice, not auto-closed
    // キャンセル aborts the close.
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
    // The controller's overlay container is pointer-events:none and cannot be the
    // real drop target in a browser hit-test; the host binds the EXPOSED handlers
    // onto a pointer-active layer. This test drives that host-bound path — the same
    // one App.tsx uses — instead of dispatching on the pointer-events:none element.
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

    // The host receives real handlers it can bind onto the app-shell root.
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
    // The drop is a valid drop target (preventDefault) and routes through loadDropped.
    expect(dropEvent.preventDefault).toHaveBeenCalled();
    await waitFor(() => expect(loadDropped).toHaveBeenCalledWith('/abs/p.gimoza'));
    // D&D goes through the SAME reflect path as the menu load (reflectLoadedProject).
    await waitFor(() => expect(reflect).toHaveBeenCalledTimes(1));
  });
});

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
    // 読み込みを中止 closes the modal without reflecting (修復せず中止).
    fireEvent.click(screen.getByTestId('repair-abort'));
    await waitFor(() =>
      expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument(),
    );
  });

  /** Pick the first repair option in every row, then click 修復して読み込む. */
  async function chooseAllAndApply(): Promise<void> {
    // 増分 8D: どの行も最初の方法が選ばれた状態で始まり、直し方が 1 つしか無い行には
    // ラジオが無い（N-22）。ラジオがあれば押してもよい（同じ選択になる）。
    for (const radio of screen.queryAllByRole('radio')) {
      fireEvent.click(radio);
    }
    await act(async () => {
      fireEvent.click(screen.getByTestId('repair-apply'));
    });
  }

  it('BUG #2: a first Unresolved re-opens the dialog WITH the unresolved banner (live flow)', async () => {
    // First chosen repair leaves the project inconsistent (Unresolved); the retry
    // then resolves it. The banner — tested in isolation in RepairDialog.test.tsx —
    // must now be REACHABLE through the live controller flow (it never was before).
    const store = makeStore();
    const registry = new CommandRegistry();
    const api = makeApi({ load: vi.fn(async () => brokenLoad()) });
    applyOutcomeQueue.push(
      // 1st apply → still broken: re-present with the banner.
      { outcome: REPAIR_OUTCOME.Unresolved, project: buildEmptyProject(), remaining: { ok: false, inconsistencies: [{ kind: 'shape-preservation', featureIds: [], featureNames: ['A'], detail: 'x' }] } },
      // 2nd apply (after the retry) → resolved.
      { outcome: REPAIR_OUTCOME.Applied, project: buildEmptyProject() },
    );
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    // First dialog: NO unresolved banner.
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    expect(screen.queryByTestId('repair-unresolved')).not.toBeInTheDocument();

    // Choose + apply → the first repair is Unresolved, so the dialog re-opens.
    await chooseAllAndApply();
    // The retry dialog now shows the banner (BUG #2: previously always unresolved={false}).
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

    // The flow surfaces the explicit failure notice and does NOT reflect a project.
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(REPAIR_STRINGS.abortedUnresolved));
    expect(reflect).not.toHaveBeenCalled();
    // The modal is closed (the load ended, not looping forever).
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
    // Initial supply on mount (default 1×..50×).
    expect(supplyZoomRange).toHaveBeenCalledWith({ minZoom: 1, maxZoom: 50 });

    act(() => {
      store.getState().updateProjectSetting('zoomMax', 25);
    });
    expect(supplyZoomRange).toHaveBeenLastCalledWith({ minZoom: 1, maxZoom: 25 });
  });
});

describe('プロジェクト設定の永続化 + ロード時反映 (二重真実源 回帰)', () => {
  // Regression for the split-truth settings bug: the settings panel writes the U16
  // store's projectSettings/appSettings, but the only thing persistence serialized
  // was the narrow domain.settings — so (1) a settings change was DROPPED on save,
  // and (2) a load never hydrated the store, leaving a previous project's settings
  // lingering. The fix folds the live store settings into the saved manifest's `ui`
  // block and hydrates the store from a loaded project's `ui` block.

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

    // The user changes grid spacing, zoom limit and the area-label threshold via the
    // panel (these write ONLY the store's projectSettings — not domain.settings).
    act(() => {
      store.getState().updateProjectSetting('gridSpacingDeg', 30);
      store.getState().updateProjectSetting('zoomMax', 25);
      store.getState().updateProjectSetting('areaLabelOccupancyThreshold', 0.5);
    });

    await act(async () => {
      registry.dispatch(COMMAND_ID.FileSave); // fresh project → saveAs
    });
    await waitFor(() => expect(saveAs).toHaveBeenCalledTimes(1));

    // The serialized manifest carries the user's settings in the `ui` block — NOT
    // the defaults, and NOT just the narrow domain.settings subset.
    expect(savedManifest).not.toBeNull();
    expect(savedManifest!.ui?.project.gridSpacingDeg).toBe(30);
    expect(savedManifest!.ui?.project.zoomMax).toBe(25);
    expect(savedManifest!.ui?.project.areaLabelOccupancyThreshold).toBe(0.5);
  });

  it('saved settings ROUND-TRIP through a re-load into the store (load 反映)', async () => {
    // First store: change settings and capture the saved manifest.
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

    // 1-3: アプリ全体設定（renderFps）はプロジェクトのファイルに入らない。
    expect(JSON.stringify(savedManifest)).not.toContain('renderFps');

    // Second store (a fresh app): load the saved manifest. The store must hydrate
    // to the SAVED project values, not the defaults (default zoomMax 50).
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
    // アプリ全体設定はファイルから来ない（この店の値＝既定のまま）。
    expect(storeB.getState().appSettings.renderFps).toBe(60);
    // A fresh load is a CLEAN baseline (reflectLoadedProject clears dirty as it swaps).
    expect(storeB.getState().projectDirty).toBe(false);
  });

  it('loading another project REPLACES the previous project settings (持ち越し防止)', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    // The user first changes a setting in the CURRENT project (not yet relevant to
    // disk — we just want a non-default live value the load must overwrite).
    act(() => {
      store.getState().updateProjectSetting('zoomMax', 9999);
      // Treat it as already saved so Open proceeds without the unsaved warning —
      // this test is about settings REPLACEMENT on load, not the dirty guard.
      store.getState().markProjectSaved();
    });
    expect(store.getState().projectSettings.zoomMax).toBe(9999);

    // Build a loaded project whose persisted settings differ (zoomMax 12).
    const loaded = buildEmptyProject();
    const loadedWithUi: DomainProject = {
      ...loaded,
      uiSettings: {
        project: { ...loaded.uiSettings!.project, zoomMax: 12 },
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
    // The loaded project's setting REPLACES the previous one — it does not linger.
    await waitFor(() => expect(store.getState().projectSettings.zoomMax).toBe(12));
  });

  it('loading a pre-`ui` (old-format) project resets settings to DEFAULTS, not the previous project (持ち越し防止)', async () => {
    // Regression (bughunt): an old-format .gimoza carries NO uiSettings. The domain
    // swap does not touch the settings slices, and an empty `{}` hydrate keeps the
    // CURRENT settings — so a previous project's edited zoom/grid/timeline settings
    // used to leak into the freshly-loaded old-format project. The load path must
    // hydrate the EXPLICIT defaults for a pre-`ui` manifest so nothing carries over
    // (now via the atomic reflectLoadedProject).
    const store = makeStore();
    const registry = new CommandRegistry();
    // The user edits several settings in the CURRENT project. Mark saved so Open
    // proceeds without the unsaved warning (this test is about settings RESET, not dirty).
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

    // Build an OLD-FORMAT manifest: a project WITHOUT uiSettings serializes to a
    // pre-`ui` manifest (no `ui` block) that deserializes back to no uiSettings.
    const { uiSettings: _omit, ...oldFormatProject } = buildEmptyProject();
    void _omit;
    const oldManifest = serialize(oldFormatProject);
    expect(oldManifest.ui).toBeUndefined();
    const api = makeApi({
      load: vi.fn(async () => ({
        ok: true as const,
        path: '/tmp/old.gimoza',
        manifest: oldManifest,
        baseMapImage: new Uint8Array(),
      })),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => registry.dispatch(COMMAND_ID.FileOpen));
    // Every edited setting reverts to its default — the previous project's values
    // do NOT linger across the old-format load.
    await waitFor(() => expect(store.getState().projectSettings.zoomMax).toBe(DEFAULT_PROJECT_SETTINGS.zoomMax));
    const s = store.getState();
    expect(s.projectSettings.gridSpacingDeg).toBe(DEFAULT_PROJECT_SETTINGS.gridSpacingDeg);
    expect(s.projectSettings.timelineMinYear).toBe(DEFAULT_PROJECT_SETTINGS.timelineMinYear);
    expect(s.projectSettings.timelineMaxYear).toBe(DEFAULT_PROJECT_SETTINGS.timelineMaxYear);
    // 1-3: アプリ全体設定は読み込みで変えない（前の値 15 のまま。どのプロジェクトでも共通）。
    expect(s.appSettings.renderFps).toBe(15);
    // The derived timeline range mirror also reverts to the default range.
    expect(s.timelineMin).toEqual(timePointYear(DEFAULT_PROJECT_SETTINGS.timelineMinYear));
    expect(s.timelineMax).toEqual(timePointYear(DEFAULT_PROJECT_SETTINGS.timelineMaxYear));
    // A fresh load is a CLEAN baseline.
    expect(s.projectDirty).toBe(false);
  });
});

describe('終了確認ガード (FR-107)', () => {
  it('registers a window-close quit guard runner', () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let registered: (() => Promise<boolean>) | null = null;
    const registerWindowClose: WindowCloseHook = (runGuard) => {
      registered = runGuard;
      return () => {};
    };
    render(
      <FileOpsController
        store={store}
        registry={registry}
        api={makeApi()}
        calendar={CAL}
        registerWindowClose={registerWindowClose}
      />,
    );
    expect(registered).not.toBeNull();
    expect(typeof registered).toBe('function');
  });
});

describe('自動保存ティックの購読 (FR-108 / 受け入れ基準 3 — BUG #5)', () => {
  // Regression for the wiring gap: main ticks AutoSaveTick and the preload exposes
  // onAutoSaveTick, but no renderer effect subscribed — so auto-save never saved.
  it('subscribes to onAutoSaveTick on mount and detaches on unmount', () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    const unsubscribe = vi.fn();
    const onAutoSaveTick = vi.fn(() => unsubscribe);
    const api = makeApi({ onAutoSaveTick });
    const view = render(
      <FileOpsController store={store} registry={registry} api={api} calendar={CAL} />,
    );
    // The controller actually subscribes (previously it never did).
    expect(onAutoSaveTick).toHaveBeenCalledTimes(1);
    // Unmount detaches the listener via the returned Unsubscribe (no leak).
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('保存先が未確定なら、ティックはネイティブの保存ダイアログを勝手に開かない (A4-a)', async () => {
    // **以前はここで「名前を付けて保存」が開いていた。** 5 分ごとに作業の手を止めて
    // OS のファイル選択が飛び出す挙動で、しかも利用者が一度も行き先を確かめていない
    // ファイルへ書きに行く。自動保存は「確認済みの保存先へ静かに書く」だけにする。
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

    // Establish a save path (a successful Save As) so later saves use save().
    // 名前を付けて保存はネイティブダイアログで利用者自身が行き先を選ぶので、その先は
    // 「確認済み」になる = 自動保存が動き出せる (A7)。
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    // A4-b: 変更が無ければ書かない。ここで dirty を立てないとティックは空振りする。
    await act(async () => { fireTick!(); });
    expect(api.save).not.toHaveBeenCalled();

    // 何か変えてから、もう一度ティックを起こす。
    await act(async () => {
      store.getState().updateProjectSetting('gridVisible', false);
    });
    await act(async () => { fireTick!(); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.saveAs).toHaveBeenCalledTimes(1);
  });

  it('A4-b: 変更が無いティックはディスクへ書かない（更新時刻とバックアップ世代を無駄に動かさない）', async () => {
    const store = makeStore();
    const registry = new CommandRegistry();
    let fireTick: (() => void) | null = null;
    const api = makeApi({ onAutoSaveTick: vi.fn((l: () => void) => { fireTick = l; return () => {}; }) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    await act(async () => { fireTick!(); });
    await act(async () => { fireTick!(); });
    await act(async () => { fireTick!(); });
    expect(api.save).not.toHaveBeenCalled();
  });
});

describe('変更の無い上書き保存は書かない（バグ狩り 2026-11-08-3 の 1-5）', () => {
  // 何も変えていない Ctrl+S でも毎回ファイルを書き直し、世代の控えを 1 つ増やしていた（既定 10 個なので、
  // 手癖で 10 回押すと前の作業の世代が全部押し出される）。未保存の印が無いときの上書き保存は書かず、
  // 状態行で「変更はありません」と言う。名前を付けて保存は今までどおり書く。
  async function renderLoaded(load: () => Promise<LoadResponse>, path = '/tmp/loaded.gimoza'): Promise<{
    store: StoreApi<SessionStore<DomainProject>>;
    registry: CommandRegistry;
    api: TimeMapApi;
    statusMessages: StatusMessageStore;
  }> {
    const store = makeStore();
    const registry = new CommandRegistry();
    const statusMessages = new StatusMessageStore();
    // 書いた先は開いた先と同じ（上書きの確認は初回だけ）。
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

  /** 保存の列（非同期）が進み切るまで待つ（「書かなかった」を確かめる前に）。 */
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

  it('保存の途中で取り消した: 書き終わったあとの保存は、いまの中身で書き直す（GPT の審査 1）', async () => {
    // 保存済み A → 編集で B → 上書き保存を始める → 書き終わる前に取り消して A へ → 書き終わる。
    // ディスクは B、画面は A。以前は取り消しで印が消え、Ctrl+S が「変更はありません」で書かなかった。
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
    // ディスク（B）と画面（A）が違うので、印が立つ。
    await waitFor(() => expect(store.getState().projectDirty).toBe(true));
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
  });

  it('作業のまとまりを作ってから編集を取り消しても、保存は束を書く（GPT の審査 2）', async () => {
    const { store, registry, api } = await renderLoaded(async () => okLoad());
    await act(async () => { store.getState().updateProjectSetting('gridVisible', false); });
    await dispatchSave(registry);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
    const a = store.getState().domain;
    await act(async () => {
      store.getState().setBundle({
        presetId: 'kana-area',
        label: '仮名',
        kind: BUNDLE_KIND.Expression,
        expression: '付近の領域[0-9]+$',
        members: [{ featureId: asFeatureId('a'), baselineName: 'a', baselineKindLabel: '' }],
        cursor: 0,
        createdAt: '2026-09-05T00:00:00.000Z',
      });
    });
    await act(async () => { store.getState().applyCommandResult({ ...a }, createCommandResult({})); });
    await act(async () => { store.getState().applyUndoRedoResult(a, createCommandResult({})); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
  });

  // B210 (1) の GPT の審査: 中身がファイルと同じでも未保存の印が立っていることがある（作業のまとまりを作って
  // ［キャンセル］で解いた）。書かないだけで印を残すと、未保存の確認の［保存して続行］が同じ確認を出し続けた。
  const bundleOn = (store: StoreApi<SessionStore<DomainProject>>): void => {
    store.getState().setBundle({
      presetId: 'kana-area',
      label: '仮名',
      kind: BUNDLE_KIND.Expression,
      expression: '付近の領域[0-9]+$',
      members: [{ featureId: asFeatureId('a'), baselineName: 'a', baselineKindLabel: '' }],
      cursor: 0,
      createdAt: '2026-09-05T00:00:00.000Z',
    });
  };

  it('まとまりを作って解いたあとの Ctrl+S: 書かずに「変更はありません」と言い、未保存の印を下ろす', async () => {
    const { store, registry, api, statusMessages } = await renderLoaded(async () => okLoad());
    await act(async () => { bundleOn(store); store.getState().setBundle(null); });
    expect(store.getState().projectDirty).toBe(true);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    expect(statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.noChanges);
    expect(api.save).not.toHaveBeenCalled();
    expect(store.getState().projectDirty).toBe(false);
  });

  it('まとまりを作って解いたあとの未保存の確認で［保存して続行］: 書かずに先へ進む（同じ確認を出し続けない）', async () => {
    const { store, registry, api } = await renderLoaded(async () => okLoad());
    await act(async () => { bundleOn(store); store.getState().setBundle(null); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    await act(async () => { fireEvent.click(screen.getByTestId('unsaved-save')); });
    const confirm = screen.queryByTestId('overwrite-confirm');
    if (confirm !== null) await act(async () => { fireEvent.click(confirm); });
    // 新規になった（主プロセスへ「保存先なし」を伝えるのは新規の初期化だけ）。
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
    // 書いたあとは、もう一度押しても書かない。
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await settle();
    expect(api.save).toHaveBeenCalledTimes(1);
  });
});

describe('file-ops エントリは相互排他: ダイアログ表示中の並行コマンドを握り潰さない (5th bughunt #1/#2/#3)', () => {
  it('#1 [HIGH/data-loss]: 修復ダイアログ表示中に発火した2つ目の読み込みはドロップされ、進行中の修復を上書きしない', async () => {
    // First load is inconsistent → opens the repair dialog and suspends there. A
    // concurrent second (clean) load would — without the mutex — reflect a fresh
    // project behind the open dialog, then the delayed repair reflect would clobber it.
    const store = makeStore();
    const registry = new CommandRegistry();
    let n = 0;
    const load = vi.fn(async () => {
      n += 1;
      return n === 1 ? brokenLoad() : okLoad();
    });
    const api = makeApi({ load });
    const reflect = vi.spyOn(store.getState(), 'reflectLoadedProject');
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    expect(load).toHaveBeenCalledTimes(1);

    // Second open WHILE the repair dialog owns the interaction — must be dropped.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    // The concurrent transport was never fetched; no clean project reflected behind it.
    expect(load).toHaveBeenCalledTimes(1);
    expect(reflect).not.toHaveBeenCalled();
    // The original repair interaction is intact.
    expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument();
  });

  it('#2 [data-loss]: 進行中の読み込み(transport await)中の2つ目の読み込みはドロップされる（並行 load の直列化）', async () => {
    // A deferred load suspends the first op at `await ports.load()`. A second open must
    // not fetch a second transport — the orphaned-promptUnsaved-resolver family shares
    // this root: two overlapping load flows are never in flight at once.
    const store = makeStore();
    const registry = new CommandRegistry();
    let resolveLoad!: (r: LoadResponse) => void;
    const load = vi.fn(() => new Promise<LoadResponse>((res) => { resolveLoad = res; }));
    const api = makeApi({ load });
    const reflect = vi.spyOn(store.getState(), 'reflectLoadedProject');
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    // Second open while the first transport is still pending — dropped.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    expect(load).toHaveBeenCalledTimes(1);

    // The first (only) load settles normally and reflects exactly once.
    await act(async () => { resolveLoad(okLoad()); });
    await waitFor(() => expect(reflect).toHaveBeenCalledTimes(1));
  });

  it('#3 [ux]: 未保存警告の表示中に発火した自動保存ティックは Save-As を並行して開かない', async () => {
    // A dirty, never-saved project: FileOpen opens the 未保存警告 and suspends. An
    // auto-save tick landing now would (without the mutex) route 保存 → 名前を付けて保存
    // and open a native Save-As dialog CONCURRENTLY with the in-renderer warning.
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

    act(() => { store.getState().applyCommandResult(buildEmptyProject(), createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('unsaved-modal-root')).toBeInTheDocument());

    // The tick fires during the suspension: it must be dropped, not open Save-As.
    await act(async () => { fireTick!(); });
    expect(api.saveAs).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();

    // Resolve the warning (キャンセル) → the load aborts, state preserved.
    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    await waitFor(() =>
      expect(screen.queryByTestId('unsaved-modal-root')).not.toBeInTheDocument(),
    );
  });
});

describe('baseMapImage を load→save で保持 (BUG #6 — 0バイト書き込み=地図画像消失の回帰)', () => {
  // Regression for the data-loss bug: buildSaveRequest shipped new Uint8Array() for
  // baseMapImage, so the first save overwrote the loaded map image with zero bytes.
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
      // After a load the project has a path, but force Save As-free path by capturing
      // whichever the save routes through; loaded files use save() (path set on reflect
      // only via contextForLoadedFile). Capture both to be robust.
      save: vi.fn(async (req: SaveRequest) => { savedReq = req; return { ok: true as const, path: '/tmp/loaded.gimoza' }; }),
      saveAs: vi.fn(async (req: SaveRequest) => { savedReq = req; return { ok: true as const, path: '/tmp/loaded.gimoza' }; }),
    });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    // Load (captures the asset bytes in the renderer).
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));

    // Now save: the request must carry the LOADED bytes, not zero bytes.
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

    // Load a project carrying map bytes, then start a NEW project (drops the assets).
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });

    // Saving the new project must NOT re-ship the previous project's map bytes.
    await dispatchSave(registry);
    await waitFor(() => expect(savedReq).not.toBeNull());
    expect(savedReq!.baseMapImage.length).toBe(0);
  });
});

describe('UC1: asset は「ドメイン確定後」にだけ昇格する (混在 .gimoza = 旧manifest+新asset の回帰)', () => {
  const BYTES_A = new Uint8Array([0xa1, 0xa2, 0xa3]);
  const BYTES_B = new Uint8Array([0xb1, 0xb2, 0xb3]);

  /** A clean project A carrying its own asset bytes (the ESTABLISHED project). */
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
    // brokenLoad is an ok transport by construction; the guard keeps the narrowing total.
    if (!base.ok) throw new Error('brokenLoad must be a successful transport');
    return {
      ok: true,
      path: base.path,
      manifest: base.manifest,
      baseMapImage: BYTES_B,
    };
  }

  /**
   * Mount the controller with a queued `load` (A then B), capturing every save
   * request and every DISPLAY push so both halves of the leak are observable.
   */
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

  /** Pick the first repair option in every row, then click 修復して読み込む. */
  async function chooseAllAndApply(): Promise<void> {
    // 増分 8D: 直し方が 1 つしか無い行にはラジオが無い（最初から選ばれている）。
    for (const radio of screen.queryAllByRole('radio')) fireEvent.click(radio);
    await act(async () => {
      fireEvent.click(screen.getByTestId('repair-apply'));
    });
  }

  it('修復ダイアログを中止した読み込みは、保存 asset も表示も直前プロジェクトのまま (混在 .gimoza を作らない)', async () => {
    const { store, registry, api, savedReqs, pushes } = mountWithQueue([cleanLoadA(), brokenLoadB()]);

    // 1) Load A (clean) — reflected, so its assets are the established ones.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    expect(pushes).toEqual([BYTES_A]);

    // 2) Load B (inconsistent) → the repair dialog opens, then the user 中止s it.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId('repair-abort')); });
    await waitFor(() =>
      expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument(),
    );

    // 3) The next save must write A's manifest AND A's assets — never a mix.
    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.manifest.histories).toHaveLength(0); // still project A (domain never swapped)
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);

    // 4) …and the DISPLAY never flipped to B's base map (視覚バグの半面).
    expect(pushes).toEqual([BYTES_A]);
  });

  it('修復ダイアログ表示中の保存も、まだ確定していない新 asset を混ぜない', async () => {
    const { store, registry, api, savedReqs } = mountWithQueue([cleanLoadA(), brokenLoadB()]);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    // A1: 上書き確認は **確認を出している間だけ** 排他ラッチを取るので、修復ダイアログ
    // が開いているところへ確認を重ねて出すことはできない（出すと 2 枚のダイアログが
    // 同時に立ち、1 個目の約束が孤児になる）。ここでは A への上書きを先に確認だけ
    // 済ませておき、修復ダイアログ中の Ctrl+S が **確認を挟まずに** 走る形にする。
    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    savedReqs.length = 0;

    // 変更の無い上書き保存は書かない（1-5）うえ、読み込みの途中は編集を受け付けないので、A を変えてから
    // B を開き、未保存の確認に「保存せずに続行」で答えて修復ダイアログまで進める（A は未保存のまま）。
    await touch(store);
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await act(async () => { fireEvent.click(screen.getByTestId('unsaved-discard')); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());

    // 保存 is NOT gated by the file-ops mutex (確認が要らない保存はラッチを取らない),
    // so a Ctrl+S while the repair dialog is open assembles a request RIGHT NOW — it
    // must still describe project A entirely.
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

    // Establish project A through the menu load, then DROP the inconsistent file B.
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
    // The queue is empty now, so the 2nd Open resolves `cancelled`.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(2));

    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);
    expect(pushes).toEqual([BYTES_A]);
  });

  // --- LOW#3: three previously-unpinned interactions ------------------------

  it('LOW#3(a): loadDropped の成功経路は新 asset を保存に載せ、宛先トークンをコミットする', async () => {
    // The D&D success path is the mirror of the menu load: a dropped file that reflects
    // must (1) retain its bytes for the save round-trip AND (2) commit its save-destination
    // token (UC1 round-2) so a following Ctrl+S targets THIS file.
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
    // Reflected ⇒ the dropped bytes are the DISPLAY + the destination token committed.
    await waitFor(() => expect(pushes).toEqual([BYTES_B]));
    expect(api.commitLoadedPath).toHaveBeenCalledWith('tok-drop');

    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_B);
  });

  it('LOW#3(b): 修復ダイアログ表示中に発火した2度目の開くは B の staged capture を破棄しない (runExclusive 早期 return)', async () => {
    // A dropped/menu 2nd open while the repair dialog owns the mutex early-returns from
    // runExclusive BEFORE its finally — so it must NOT run discardPendingAssets and wipe
    // the suspended load's staged capture. If it did, applying B's repair would find a
    // null stage and promote NOTHING (B's assets lost, display not updated).
    applyOutcomeQueue.push({ outcome: REPAIR_OUTCOME.Applied, project: buildEmptyProject() });
    const { registry, api, savedReqs, pushes } = mountWithQueue([cleanLoadA(), brokenLoadB()]);

    // 1) A established.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    // 2) B inconsistent → repair dialog opens, B staged, mutex held.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());
    expect(api.load).toHaveBeenCalledTimes(2);
    // 3) A 2nd open WHILE the dialog is up → dropped by the mutex (no transport fetched,
    //    and crucially no discard of B's stage — the early return skips the finally).
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    expect(api.load).toHaveBeenCalledTimes(2);
    // 4) Apply B's repair → B's stage SURVIVED the dropped op, so B's assets promote.
    await chooseAllAndApply();
    await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).not.toBeInTheDocument());
    expect(pushes).toEqual([BYTES_A, BYTES_B]);
    await dispatchSave(registry);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_B);
  });

  it('LOW#3(c): reflect が例外を投げた読み込みは stage を破棄し、次の保存へ持ち越さない (runExclusive finally)', async () => {
    // If the store transition throws (bughunt2: an inverted timeline rolls back and the
    // store stays on the previous project), promotePendingAssets is never reached, so the
    // runExclusive finally must discard the staged capture — otherwise the failed load's
    // bytes would leak into the NEXT save (混在 .gimoza) and its token could later commit.
    const store = makeStore();
    const registry = new CommandRegistry();
    const savedReqs: SaveRequest[] = [];
    const pushes: Uint8Array[] = [];
    const record = (req: SaveRequest): SaveResponse => { savedReqs.push(req); return { ok: true as const, path: '/tmp/a.gimoza' }; };
    // Queue: A clean (establishes assets), then B whose reflect throws.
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

    // 1) A established.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    expect(pushes).toEqual([BYTES_A]);

    // 2) B: make the store transition throw. A `void runExclusive(...)` command swallows
    //    the rejection in production (a global error handler nets it); here we swallow the
    //    one expected unhandled rejection so it does not fail the run, then assert the
    //    OBSERVABLE guarantee (stage discarded).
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

    // The reflect threw ⇒ B never promoted: display stayed on A, and a save carries A's
    // assets, NOT B's (the failed load left no residue).
    expect(pushes).toEqual([BYTES_A]);
    await dispatchSave(registry, store);
    await waitFor(() => expect(savedReqs).toHaveLength(1));
    expect(savedReqs[0]!.baseMapImage).toEqual(BYTES_A);
  });
});

describe('HIGH-2 fail-safe: commitLoadedPath の失敗を握り潰さず、宛先を安全側へ倒す', () => {
  /** A clean load that reflects directly, carrying a commit token to be echoed back. */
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
    // The SPECULATIVE data-loss path: reflectProject has ALREADY adopted B's path in the
    // renderer, but the commit that moves main's currentPath onto B FAILS. main still points
    // at the previous file A, so a following plain 保存 would write B's content onto A. The
    // fail-safe retracts the renderer's save target on the commit failure so the next 保存
    // routes to 名前を付けて保存 instead — main asks for a fresh destination, never A.
    const store = makeStore();
    const registry = new CommandRegistry();
    let rejectCommit!: (e: unknown) => void;
    const commitLoadedPath = vi.fn(
      () => new Promise<boolean>((_resolve, reject) => { rejectCommit = reject; }),
    );
    const api = makeApi({ load: vi.fn(async () => okLoadWithToken('tok-b')), commitLoadedPath });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    // Load B (clean → reflects). The commit token is echoed back at the reflect commit point.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(commitLoadedPath).toHaveBeenCalledWith('tok-b'));

    // The commit REJECTS at main — currentPath never moved onto B. The catch retracts the
    // renderer's save target (synchronously applies the new context).
    await act(async () => { rejectCommit(new Error('commit failed')); await Promise.resolve(); });

    // A following 保存 must route to 名前を付けて保存 (needsSaveAs=true), NOT a plain save to a
    // stale target — so B's content can never be silently written to A.
    await dispatchSave(registry);
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));
    expect(api.save).not.toHaveBeenCalled();
  });

  // B206: 主プロセスが照合に合わずに保存先を動かさなかった（false を返した）ときも、失敗と同じに取り下げる。
  // 以前は例外のときしか取り下げなかったので、描画側だけが B を保存先と思い込み、次の上書き保存は
  // 主プロセスが指したままの前のファイルへ B の中身を書いた。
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
    // Default commitLoadedPath mock resolves — the happy path.
    const api = makeApi({ load: vi.fn(async () => okLoadWithToken('tok-ok')) });
    render(<FileOpsController store={store} registry={registry} api={api} calendar={CAL} />);

    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.commitLoadedPath).toHaveBeenCalledWith('tok-ok'));
    // Let the (resolving) commit settle — no retraction must happen on success.
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    // The loaded file's path is retained, so 保存 stays a plain save to that path.
    await dispatchSave(registry, store);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.saveAs).not.toHaveBeenCalled();
  });

  it('reject が後続の load による context 差し替え後に届いても、新しい宛先を巻き戻さない（identity ガード）', async () => {
    // If a SECOND load establishes a new (correct) destination before the first load's commit
    // rejects, the stale rejection must NOT retract that newer context's save target. The
    // context-identity guard makes the retraction a no-op once the context has moved on.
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

    // First load reflects; its commit is left pending.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(firstCommitSeen).toBe(true));
    // Second load reflects and establishes the NEW correct destination (/tmp/second.gimoza),
    // swapping the context reference. Its commit resolves.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(commitLoadedPath).toHaveBeenCalledWith('tok-second'));

    // Now the FIRST load's commit rejects late — the context has already moved on, so the
    // guard makes the retraction a no-op: the second file's destination is preserved.
    await act(async () => { rejectFirst(new Error('late failure')); await Promise.resolve(); });

    // 保存 still targets the second (correct) file as a plain save — not saveAs.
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

    // 選んだだけ: 店の背景地図も未保存の印もバイトも動かない。置いてある（地図には置き場から出す＝B180）。
    expect(store.getState().domain.baseMap.source).toBe(PRESET_BASEMAP_ID);
    expect(store.getState().projectDirty).toBe(false);
    expect(onBaseMapImageChange).not.toHaveBeenCalled();
    expect(staging.has()).toBe(true);

    // 設定の確定（App の commitProjectSettingsChange）と同じ手順: 置いたものを取り出し、
    // 差し替え前の参照にも「いまのバイト」を結び、新しい参照へ画像を結んでから根を入れ替える。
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

    // 取り消し（根が元の参照へ戻る）: 表示・保存のバイトも元へ戻る。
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
    // 地図に出るのは置いたもの（表示の読み口が置き場を読む）。店・保存用・表示用のバイトは元のまま。
    expect(staging.peek()?.bytes).toBe(png);
    expect(staging.readCurrentBytes()).toBe(original);
    expect(store.getState().domain).toBe(domainBefore);
    expect(store.getState().projectDirty).toBe(false);

    // 置いているあいだの上書き保存: 書くのは元の背景地図（選んだ画像は混ざらない）。
    await dispatchSave(registry);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.baseMapImage).toBe(original);
    expect(saved[0]!.baseMapImage).not.toBe(png);
    expect(staging.peek()?.bytes).toBe(png);

    // 捨てる（［キャンセル］・Esc・×）: 何も残らない。
    act(() => { staging.discard(); });
    expect(staging.peek()).toBeNull();
    expect(staging.readCurrentBytes()).toBe(original);
    expect(store.getState().domain).toBe(domainBefore);
    expect(store.getState().projectDirty).toBe(false);
    expect(onBaseMapImageChange).not.toHaveBeenCalled();
  });

  // B180: 置いた画像は設定を開いているあいだ地図に出る。設定を開いたまま別のプロジェクトへ替わったら
  // （ファイルを落として読み込む・新規）、置いたものを捨てる。残ると、前に選んだ画像が別のプロジェクトの
  // 上に出たままになり、設定の［保存］でそのプロジェクトへ入ってしまう。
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
    // The repro: an inconsistent Open suspends at the repair dialog, HOLDING the mutex.
    // A registered replace runner firing now must be serialized behind it (dropped),
    // never interleave — otherwise it overwrites the load's captured asset bytes and the
    // final reflect leaves domain(B) but display/save bytes(R) (資産とドメインの取り違え).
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

    // Open an inconsistent project → repair dialog opens and the load flow suspends here.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument());

    // Replace fires while the mutex is held → dropped: the picker never opens and the
    // store base map is untouched (no asset/domain take behind the open dialog).
    await act(async () => { await run!(); });
    expect(openImage).not.toHaveBeenCalled();
    expect(store.getState().domain.baseMap.source).not.toBe(REPLACED_BASEMAP_SOURCE);
    // The repair interaction is intact.
    expect(screen.getByTestId('repair-modal-root')).toBeInTheDocument();
  });

  it('F1: a load is DROPPED while a basemap replace holds the mutex (never interleave)', async () => {
    // The other direction: a replace suspended at its image picker HOLDS the mutex, so a
    // concurrent Open is serialized behind it (no transport fetched) rather than running
    // a load flow that races the in-flight replace.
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

    // Start the replace; it suspends at the image picker, holding the mutex.
    let runPromise!: Promise<void>;
    await act(async () => { runPromise = run!(); await Promise.resolve(); });
    await waitFor(() => expect(openImage).toHaveBeenCalledTimes(1));

    // A load dispatched now must be dropped (mutex held) — no transport fetched.
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    expect(load).not.toHaveBeenCalled();

    // Finish the replace so the mutex releases (clean teardown).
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

// --- helpers ----------------------------------------------------------------

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createPointFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asVertexId } from '../../domain/ids';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import type { FeatureHistory } from '../../domain/persistence/index';

/** A LoadResponse whose manifest deserializes to a missing-vertex inconsistency. */
function brokenLoad(): LoadResponse {
  const color = createColorInfo(true, '#102030', '#405060', '#708090');
  const point = createPointFeature(
    asFeatureId('pt-1'),
    createBasicAttributes('首都', 0, 50),
    color,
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

// --- 増分 8D: バックアップから開く（設計書 §E.1 の V14・§J.4 の #9）-------------------

describe('増分 8D: バックアップから開く — 世代は保存先にならない', () => {
  const ENTRY: BackupEntry = {
    id: 'b-1',
    savedAtMs: Date.UTC(2026, 9, 3, 5, 3, 0),
    byteSize: 2048,
    featureCount: 3,
    sourceName: 'w.gimoza',
  };
  const LISTING: BackupListing = { basis: 'file', sourceName: 'w.gimoza', entries: [ENTRY] };

  /** 世代から開いた読み込みの応答（path は世代そのもの）。 */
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
    expect(registry.isRegistered(COMMAND_ID.FileOpenBackup)).toBe(true);

    await openFirstBackup(registry);
    await waitFor(() => expect(api.openBackup).toHaveBeenCalledWith('b-1'));
    await waitFor(() => expect(store.getState().domain).not.toBe(before));
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull();
    expect(screen.queryByTestId('backup-dialog')).toBeNull();
    // 確定の印は主プロセスへ返す（主プロセスの側が保存先を未確定へ戻す）。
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
    // 上書き確認は出ない（行き先を決めるのはネイティブの保存ダイアログ）。
    expect(screen.queryByTestId('overwrite-dialog')).toBeNull();
    // 書けたら「世代から復旧」の印は消え、書いた先が保存先になる。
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
    // 一覧は閉じ、未保存の確認（「開く」と同じ器）が出る。
    expect(await screen.findByTestId('unsaved-dialog')).toBeTruthy();
    expect(screen.queryByTestId('backup-dialog')).toBeNull();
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

  // --- 増分 8D の手直し ---------------------------------------------------------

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
    // 一覧は数え終わるのを待たずに出る。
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
    // 対象の地物は名前で呼ばれる（「名前のない地物」と言わない）。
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

/** 集約地物 agg が、どの年にも下位領域を持たない（止めずに聞く形）。 */
function askingDomain(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      {
        featureId: fid('agg'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-agg-1000', [aggregate('agg')], []), start: timePointYear(1000), end: null },
          ],
        },
      },
      {
        featureId: fid('a'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: timePointYear(1000), end: null },
          ],
        },
      },
    ],
  };
}

// 統合ブランチの継ぎ目の検証 1-1: 保存の前の確認の板（台帳 #27）が答えを待っている間に来た自動保存の
// ティックは落とす。板を待つ手動の保存は排他の鍵を取らないので、以前はティックが保存の列の後ろへ並び、
// 利用者が［キャンセル］を選んだ直後に聞かずに書いていた（状態行は「やめました」のまま）。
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
    // 行き先を確かめる（名前を付けて保存）→ 自動保存が動き出せる状態にする。
    await act(async () => { registry.dispatch(COMMAND_ID.FileSaveAs); });
    await waitFor(() => expect(api.saveAs).toHaveBeenCalledTimes(1));

    // 保存の前に聞く食い違いのある企画にして（未保存になる）、手動で保存 → 板が出て待つ。
    await act(async () => { store.getState().applyCommandResult(askingDomain(), createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());

    // 板が出ている間にティックが来る。
    await act(async () => { fireTick!(); });
    // ［キャンセル］→ 手動の保存はやめる。並んだ自動保存が後から書いてはいけない。
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-cancel')); });
    await waitFor(() => expect(screen.queryByTestId('pre-save-dialog')).not.toBeInTheDocument());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(api.save).not.toHaveBeenCalled();

    // 板が閉じたあとのティックは、いつもどおり書く（自動保存は年をまたぐ食い違いを聞かない）。
    await act(async () => { fireTick!(); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
  });
});

// B608: 上書きの確認で［上書き保存する］を選んだ後、続けて出た保存の前の確認でキャンセルしたら、上書きの確認も
// 済んでいない扱いに戻す。戻さないと、何も書いていないのに自動保存が動き出し、次のティックで聞かずに上書きする。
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

// B609: 保存の前の確認を待つ保存は排他の鍵を取らないので、窓を閉じる要求が断られずに保存の終わりを待ち、
// ［このまま保存する］で書けた直後にアプリが終了していた。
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
    // 行き先を決めておく（以後の上書き保存は上書きの確認を出さない）。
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

    // 確認を閉じた後の要求は、いつもどおり通る。
    await act(async () => { void requestClose().then((v) => verdicts.push(v)); });
    expect(verdicts).toEqual([false, true]);
  });
});

describe('1-4 の GPT の審査: 保存済みの背景地図へ取り消すと未保存の印が消える', () => {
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

    // 設定の確定（App の commitProjectSettingsChange）と同じ手順で差し替える。
    const before = store.getState().domain;
    staging.remember(before.baseMap, staging.readCurrentBytes()!);
    const nextRef = { source: REPLACED_BASEMAP_SOURCE, meta: before.baseMap.meta };
    staging.remember(nextRef, validPng());
    act(() => { store.getState().applyCommandResult({ ...before, baseMap: nextRef }, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(true);

    // 取り消し: 新規のときの参照・バイトへ戻ったので、保存していなくても未保存ではない。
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

describe('B180 ① の GPT の審査: 書いている間の取り消しと、世代から開いた中身', () => {
  /** 設定の確定と同じ手順で、背景地図の参照とバイトを入れ替える（取り消しの戻り先は呼び手が持つ）。 */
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

    // A を差し替えて保存（名前を付けて保存。保存先が決まる）。
    const refA = { source: REPLACED_BASEMAP_SOURCE, meta: store.getState().domain.baseMap.meta };
    const bytesA = validPng();
    replaceTo(store, staging, refA, bytesA);
    await dispatchSave(registry);
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
    const domainA = store.getState().domain;

    // B（同じ source・meta、別のバイト）へ差し替えて保存を始める（書き込みは止めておく）。
    const refB = { source: refA.source, meta: refA.meta };
    const bytesB = validPng();
    replaceTo(store, staging, refB, bytesB);
    await dispatchSave(registry);
    await waitFor(() => expect(saveResolvers).toHaveLength(1));

    // 書いている間に A へ取り消す。
    act(() => { store.getState().applyUndoRedoResult(domainA, createCommandResult({})); });

    // B の書き込みが終わる: ディスクは B、表示と保持は A なので、未保存のまま。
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

// B197（横断レビュー 2026-11-21 の指摘 2）: 保存の前の確認の板を出したまま別のファイルを地図へ落として
// 開き、残った板で［このまま保存する］を押すと、新しく開いたファイルの中身が、確認していない
// そのファイルへ書かれていた。板の覆いは地図の上に敷かれているが、落とした操作は覆いから
// `#app-shell` の受け口まで上ってくる（ここではコントローラ自身の受け口が同じ役をする）。
// B210（2026-11-22 の所有者の答え）: 板を出している間に落としたファイルは開かない。答えたあとも開かない。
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

  /** A を開いて一度保存し、年をまたぐ食い違いを作って Ctrl+S → 保存の前の確認の板を出したまま B を落とす。 */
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
    // 1) A を開き、一度上書きを確かめて保存する（以後 A への保存は確認を出さない）。
    await act(async () => { registry.dispatch(COMMAND_ID.FileOpen); });
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    await dispatchSave(registry, store);
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));

    // 2) 年をまたぐ食い違いを作って Ctrl+S → 上書きの確認は出ず、保存の前の確認の板が出る。
    await act(async () => { store.getState().applyCommandResult(askingDomain(), createCommandResult({})); });
    await act(async () => { registry.dispatch(COMMAND_ID.FileSave); });
    await waitFor(() => expect(screen.getByTestId('pre-save-dialog')).toBeInTheDocument());
    expect(screen.queryByTestId('overwrite-confirm')).toBeNull();

    // 3) 板を出したまま、覆いの上へ B を落とす。開かず、未保存の確認も出さず、状態行には開かなかったことを知らせる。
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

    // 4) 板で［このまま保存する］: 頼んだとおり A の中身（履歴 2 本）を A へ書く。
    await act(async () => { fireEvent.click(screen.getByTestId('pre-save-confirm')); });
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
    expect(saveReqs[1]!.manifest.histories).toHaveLength(2);

    // 5) 書けたので未保存ではない。落とした B は答えたあとも開かず、どこへも書かない。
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
    // 未保存の確認も出さない（落とした B を開く流れそのものが無い）。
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

// B202（横断レビュー 2026-11-21 の指摘 7）: 書いている間（0.4〜1 秒。B24 の実測）の編集の扱い。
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
      // 書き込みは止めておき、検査が終わらせる。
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
    // 書いている間に編集する（ディスクに入らない）。
    await touch(store);
    const edited = store.getState().projectSettings;
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await settle();
    // 新規にはならず（編集が残っている）、未保存の確認がもう一度出る。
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
    // 書いている間に、保存前の中身（開いたときの中身）へ取り消す。印は下りる。
    await act(async () => { store.getState().applyUndoRedoResult(a, createCommandResult({})); });
    expect(store.getState().projectDirty).toBe(false);
    await act(async () => { registry.dispatch(COMMAND_ID.FileNew); });
    await settle();
    // 書き終わるまでは新規にしない。
    expect(store.getState().domain).toBe(a);
    await act(async () => { releases[0]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await settle();
    // ディスクは取り消した編集入り、画面は取り消したあと。未保存として聞く。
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
    // 並んだ 2 本目が、いまの中身（取り消したあと）を書く。
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(2));
    await act(async () => { releases[1]!({ ok: true, path: '/tmp/loaded.gimoza' }); });
    await waitFor(() => expect(store.getState().projectDirty).toBe(false));
  });

  // B210 (1): 並んだ保存は、自分の番が来たときに比べる。書いている中身と同じなら、もう 1 回は書かない
  // （バックアップの世代を 1 つ無駄に使っていた）。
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

// B201（横断レビュー 2026-11-21 の指摘 6）: 自動保存の失敗と断りが、どこにも出なかった（ティックが
// 結果を捨てていた）。ディスクがいっぱい・他のアプリが握っている・保存を止める種類の食い違いがある、
// といった場合でも「最終保存」の時刻が古いまま残り、手で保存するまで気づけない。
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
    // 名前を付けて保存で行き先を確かめる（自動保存が動き出せる）。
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
    // どの年にも居ない親を指す地物（開き直すと失われる形）。保存の前の検査が止める。
    const orphan = leafTile('o', 0, 0, 10, 10, 'nobody');
    await act(async () => {
      store.getState().applyCommandResult({
        ...buildEmptyProject(),
        histories: [
          {
            featureId: fid('o'),
            series: { entries: [{ anchor: anchorOf('anchor-o', [orphan.feature], orphan.vertices), start: timePointYear(1000), end: null }] },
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

    // 次の上書き保存: 「変更はありません」で省かずに書く（揃えた中身はファイルと違う）。初回の上書きなので、
    // 上書きの確認が出る（このセッションで初めて、開いたファイルへ書くため）。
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
    // 揃える必要の無いファイルは、開いたままの Ctrl+S で書かない（今までどおり）。
    await act(async () => { again.registry.dispatch(COMMAND_ID.FileSave); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(again.api.save).not.toHaveBeenCalled();
    expect(again.statusMessages.get()?.text).toBe(OVERWRITE_STRINGS.noChanges);
  });

  // --- 開くときに揃えない 2 つの形（B58 の段階 2 の後半）: 置き場の検出が読み込みの検査に入ったので、
  // 修復のダイアログに行として出て、直し方を選べる。
  /** (a) c が自分の歴史の錨（100 年から）を持ち、P の 150 年の歴史の錨にも中身の違う c が書かれている。 */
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
              { anchor: anchorOf('P-100', [p.feature], p.vertices), start: timePointYear(100), end: null },
              { anchor: anchorOf('P-150', [p.feature, other], [...p.vertices, ...c.vertices]), start: timePointYear(150), end: null },
            ],
          },
        },
        { featureId: fid('c'), series: { entries: [{ anchor: anchorOf('c-100', [c.feature], c.vertices), start: timePointYear(100), end: null }] } },
      ],
    };
  }

  /** (b) 自分の歴史の錨を持たない a が、P の歴史の錨と、持ち主 O の居ない歴史の錨の両方に書かれている。 */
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
              },
            ],
          },
        },
        { featureId: fid('O'), series: { entries: [{ anchor: anchorOf('O-200', [a.feature], a.vertices), start: timePointYear(200), end: null }] } },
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
    // 直し方は 1 つなので、選ぶ欄ではなく「こう直します」の 1 行で出る。
    // 開く前は何も反映していない。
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
    // a は 100 年（P の歴史の錨から）と 200 年（持ち主の居ない歴史から）の 2 本を自分の歴史の錨に持つ。
    const a = domain.histories.find((h) => h.featureId === fid('a'))!;
    expect(a.series.entries.map((e) => e.start.year)).toEqual([100, 200]);
    // 3 行目（「同じ地物が複数あります。」）は置き場の行で揃えると解けるので、その既定（親参照を外して最上位に。
    // 全部の年で）は当てない。a は P の下位領域のまま（進め役の仮決定 21）。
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

  it('中止すると、どちらの形でも何も反映しない', async () => {
    const { store } = await openToDialog(conflictingRecordDomain());
    await act(async () => { fireEvent.click(screen.getByTestId('repair-abort')); });
    await waitFor(() => expect(screen.queryByTestId('repair-modal-root')).toBeNull());
    expect(store.getState().domain.histories).toEqual([]);
  });
});
