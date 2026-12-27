import { afterEach, describe, expect, it, vi } from 'vitest';

import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createBasicAttributes } from '../../domain/attributes';
import { withAttributes } from '../../domain/feature';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import {
  checkConsistency as realCheckConsistency,
  detectRecordsOutsideOwnSeries,
  INCONSISTENCY,
} from '../../domain/persistence/index';
import {
  PARSE_OUTCOME,
  type ConsistencyReport,
  type DomainProject,
  type Manifest,
} from '../../domain/persistence/index';

// The repair-retry flow tests (BUG #2 / BUG #5) need to drive completeLoad through
// deterministic REPAIR_OUTCOME sequences without crafting a real domain project that
// provably fails to repair. applyChosenRepairs / buildRepairRows are module imports
// (not ports), so we mock the repair-flow module's APPLY step while keeping the real
// REPAIR_OUTCOME enum; the per-test `applyResults` queue feeds the outcome per call.
const applyResults: unknown[] = [];
vi.mock('./repair-flow', async (importActual) => {
  const actual = await importActual<typeof import('./repair-flow')>();
  return {
    ...actual,
    buildRepairRows: vi.fn(() => []),
    applyChosenRepairs: vi.fn(() => applyResults.shift()),
  };
});

import { hist, leafOf, project, verts } from '../fixtures-vanish-shape';
import { box, circle, face, landAt, oneYear } from '../fixtures-world-circling';
import { REPAIR_OUTCOME, type RepairChoices } from './repair-flow';
import {
  dropLoadCommand,
  keptFeatureCount,
  newProjectCommand,
  openBackupCommand,
  openCommand,
  quitGuard,
  saveCommand,
  saveSucceeded,
  SAVE_OUTCOME,
  type FileCommandPorts,
  type SaveOutcome,
} from './file-commands';
import { REPAIR_STRINGS, UNSAVED_STRINGS } from './strings';
import { UNSAVED_CHOICE } from './unsaved-guard';
import type { LoadTransport } from './load-flow';

afterEach(() => {
  applyResults.length = 0;
  vi.clearAllMocks();
});

const CAL = getCalendar('gregorian');
/** 成功の結末（保存できた先つき）。ほとんどのテストはここを既定にする。 */
const SAVED: SaveOutcome = { kind: SAVE_OUTCOME.Saved, path: '/tmp/x.gimoza' };
const FAKE_PROJECT = { histories: [], settings: {}, baseMap: {} } as unknown as DomainProject;
const CLEAN_REPORT: ConsistencyReport = { ok: true, inconsistencies: [] };
const okTransport = (): LoadTransport => ({
  ok: true,
  path: '/tmp/x.gimoza',
  parse: { outcome: PARSE_OUTCOME.Ok, manifest: {} as Manifest },
});

function makePorts(over: Partial<FileCommandPorts> = {}): FileCommandPorts {
  return {
    guard: {
      isDirty: () => false,
      promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Cancel),
      save: () => Promise.resolve(true),
      settleSaves: () => Promise.resolve(),
    },
    save: () => Promise.resolve(SAVED),
    saveAs: () => Promise.resolve(SAVED),
    autoSave: () => Promise.resolve(SAVED),
    savePending: () => false,
    load: () => Promise.resolve(okTransport()),
    loadDropped: () => Promise.resolve(okTransport()),
    listBackups: () => Promise.resolve({ basis: 'none' } as const),
    openBackup: () => Promise.resolve(okTransport()),
    endBackupChoice: () => {},
    toProject: () => FAKE_PROJECT,
    checkConsistency: () => CLEAN_REPORT,
    calendar: CAL,
    promptRepair: () => Promise.resolve(null),
    reflectProject: () => {},
    notify: () => {},
    ...over,
  };
}

describe('saveCommand (FR-105 保存 / 名前を付けて保存 委譲)', () => {
  it('saves to the current path when one exists', async () => {
    const save = vi.fn(() => Promise.resolve(SAVED));
    const saveAs = vi.fn(() => Promise.resolve(SAVED));
    const outcome = await saveCommand(makePorts({ save, saveAs }), false);
    expect(outcome).toEqual(SAVED);
    expect(save).toHaveBeenCalledOnce();
    expect(saveAs).not.toHaveBeenCalled();
  });

  it('delegates to 名前を付けて保存 when the path is undetermined', async () => {
    const save = vi.fn(() => Promise.resolve(SAVED));
    const saveAs = vi.fn(() => Promise.resolve(SAVED));
    await saveCommand(makePorts({ save, saveAs }), true);
    expect(saveAs).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });

  // A5: 真偽値だけでは「利用者がやめた」と「書けなかった」が区別できず、前者でも状態行に赤い
  // 「保存できませんでした」が表示されていた。結果は種別で返す。
  it('結末は種別で返る（やめた / 書けなかった を取り違えない）', async () => {
    const cancelled = await saveCommand(
      makePorts({ save: () => Promise.resolve({ kind: SAVE_OUTCOME.Cancelled } as const) }),
      false,
    );
    expect(cancelled.kind).toBe(SAVE_OUTCOME.Cancelled);
    expect(saveSucceeded(cancelled)).toBe(false);

    const failed = await saveCommand(
      makePorts({
        save: () =>
          Promise.resolve({ kind: SAVE_OUTCOME.WriteFailed, message: '書けません' } as const),
      }),
      false,
    );
    expect(failed).toEqual({ kind: SAVE_OUTCOME.WriteFailed, message: '書けません' });
    expect(saveSucceeded(failed)).toBe(false);
    expect(saveSucceeded(SAVED)).toBe(true);
  });
});

describe('openCommand / dropLoadCommand (教訓 5.6 同一ガード・同一フロー)', () => {
  it('open: clean → loads and reflects directly on empty report', async () => {
    const reflectProject = vi.fn();
    await openCommand(makePorts({ reflectProject }));
    expect(reflectProject).toHaveBeenCalledOnce();
  });

  it('D&D: SAME guard + SAME completion as menu load (reflects on empty report)', async () => {
    const reflectProject = vi.fn();
    const loadDropped = vi.fn(() => Promise.resolve(okTransport()));
    await dropLoadCommand(makePorts({ reflectProject, loadDropped }), '/dropped/a.gimoza');
    expect(loadDropped).toHaveBeenCalledWith('/dropped/a.gimoza');
    expect(reflectProject).toHaveBeenCalledOnce();
  });

  it('dirty + キャンセル → load never runs (guard blocks the destructive replace)', async () => {
    const load = vi.fn(() => Promise.resolve(okTransport()));
    await openCommand(
      makePorts({
        guard: {
          isDirty: () => true,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Cancel),
          save: () => Promise.resolve(true),
          settleSaves: () => Promise.resolve(),
        },
        load,
      }),
    );
    expect(load).not.toHaveBeenCalled();
  });

  it('version-incompatible → notify, no reflect (no migration)', async () => {
    const notify = vi.fn();
    const reflectProject = vi.fn();
    const transport: LoadTransport = {
      ok: true,
      path: '/tmp/x.gimoza',
      parse: {
        outcome: PARSE_OUTCOME.VersionIncompatible,
        foundVersion: '0',
        supportedVersion: '1',
        message: '非対応バージョンです。',
      },
    };
    await openCommand(makePorts({ load: () => Promise.resolve(transport), notify, reflectProject }));
    expect(notify).toHaveBeenCalledWith('非対応バージョンです。');
    expect(reflectProject).not.toHaveBeenCalled();
  });

  it('non-empty report → repair UI; null choice (中止) → no reflect', async () => {
    const report: ConsistencyReport = {
      ok: false,
      inconsistencies: [
        { kind: 'shape-preservation', featureIds: [], featureNames: ['A'], detail: 'leaf-empty-shape' },
      ],
    };
    const reflectProject = vi.fn();
    const promptRepair = vi.fn(() => Promise.resolve(null));
    await openCommand(
      makePorts({ checkConsistency: () => report, promptRepair, reflectProject }),
    );
    expect(promptRepair).toHaveBeenCalledOnce();
    expect(reflectProject).not.toHaveBeenCalled();
  });
});

// --- repair RETRY flow (BUG #2 unresolved banner seam + BUG #5 terminal abort) ---
//
// These drive completeLoad through the repair-flow APPLY step (mocked above) so the
// outcome sequence is deterministic. A non-empty report routes to the repair UI; a
// non-null choice reaches applyChosenRepairs, whose mocked outcome decides the next
// branch. The chosen-repair value never matters (the apply mock ignores it).
describe('repair retry flow (BUG #2 / BUG #5)', () => {
  const BROKEN_REPORT: ConsistencyReport = {
    ok: false,
    inconsistencies: [
      { kind: 'shape-preservation', featureIds: [], featureNames: ['A'], detail: 'leaf-empty-shape' },
    ],
  };
  const REMAINING_REPORT: ConsistencyReport = {
    ok: false,
    inconsistencies: [
      { kind: 'shape-preservation', featureIds: [], featureNames: ['B'], detail: 'still-broken' },
    ],
  };
  const someChoices = (): RepairChoices => new Map([[0, 'x' as never]]);

  it('BUG #2: a first Unresolved re-prompts with isRetry=true (the banner seam)', async () => {
    // First apply leaves the project Unresolved; the retry repair then succeeds.
    applyResults.push(
      { outcome: REPAIR_OUTCOME.Unresolved, project: FAKE_PROJECT, remaining: REMAINING_REPORT },
      { outcome: REPAIR_OUTCOME.Applied, project: FAKE_PROJECT },
    );
    const promptRepair = vi.fn(() => Promise.resolve(someChoices()));
    const reflectProject = vi.fn();
    await openCommand(
      makePorts({ checkConsistency: () => BROKEN_REPORT, promptRepair, reflectProject }),
    );
    // The dialog opens TWICE: first-open isRetry=false, retry-open isRetry=true.
    expect(promptRepair).toHaveBeenCalledTimes(2);
    // 増分 8D の手直し: 修復ダイアログが名前を引けるよう、修復前のプロジェクトも渡す。
    expect(promptRepair).toHaveBeenNthCalledWith(1, BROKEN_REPORT, false, FAKE_PROJECT);
    // 出直しの板には、1 回目に選んだ方法も渡す（B79）。
    expect(promptRepair).toHaveBeenNthCalledWith(2, REMAINING_REPORT, true, FAKE_PROJECT, expect.any(Array));
    // The second repair resolved everything ⇒ the project reflects (success path).
    expect(reflectProject).toHaveBeenCalledOnce();
    // 修復してから反映したことを添える（世代から開いた中身なら未保存にするため）。
    expect(reflectProject).toHaveBeenCalledWith(FAKE_PROJECT, '/tmp/x.gimoza', { repaired: true });
  });

  it('BUG #5: BOTH attempts Unresolved → notify + no reflect (explicit abort, not silent)', async () => {
    applyResults.push(
      { outcome: REPAIR_OUTCOME.Unresolved, project: FAKE_PROJECT, remaining: REMAINING_REPORT },
      { outcome: REPAIR_OUTCOME.Unresolved, project: FAKE_PROJECT, remaining: REMAINING_REPORT },
    );
    const promptRepair = vi.fn(() => Promise.resolve(someChoices()));
    const reflectProject = vi.fn();
    const notify = vi.fn();
    await openCommand(
      makePorts({ checkConsistency: () => BROKEN_REPORT, promptRepair, reflectProject, notify }),
    );
    expect(promptRepair).toHaveBeenCalledTimes(2);
    // The second attempt is still Unresolved: the flow surfaces an explicit failure
    // (does NOT silently load inconsistent data).
    expect(notify).toHaveBeenCalledWith(REPAIR_STRINGS.abortedUnresolved);
    expect(reflectProject).not.toHaveBeenCalled();
  });

  it('BUG #5: cancelling the RETRY → notify + no reflect (no silent drop)', async () => {
    applyResults.push({
      outcome: REPAIR_OUTCOME.Unresolved,
      project: FAKE_PROJECT,
      remaining: REMAINING_REPORT,
    });
    // First open returns choices, the retry open is cancelled (null).
    const promptRepair: FileCommandPorts['promptRepair'] = vi
      .fn()
      .mockResolvedValueOnce(someChoices())
      .mockResolvedValueOnce(null);
    const reflectProject = vi.fn();
    const notify = vi.fn();
    await openCommand(
      makePorts({ checkConsistency: () => BROKEN_REPORT, promptRepair, reflectProject, notify }),
    );
    expect(promptRepair).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledWith(REPAIR_STRINGS.abortedUnresolved);
    expect(reflectProject).not.toHaveBeenCalled();
  });

  it('first 中止 (cancel) stays silent — no notify (受け入れ基準 3: 中止は静かに現状維持)', async () => {
    const promptRepair = vi.fn(() => Promise.resolve(null));
    const notify = vi.fn();
    const reflectProject = vi.fn();
    await openCommand(
      makePorts({ checkConsistency: () => BROKEN_REPORT, promptRepair, reflectProject, notify }),
    );
    expect(promptRepair).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    expect(reflectProject).not.toHaveBeenCalled();
  });
});

describe('newProjectCommand / quitGuard (FR-107 / FR-03)', () => {
  it('new project: clean → runs the initialiser', async () => {
    const initialise = vi.fn();
    await newProjectCommand(makePorts(), initialise);
    expect(initialise).toHaveBeenCalledOnce();
  });

  it('new project: dirty + キャンセル → initialiser is NOT run', async () => {
    const initialise = vi.fn();
    await newProjectCommand(
      makePorts({
        guard: {
          isDirty: () => true,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Cancel),
          save: () => Promise.resolve(true),
          settleSaves: () => Promise.resolve(),
        },
      }),
      initialise,
    );
    expect(initialise).not.toHaveBeenCalled();
  });

  it('quit guard: dirty + 保存 + save success → may close', async () => {
    // 保存が書けたら未保存の印は下りる（確認は保存のあとで印を見直す。B202 (a)）。
    let dirty = true;
    const ok = await quitGuard(
      makePorts({
        guard: {
          isDirty: () => dirty,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Save),
          save: () => {
            dirty = false;
            return Promise.resolve(true);
          },
          settleSaves: () => Promise.resolve(),
        },
      }),
    );
    expect(ok).toBe(true);
  });

  // B35 の残り: 終了の確認も下書き（描きかけ・右の欄・一覧の打ちかけ）を数える。
  const snapshotWith = (over: Partial<{ drawing: object | null; propertyDraft: object | null; ledgerDraft: object | null; settingsDraft: object | null; pausedChange: object | null; calculatingEdit: object | null }> = {}) => () => ({
    drawing: null,
    drawingFields: null,
    propertyDraft: null,
    ledgerDraft: null,
    nonce: 1,
    matchesCurrentContents: () => true,
    ...over,
  });

  it('quit guard: 未保存なし＋描きかけあり → 確認が出て、キャンセルでは閉じない', async () => {
    const promptUnsaved = vi.fn(() => Promise.resolve(UNSAVED_CHOICE.Cancel));
    const ok = await quitGuard(
      makePorts({
        guard: { isDirty: () => false, promptUnsaved, save: () => Promise.resolve(true), settleSaves: () => Promise.resolve() },
        readReplacement: snapshotWith({ drawing: {} }),
      }),
    );
    expect(ok).toBe(false);
    expect(promptUnsaved).toHaveBeenCalledWith(
      expect.objectContaining({ dirty: false, drawing: true, purpose: 'quit' }),
    );
  });

  it('quit guard: 未保存なし＋一覧の打ちかけあり → 破棄で閉じる', async () => {
    const promptUnsaved = vi.fn(() => Promise.resolve(UNSAVED_CHOICE.Discard));
    const ok = await quitGuard(
      makePorts({
        guard: { isDirty: () => false, promptUnsaved, save: () => Promise.resolve(true), settleSaves: () => Promise.resolve() },
        readReplacement: snapshotWith({ ledgerDraft: {} }),
      }),
    );
    expect(ok).toBe(true);
    expect(promptUnsaved).toHaveBeenCalledWith(
      expect.objectContaining({ dirty: false, ledger: true, purpose: 'quit' }),
    );
  });

  it('quit guard: 設定の画面の保存していない値を数える。書類の入れ替えでは数えない（B447・B215）', async () => {
    const promptUnsaved = vi.fn(() => Promise.resolve(UNSAVED_CHOICE.Cancel));
    const ports = makePorts({
      guard: { isDirty: () => false, promptUnsaved, save: () => Promise.resolve(true), settleSaves: () => Promise.resolve() },
      readReplacement: snapshotWith({ settingsDraft: {} }),
    });
    expect(await quitGuard(ports)).toBe(false);
    expect(promptUnsaved).toHaveBeenCalledWith(
      expect.objectContaining({ dirty: false, settings: true, purpose: 'quit' }),
    );
    promptUnsaved.mockClear();
    const initialise = vi.fn();
    await newProjectCommand(ports, initialise);
    expect(promptUnsaved).not.toHaveBeenCalled();
    expect(initialise).toHaveBeenCalledOnce();
  });

  it.each([
    ['重なりの画面で止まっている変更（B456）', 'pausedChange'],
    ['確定の計算が終わっていない変更（B490）', 'calculatingEdit'],
  ] as const)('%sは、終了でも書類の入れ替えでも数える', async (_name, kind) => {
    const promptUnsaved = vi.fn(() => Promise.resolve(UNSAVED_CHOICE.Cancel));
    const ports = makePorts({
      guard: { isDirty: () => false, promptUnsaved, save: () => Promise.resolve(true), settleSaves: () => Promise.resolve() },
      readReplacement: snapshotWith({ [kind]: {} }),
    });
    expect(await quitGuard(ports)).toBe(false);
    const initialise = vi.fn();
    await newProjectCommand(ports, initialise);
    expect(initialise).not.toHaveBeenCalled();
    expect(promptUnsaved).toHaveBeenCalledTimes(2);
    expect(promptUnsaved).toHaveBeenLastCalledWith(
      expect.objectContaining({ dirty: false, drawing: false, [kind]: true, purpose: 'replacement' }),
    );
  });

  it.each([
    ['消えただけなら、答えどおり進む', { calculatingEdit: null }, true],
    ['別の計算に替わったら、答えを使わず中止して言う', { calculatingEdit: {} }, false],
    ['重なりで止まったら、答えを使わず中止して言う', { calculatingEdit: null, pausedChange: {} }, false],
  ] as const)('確認に答えている間に計算中の変更が%s', async (_name, after, expected) => {
    let drafts: Parameters<typeof snapshotWith>[0] = { calculatingEdit: {} };
    const notify = vi.fn();
    const ok = await quitGuard(makePorts({
      guard: {
        isDirty: () => false,
        promptUnsaved: () => { drafts = after; return Promise.resolve(UNSAVED_CHOICE.Discard); },
        save: () => Promise.resolve(true),
        settleSaves: () => Promise.resolve(),
      },
      readReplacement: () => snapshotWith(drafts)(),
      notify,
    }));
    expect(ok).toBe(expected);
    if (expected) expect(notify).not.toHaveBeenCalled();
    else expect(notify).toHaveBeenCalledWith(UNSAVED_STRINGS.staleQuit);
  });

  it('quit guard: 未保存あり＋右の欄あり → 確認に両方入り、保存成功で閉じる', async () => {
    let dirty = true;
    const promptUnsaved = vi.fn(() => Promise.resolve(UNSAVED_CHOICE.Save));
    const ok = await quitGuard(
      makePorts({
        guard: {
          isDirty: () => dirty,
          promptUnsaved,
          save: () => { dirty = false; return Promise.resolve(true); },
          settleSaves: () => Promise.resolve(),
        },
        readReplacement: snapshotWith({ propertyDraft: {} }),
      }),
    );
    expect(ok).toBe(true);
    expect(promptUnsaved).toHaveBeenCalledWith(
      expect.objectContaining({ dirty: true, property: true, purpose: 'quit' }),
    );
  });

  it('quit guard: 保存中に下書きが変わったら閉じず、終了の中止を知らせる', async () => {
    let dirty = true;
    let propertyDraft: object | null = {};
    const notify = vi.fn();
    const ok = await quitGuard(
      makePorts({
        guard: {
          isDirty: () => dirty,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Save),
          save: () => { dirty = false; propertyDraft = {}; return Promise.resolve(true); },
          settleSaves: () => Promise.resolve(),
        },
        readReplacement: () => ({
          drawing: null, drawingFields: null, propertyDraft, ledgerDraft: null,
          nonce: 1, matchesCurrentContents: () => true,
        }),
        notify,
      }),
    );
    expect(ok).toBe(false);
    expect(notify).toHaveBeenCalledWith('確認後にプロジェクトや未確定の変更が更新されたため、終了を中止しました。');
    expect(notify).toHaveBeenCalledOnce();
  });

  // Claude 2026-12-23 18:06 止める指摘: OS のウィンドウでフォーカスを失うと一覧の入力途中の内容が
  // 消える。確認で答えた入力途中の内容が消えただけなら「変わった」とは数えない。
  it('open: 確認のあと一覧の打ちかけが消えても開く', async () => {
    let ledgerDraft: object | null = {};
    const reflectProject = vi.fn();
    const notify = vi.fn();
    await openCommand(
      makePorts({
        guard: {
          isDirty: () => false,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Discard),
          save: () => Promise.resolve(true),
          settleSaves: () => Promise.resolve(),
        },
        readReplacement: () => ({
          drawing: null, drawingFields: null, propertyDraft: null, ledgerDraft,
          nonce: 1, matchesCurrentContents: () => true,
        }),
        load: () => { ledgerDraft = null; return Promise.resolve(okTransport()); },
        checkConsistency: () => CLEAN_REPORT,
        reflectProject,
        notify,
      }),
    );
    expect(reflectProject).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
  });

  it('open: 保存して続行の保存中に一覧の打ちかけが消えても開く', async () => {
    let dirty = true;
    let ledgerDraft: object | null = {};
    const reflectProject = vi.fn();
    await openCommand(
      makePorts({
        guard: {
          isDirty: () => dirty,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Save),
          save: () => { dirty = false; ledgerDraft = null; return Promise.resolve(true); },
          settleSaves: () => Promise.resolve(),
        },
        readReplacement: () => ({
          drawing: null, drawingFields: null, propertyDraft: null, ledgerDraft,
          nonce: 1, matchesCurrentContents: () => true,
        }),
        checkConsistency: () => CLEAN_REPORT,
        reflectProject,
      }),
    );
    expect(reflectProject).toHaveBeenCalledOnce();
  });

  it('quit guard: 保存して終了の保存中に一覧の打ちかけが消えても閉じる', async () => {
    let dirty = true;
    let ledgerDraft: object | null = {};
    const ok = await quitGuard(
      makePorts({
        guard: {
          isDirty: () => dirty,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Save),
          save: () => { dirty = false; ledgerDraft = null; return Promise.resolve(true); },
          settleSaves: () => Promise.resolve(),
        },
        readReplacement: () => ({
          drawing: null, drawingFields: null, propertyDraft: null, ledgerDraft,
          nonce: 1, matchesCurrentContents: () => true,
        }),
      }),
    );
    expect(ok).toBe(true);
  });

  it('open: 確認のあと一覧の打ちかけが別の値になったら中止する', async () => {
    let ledgerDraft: object | null = {};
    const reflectProject = vi.fn();
    const notify = vi.fn();
    await openCommand(
      makePorts({
        guard: {
          isDirty: () => false,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Discard),
          save: () => Promise.resolve(true),
          settleSaves: () => Promise.resolve(),
        },
        readReplacement: () => ({
          drawing: null, drawingFields: null, propertyDraft: null, ledgerDraft,
          nonce: 1, matchesCurrentContents: () => true,
        }),
        load: () => { ledgerDraft = {}; return Promise.resolve(okTransport()); },
        checkConsistency: () => CLEAN_REPORT,
        reflectProject,
        notify,
      }),
    );
    expect(reflectProject).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledOnce();
  });

  it('quit guard: dirty + 保存 + save failure → may NOT close (protect data)', async () => {
    const ok = await quitGuard(
      makePorts({
        guard: {
          isDirty: () => true,
          promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Save),
          save: () => Promise.resolve(false),
          settleSaves: () => Promise.resolve(),
        },
      }),
    );
    expect(ok).toBe(false);
  });
});


// --- 増分 8D: バックアップから開く（設計書 §E.1 の V14 の手順 (a)・§J.4 の #9）---------

describe('openBackupCommand — 一覧 → 行を選ぶ → 未保存の確認 → 開く の順', () => {
  const ENTRY = {
    id: 'b-1',
    savedAtMs: 1000,
    byteSize: 2048,
    featureCount: 3,
    sourceName: 'w.gimoza',
  } as const;
  const LISTING = { basis: 'file', sourceName: 'w.gimoza', entries: [ENTRY] } as const;

  it('未保存の確認は openBackup より **前** に走り、キャンセルなら世代を読まない', async () => {
    const order: string[] = [];
    const openBackup = vi.fn(() => {
      order.push('open');
      return Promise.resolve(okTransport());
    });
    const ports = makePorts({
      guard: {
        isDirty: () => true,
        promptUnsaved: () => {
          order.push('unsaved');
          return Promise.resolve(UNSAVED_CHOICE.Cancel);
        },
        save: () => Promise.resolve(true),
        settleSaves: () => Promise.resolve(),
      },
      listBackups: () => {
        order.push('list');
        return Promise.resolve(LISTING);
      },
      openBackup,
      endBackupChoice: () => order.push('end'),
    });
    await openBackupCommand(ports, (listing) => {
      order.push(`choose:${listing.basis === 'file' ? listing.entries.length : 'none'}`);
      return Promise.resolve('b-1');
    });
    // 増分 8D の手直し: キャンセルで終了しても、最後に「1 回の終わり」をメインプロセスへ通知する
    // （一覧の世代を間引きの対象に戻す）。
    expect(order).toEqual(['list', 'choose:1', 'unsaved', 'end']);
    expect(openBackup).not.toHaveBeenCalled();
  });

  it('「保存せずに続行」なら選んだ id で開き、読み込みと同じ完了の流れで reflect する', async () => {
    const reflectProject = vi.fn();
    const openBackup = vi.fn(() => Promise.resolve(okTransport()));
    const ports = makePorts({
      guard: {
        isDirty: () => true,
        promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Discard),
        save: () => Promise.resolve(true),
        settleSaves: () => Promise.resolve(),
      },
      listBackups: () => Promise.resolve(LISTING),
      openBackup,
      reflectProject,
    });
    await openBackupCommand(ports, () => Promise.resolve('b-1'));
    expect(openBackup).toHaveBeenCalledWith('b-1');
    expect(reflectProject).toHaveBeenCalledOnce();
  });

  it('未保存の確認で「保存」を選ぶと、保存は「1 回の終わり」より **前** に走る（一覧の世代が守られている間に保存する）', async () => {
    const order: string[] = [];
    let dirty = true;
    const ports = makePorts({
      guard: {
        isDirty: () => dirty,
        promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Save),
        save: () => {
          order.push('save');
          dirty = false;
          return Promise.resolve(true);
        },
        settleSaves: () => Promise.resolve(),
      },
      listBackups: () => Promise.resolve(LISTING),
      openBackup: () => {
        order.push('open');
        return Promise.resolve(okTransport());
      },
      endBackupChoice: () => order.push('end'),
    });
    await openBackupCommand(ports, () => Promise.resolve('b-1'));
    expect(order).toEqual(['save', 'open', 'end']);
  });

  it('一覧で「やめる」なら未保存の確認も出さない', async () => {
    const promptUnsaved = vi.fn(() => Promise.resolve(UNSAVED_CHOICE.Discard));
    const openBackup = vi.fn(() => Promise.resolve(okTransport()));
    const endBackupChoice = vi.fn();
    const ports = makePorts({
      guard: { isDirty: () => true, promptUnsaved, save: () => Promise.resolve(true), settleSaves: () => Promise.resolve() },
      listBackups: () => Promise.resolve(LISTING),
      openBackup,
      endBackupChoice,
    });
    await openBackupCommand(ports, () => Promise.resolve(null));
    expect(promptUnsaved).not.toHaveBeenCalled();
    expect(openBackup).not.toHaveBeenCalled();
    expect(endBackupChoice).toHaveBeenCalledOnce();
  });

  it('一覧が取れなくても板は「基準なし」で出る（例外で止まらない）', async () => {
    const choose = vi.fn(() => Promise.resolve(null));
    const endBackupChoice = vi.fn();
    const ports = makePorts({ listBackups: () => Promise.reject(new Error('IPC')), endBackupChoice });
    await openBackupCommand(ports, choose);
    expect(choose).toHaveBeenCalledWith({ basis: 'none' });
    expect(endBackupChoice).toHaveBeenCalledOnce();
  });

  it('開く途中で例外が出ても「1 回の終わり」を伝える', async () => {
    const endBackupChoice = vi.fn();
    const ports = makePorts({
      listBackups: () => Promise.resolve(LISTING),
      openBackup: () => Promise.reject(new Error('IPC')),
      endBackupChoice,
    });
    await expect(openBackupCommand(ports, () => Promise.resolve('b-1'))).rejects.toThrow('IPC');
    expect(endBackupChoice).toHaveBeenCalledOnce();
  });

  it('断られた id（一覧に無い）は読み込みの失敗と同じく理由を出して何も変えない', async () => {
    const notify = vi.fn();
    const reflectProject = vi.fn();
    const ports = makePorts({
      listBackups: () => Promise.resolve(LISTING),
      openBackup: () =>
        Promise.resolve({ ok: false, reason: 'read-failed', message: 'その世代は一覧に…' }),
      notify,
      reflectProject,
    });
    await openBackupCommand(ports, () => Promise.resolve('stale'));
    expect(notify).toHaveBeenCalledOnce();
    expect(reflectProject).not.toHaveBeenCalled();
  });
});

// --- B58: 開くときに、上位領域の歴史の錨の中の下位領域の記録を確かめずに揃える ---------------------------

/** 上位領域 P の歴史の錨の中に、下位領域 a・b が書かれている（実データと同じ形）。 */
function nestedLoadProject(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 10, 0, 10, 10, 'P');
  return {
    ...FAKE_PROJECT,
    histories: [
      {
        featureId: fid('P'),
        series: {
          entries: [
            {
              anchor: anchorOf('P-0', [a.feature, b.feature, aggregate('P')], [...a.vertices, ...b.vertices]),
              start: timePointYear(0),
              end: null,
            },
          ],
        },
      },
    ],
  };
}

/**
 * 揃えない場合: 揃えずに、入力そのままの状態で修復のダイアログを表示する（置き場の行が入る）。中止したなら何も
 * 反映せず件数も表示しない。行と直し方を選べることは `FileOpsController.test.tsx` の B58 の節で、実際のダイアログを
 * 使って確認する。
 */
async function expectAskedAsIs(project: DomainProject): Promise<void> {
  const reflectProject = vi.fn();
  const reportOwnSeriesMoved = vi.fn();
  const promptRepair = vi.fn<FileCommandPorts['promptRepair']>(() => Promise.resolve(null));
  await openCommand(
    makePorts({ toProject: () => project, checkConsistency: realCheckConsistency, reflectProject, reportOwnSeriesMoved, promptRepair }),
  );
  expect(promptRepair).toHaveBeenCalledOnce();
  const [report, retry, asked] = promptRepair.mock.calls[0]!;
  expect(retry).toBe(false);
  expect(asked).toBe(project);
  expect(report.inconsistencies.map((i) => i.kind)).toContain(INCONSISTENCY.RecordOutsideOwnSeries);
  expect(reflectProject).not.toHaveBeenCalled();
  expect(reportOwnSeriesMoved).not.toHaveBeenCalled();
}

describe('開くときに、極に触れる輪郭をそろえる（技術方針 §6.27）', () => {
  it('そろっていない輪があればそろえた形を反映し、修復したときと同じ扱いにする。無ければ記録を変えない', async () => {
    const open = async (points: Parameters<typeof verts>[0]): Promise<{ readonly given: DomainProject; readonly call: readonly unknown[] }> => {
      const given = project([hist('A', [{ year: 1000, features: [leafOf('A', points.map(([id]) => id))], vertices: verts(points) }])]);
      const reflectProject = vi.fn();
      await openCommand(makePorts({ toProject: () => given, checkConsistency: realCheckConsistency, reflectProject }));
      expect(reflectProject).toHaveBeenCalledOnce();
      return { given, call: reflectProject.mock.calls[0]! };
    };
    const slanted = await open([['a', 0, 60], ['b', 40, 60], ['c', 10, 90]]);
    const [entry] = (slanted.call[0] as DomainProject).histories[0]!.series.entries;
    expect([...entry!.anchor.snapshot.vertices.byId.values()].map(({ coordinate }) => [coordinate.lon, coordinate.lat]).sort())
      .toEqual([[0, 60], [0, 90], [40, 60], [40, 90]]);
    expect(slanted.call[2]).toEqual({ repaired: true });
    const straight = await open([['a', 0, 60], ['b', 40, 60], ['c', 40, 90], ['d', 0, 90]]);
    expect(straight.call[0]).toBe(straight.given);
    expect(straight.call).toHaveLength(2);
  });
});

describe('開くときに、世界の全部を囲む外周の書き方をそろえる（技術方針 §6.27）', () => {
  it('一周の穴を持つ形は、その線を外周にして反映する。正しい形は記録を変えない', async () => {
    const open = async (...holes: Parameters<typeof face>[2] & object): Promise<{ readonly given: DomainProject; readonly call: readonly unknown[] }> => {
      const given = project([oneYear(face('A', { at: [], side: 'north' }, holes))]);
      const reflectProject = vi.fn();
      const promptRepair = vi.fn(() => Promise.resolve(null));
      await openCommand(makePorts({ toProject: () => given, checkConsistency: realCheckConsistency, reflectProject, promptRepair }));
      expect(promptRepair).not.toHaveBeenCalled();
      return { given, call: reflectProject.mock.calls[0]! };
    };
    const { call } = await open(circle(50, 'north'));
    const land = landAt(call[0] as Parameters<typeof landAt>[0], 'A')!;
    expect(land.map(({ outer, holes }) => [outer.points.length, holes.length])).toEqual([[3, 0]]);
    expect(call[2]).toEqual({ repaired: true });
    for (const right of [await open(), await open(box(0, 0, 10, 10))]) {
      expect(right.call[0]).toBe(right.given);
      expect(right.call).toHaveLength(2);
    }
  });
});

describe('開くときに、上位領域の歴史の錨の中の下位領域の記録を揃える（B58。計画 §2 の案 C）', () => {
  it('修復のダイアログを出さずに揃えて反映し、修復したときと同じ扱いにして、件数を 1 回言う', async () => {
    const reflectProject = vi.fn();
    const reportOwnSeriesMoved = vi.fn();
    const promptRepair = vi.fn(() => Promise.resolve(null));
    // 本物の検査: 揃えた後に何も残らなければ、修復のダイアログへ進まない。
    const checkConsistency = vi.fn(realCheckConsistency);
    await openCommand(
      makePorts({ toProject: () => nestedLoadProject(), reflectProject, reportOwnSeriesMoved, promptRepair, checkConsistency }),
    );
    expect(promptRepair).not.toHaveBeenCalled();
    expect(reflectProject).toHaveBeenCalledOnce();
    const [reflected, path, info] = reflectProject.mock.calls[0] as unknown as [DomainProject, string, unknown];
    expect(path).toBe('/tmp/x.gimoza');
    expect(info).toEqual({ repaired: true });
    expect(reflected.histories.map((h) => String(h.featureId))).toEqual(['P', 'a', 'b']);
    expect(detectRecordsOutsideOwnSeries(reflected.histories)).toEqual([]);
    // 検査は揃えた後の中身に掛ける。
    expect(checkConsistency).toHaveBeenCalledWith(reflected, CAL);
    expect(reportOwnSeriesMoved).toHaveBeenCalledOnce();
    expect(reportOwnSeriesMoved).toHaveBeenCalledWith(2);
  });

  it('揃える形が無ければ、今までどおり反映し（修復の扱いにしない）、件数を言わない', async () => {
    const reflectProject = vi.fn();
    const reportOwnSeriesMoved = vi.fn();
    await openCommand(makePorts({ reflectProject, reportOwnSeriesMoved }));
    expect(reflectProject).toHaveBeenCalledWith(FAKE_PROJECT, '/tmp/x.gimoza');
    expect(reportOwnSeriesMoved).not.toHaveBeenCalled();
  });

  it('当てない形（捨てる記録が出る）は揃えずに、入力のまま修復のダイアログで聞く（置き場の行が出る）', async () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const other = withAttributes(c.feature, createBasicAttributes('別の名前', 0, 1));
    const project: DomainProject = {
      ...FAKE_PROJECT,
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              { anchor: anchorOf('P-100', [p.feature], p.vertices), start: timePointYear(100), end: null },
              {
                anchor: anchorOf('P-150', [p.feature, other], [...p.vertices, ...c.vertices]),
                start: timePointYear(150),
                end: null,
              },
            ],
          },
        },
        {
          featureId: fid('c'),
          series: { entries: [{ anchor: anchorOf('c-100', [c.feature], c.vertices), start: timePointYear(100), end: null }] },
        },
      ],
    };
    await expectAskedAsIs(project);
  });

  it('当てない形（持ち主の居ない歴史が変わる）は揃えずに、入力のまま修復のダイアログで聞く', async () => {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const b = leafTile('b', 20, 0, 10, 10, 'P');
    const project: DomainProject = {
      ...FAKE_PROJECT,
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              {
                anchor: anchorOf('P-100', [a.feature, b.feature, aggregate('P')], [...a.vertices, ...b.vertices]),
                start: timePointYear(100),
                end: null,
              },
            ],
          },
        },
        // 持ち主 O の居ない歴史に、自分の系列を持たない a も載っている。
        { featureId: fid('O'), series: { entries: [{ anchor: anchorOf('O-200', [a.feature], a.vertices), start: timePointYear(200), end: null }] } },
      ],
    };
    await expectAskedAsIs(project);
  });

  it('ほかの食い違いで修復のダイアログが出るときは、揃えた後の中身で聞き、修復の知らせの後に件数を言う', async () => {
    const order: string[] = [];
    const BROKEN: ConsistencyReport = {
      ok: false,
      inconsistencies: [{ kind: 'shape-preservation', featureIds: [], featureNames: ['A'], detail: 'leaf-empty-shape' }],
    };
    applyResults.push({ outcome: REPAIR_OUTCOME.Applied, project: FAKE_PROJECT, repairedRows: 1, discardedRecords: 2 });
    const promptRepair = vi.fn((_r: ConsistencyReport, _retry: boolean, p?: DomainProject) => {
      order.push(`prompt:${String(p?.histories.length)}`);
      return Promise.resolve(new Map([[0, 'x' as never]]) as RepairChoices);
    });
    await openCommand(
      makePorts({
        toProject: () => nestedLoadProject(),
        checkConsistency: () => BROKEN,
        promptRepair,
        reflectProject: (_p, _path, info) => order.push(`reflect:${String(info?.repaired)}`),
        reportRepairOutcome: ({ repaired, discarded }) => order.push(`repaired:${String(repaired)}:${String(discarded)}`),
        reportOwnSeriesMoved: (n) => order.push(`moved:${String(n)}`),
      }),
    );
    expect(order).toEqual(['prompt:3', 'reflect:true', 'repaired:1:2', 'moved:2']);
  });

  it('中止すると何も反映せず、件数も言わない', async () => {
    const BROKEN: ConsistencyReport = {
      ok: false,
      inconsistencies: [{ kind: 'shape-preservation', featureIds: [], featureNames: ['A'], detail: 'leaf-empty-shape' }],
    };
    const reflectProject = vi.fn();
    const reportOwnSeriesMoved = vi.fn();
    await openCommand(
      makePorts({ toProject: () => nestedLoadProject(), checkConsistency: () => BROKEN, reflectProject, reportOwnSeriesMoved }),
    );
    expect(reflectProject).not.toHaveBeenCalled();
    expect(reportOwnSeriesMoved).not.toHaveBeenCalled();
  });
});

describe('keptFeatureCount（B308 の残り）', () => {
  it('id に区切り文字を含む組どうしを取り違えない', () => {
    const kept = [
      { kind: 'anchor-spatial-overlap', featureIds: ['a', 'b|c'], featureNames: [] },
      { kind: 'anchor-spatial-overlap', featureIds: ['a|b', 'c'], featureNames: [] },
      { kind: 'anchor-spatial-overlap', featureIds: ['c', 'a|b'], featureNames: [] },
    ] as unknown as Parameters<typeof keptFeatureCount>[0];
    expect(keptFeatureCount(kept)).toBe(2);
  });
});
