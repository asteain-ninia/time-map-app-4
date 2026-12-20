import { describe, expect, it, vi } from 'vitest';

import { asFeatureId, asVertexId } from '../../domain/ids';
import { EMPTY_SELECTION } from '../../domain/selection/state';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { EDIT_MODE } from '../state/session';
import { deferredIntentStillCurrent } from './deferred-intent';
import { TOOL_ID } from './tools';

const calendar = getCalendar('gregorian');
const feature = asFeatureId('a');
const vertex = asVertexId('v');
const before = {
  currentTime: timePointYear(1000),
  selection: { ...EMPTY_SELECTION, activeFeature: feature, vertexOwner: feature, vertexIds: new Set([vertex]) },
  mode: EDIT_MODE.Edit,
  projectLoadNonce: 1,
  undoRedoNonce: 1,
  activeTool: TOOL_ID.EditRing,
  domain: {},
  refuseEditDuringLoad: () => false,
};

describe('確認を開いた時点と確定直前の状況（B385）', () => {
  it.each([
    { domain: {} },
    { projectLoadNonce: 2 },
    { undoRedoNonce: 2 },
    { activeTool: TOOL_ID.EditKnife },
    { mode: EDIT_MODE.View },
    { currentTime: timePointYear(1001) },
    { selection: { ...before.selection, activeFeature: asFeatureId('b') } },
    { selection: { ...before.selection, vertexIds: new Set([asVertexId('w')]) } },
  ])('状況が変わったら知らせて止める: %o', (change) => {
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, ...change }, calendar, onChanged)).toBe(false);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('読み込み中は専用の断りを優先する', () => {
    const refuseEditDuringLoad = vi.fn(() => true);
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, refuseEditDuringLoad }, calendar, onChanged)).toBe(false);
    expect(refuseEditDuringLoad).toHaveBeenCalledOnce();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('同じ年や選択を別の値として作り直しても進める', () => {
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, {
      ...before,
      currentTime: timePointYear(1000),
      selection: { ...before.selection, vertexIds: new Set([vertex]) },
    }, calendar, onChanged)).toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('錨の作成は別の記録の編集を許すが、時点の移動は許さない', () => {
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, domain: {} }, calendar, onChanged, true)).toBe(true);
    expect(deferredIntentStillCurrent(before, { ...before, currentTime: timePointYear(999) }, calendar, onChanged, true)).toBe(false);
    expect(onChanged).toHaveBeenCalledOnce();
  });
});
