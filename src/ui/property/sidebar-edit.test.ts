// 右サイドバーのボタンから始める編集の確定手順（sidebar-edit.ts）。重なりの解決で止まったときの
// 入力の破棄、集約地物が消えた際のメッセージの付け方、作成中の形と右サイドバーの入力の確認順序を
// テストする。
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency/index';
import { asFeatureId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { readProjectDrawing } from '../shell/project-drawing';
import { StatusMessageStore } from '../shell/status-message';

import { confirmSidebarEdit, runAfterDrafts, type SidebarEditDeps } from './sidebar-edit';

vi.mock('../shell/project-drawing', () => ({ readProjectDrawing: vi.fn() }));

const drawing = vi.mocked(readProjectDrawing);
const featureId = asFeatureId('A');
const at = timePointYear(1000);

function makeDeps(gone = '') {
  let domain: object = {};
  const state = () => ({
    domain,
    currentTime: at,
    projectLoadNonce: 0,
    undoRedoNonce: 0,
    refuseEditDuringLoad: () => false,
    runAfterDraftSettled: vi.fn(),
  });
  const statusMessageStore = new StatusMessageStore();
  const askBeforeChange = vi.fn(() => false);
  const deps = {
    store: { getState: state },
    calendar: getCalendar('gregorian'),
    statusMessageStore,
    propertyDraftStatus: { get: () => null, askBeforeChange },
    recordCommit: vi.fn(() => {
      domain = {};
      return gone;
    }),
    startEditProcess: vi.fn(),
    setConflictState: vi.fn(),
  };
  return { deps: deps as unknown as SidebarEditDeps, raw: deps, statusMessageStore, askBeforeChange, state };
}

function editWith(discard?: () => void) {
  return {
    binding: { applyResolutionsWithProgressFor: vi.fn(() => vi.fn()) },
    proposal: { featureId, anchorTime: at },
    done: '1000年の形を変えました',
    doneSentence: '1000年の形を変えました。',
    ...(discard === undefined ? {} : { discard }),
  } as never;
}

beforeEach(() => {
  drawing.mockReset();
});

describe('confirmSidebarEdit', () => {
  it('集約地物が消えた文があれば、結果の文の後ろに続ける', () => {
    const gone = '「国」は下位領域をすべて失うため、1000年から存在しなくなります。';
    const { deps, raw, statusMessageStore } = makeDeps(gone);
    raw.startEditProcess.mockImplementation((_binding: unknown, _proposal: unknown, onFinished: (r: unknown) => void) =>
      onFinished({ status: PROCESS_STATUS.Committed }));
    const discard = vi.fn();

    expect(confirmSidebarEdit(deps, editWith(discard))).toBe(true);
    expect(statusMessageStore.get()?.text).toBe(`1000年の形を変えました。${gone}`);
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('集約地物が消えた文が無ければ、結果の文だけを出す', () => {
    const { deps, raw, statusMessageStore } = makeDeps('');
    raw.startEditProcess.mockImplementation((_binding: unknown, _proposal: unknown, onFinished: (r: unknown) => void) =>
      onFinished({ status: PROCESS_STATUS.Committed }));

    expect(confirmSidebarEdit(deps, editWith())).toBe(true);
    expect(statusMessageStore.get()?.text).toBe('1000年の形を変えました');
  });

  it('重なりの解決で止まったら、入力を捨てる手を確定後の呼び出しとして渡す', () => {
    const { deps, raw } = makeDeps();
    raw.startEditProcess.mockImplementation((_binding: unknown, _proposal: unknown, onFinished: (r: unknown) => void) =>
      onFinished({ status: PROCESS_STATUS.ConflictsPending }));
    const discard = vi.fn();

    expect(confirmSidebarEdit(deps, editWith(discard))).toBe(false);
    expect(raw.setConflictState).toHaveBeenCalledTimes(1);
    expect(raw.setConflictState.mock.calls[0]![0]).toMatchObject({ onCommitted: discard, draftSettled: 'discardApproved' });
    expect(discard).not.toHaveBeenCalled();
  });

  it('捨てる入力が無ければ、重なりの解決へ確定後の呼び出しを渡さない', () => {
    const { deps, raw } = makeDeps();
    raw.startEditProcess.mockImplementation((_binding: unknown, _proposal: unknown, onFinished: (r: unknown) => void) =>
      onFinished({ status: PROCESS_STATUS.ConflictsPending }));

    expect(confirmSidebarEdit(deps, editWith())).toBe(false);
    expect(raw.setConflictState.mock.calls[0]![0]).not.toHaveProperty('onCommitted');
    expect(raw.setConflictState.mock.calls[0]![0]).not.toHaveProperty('draftSettled');
  });
});

describe('runAfterDrafts', () => {
  it('作成中の形が無ければ、右サイドバーの入力の確認へすぐ進む', () => {
    drawing.mockReturnValue(null);
    const { deps, askBeforeChange, state } = makeDeps();
    const before = state();
    const run = vi.fn(() => true);

    runAfterDrafts(deps, before as never, featureId, run);

    expect(before.runAfterDraftSettled).not.toHaveBeenCalled();
    expect(askBeforeChange).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('作成中の形があれば、その確認を先にし、右サイドバーの入力の確認は後にする', () => {
    drawing.mockReturnValue({});
    const { deps, askBeforeChange, state } = makeDeps();
    const before = state();
    const run = vi.fn(() => true);

    runAfterDrafts(deps, before as never, featureId, run);

    expect(before.runAfterDraftSettled).toHaveBeenCalledTimes(1);
    expect(before.runAfterDraftSettled.mock.calls[0]!.slice(1)).toEqual([true, 'action']);
    expect(askBeforeChange).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();

    const settle = before.runAfterDraftSettled.mock.calls[0]![0] as () => void;
    settle();
    expect(askBeforeChange).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
