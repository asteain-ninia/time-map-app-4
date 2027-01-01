import { describe, expect, it, vi } from 'vitest';

import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { deferredIntentStillCurrent, undoRedoIntentStillCurrent } from './deferred-intent';

const calendar = getCalendar('gregorian');
const before = {
  currentTime: timePointYear(1000),
  projectLoadNonce: 1,
  undoRedoNonce: 1,
  domain: {},
  refuseEditDuringLoad: () => false,
};

describe('確認を開いた時点と確定直前の状況（B385）', () => {
  it.each([
    { domain: {} },
    { projectLoadNonce: 2 },
    { undoRedoNonce: 2 },
    { currentTime: timePointYear(1001) },
  ])('裏で書類・記録・年が替わったら知らせて止める: %o', (change) => {
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, ...change }, onChanged, calendar)).toBe(false);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('読み込み中は専用の断りを優先する', () => {
    const refuseEditDuringLoad = vi.fn(() => true);
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, refuseEditDuringLoad }, onChanged, calendar)).toBe(false);
    expect(refuseEditDuringLoad).toHaveBeenCalledOnce();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('同じ年を別の値として作り直しても進める', () => {
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, currentTime: timePointYear(1000) }, onChanged, calendar))
      .toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('B431: 選択解除は年に依らないが、書類・記録が替われば止める', () => {
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, currentTime: timePointYear(1200) }, onChanged)).toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
    expect(deferredIntentStillCurrent(before, { ...before, domain: {} }, onChanged)).toBe(false);
    expect(deferredIntentStillCurrent(before, { ...before, projectLoadNonce: 2 }, onChanged)).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});

describe('B1324〜B1326: 履歴操作で古くなった影響確認', () => {
  it('同じ履歴操作番号なら従来の入口の判断に任せる', () => {
    const onChanged = vi.fn();
    const refuseEditDuringLoad = vi.fn(() => false);
    expect(undoRedoIntentStillCurrent(before, {
      ...before, domain: {}, currentTime: timePointYear(1200), refuseEditDuringLoad,
    }, onChanged, calendar)).toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
    expect(refuseEditDuringLoad).not.toHaveBeenCalled();
  });
  it('UndoとRedoを続けて同じ根に戻っても、古い承認を断る', () => {
    const onChanged = vi.fn();
    expect(undoRedoIntentStillCurrent(before, { ...before, undoRedoNonce: 3 }, onChanged, calendar)).toBe(false);
    expect(onChanged).toHaveBeenCalledOnce();
  });
  it('履歴操作後の読み込み中は既存の読み込み拒否を優先する', () => {
    const onChanged = vi.fn();
    const refuseEditDuringLoad = vi.fn(() => true);
    expect(undoRedoIntentStillCurrent(before, {
      ...before, undoRedoNonce: 2, refuseEditDuringLoad,
    }, onChanged, calendar)).toBe(false);
    expect(refuseEditDuringLoad).toHaveBeenCalledOnce();
    expect(onChanged).not.toHaveBeenCalled();
  });
});
