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
    expect(deferredIntentStillCurrent(before, { ...before, ...change }, { kind: 'edit', calendar, onChanged })).toBe(false);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('読み込み中は専用の断りを優先する', () => {
    const refuseEditDuringLoad = vi.fn(() => true);
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, refuseEditDuringLoad }, { kind: 'edit', calendar, onChanged })).toBe(false);
    expect(refuseEditDuringLoad).toHaveBeenCalledOnce();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('同じ年や選択を別の値として作り直しても進める', () => {
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, {
      ...before,
      currentTime: timePointYear(1000),
      selection: { ...before.selection, vertexIds: new Set([vertex]) },
    }, { kind: 'edit', calendar, onChanged })).toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('錨の作成は別の記録の編集を許すが、時点の移動は許さない', () => {
    const onChanged = vi.fn();
    expect(deferredIntentStillCurrent(before, { ...before, domain: {}, mode: EDIT_MODE.Add,
      activeTool: TOOL_ID.AddArea }, { kind: 'anchor', calendar, onChanged })).toBe(true);
    expect(deferredIntentStillCurrent(before, { ...before, currentTime: timePointYear(999) }, { kind: 'anchor', calendar, onChanged })).toBe(false);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('鍵は書類・道具・鍵の状態が同じなら、年や選択が動いても閉められる', () => {
    const refuseEditDuringLoad = vi.fn(() => true);
    expect(deferredIntentStillCurrent(before, {
      ...before,
      currentTime: timePointYear(1100),
      selection: EMPTY_SELECTION,
      domain: {},
      undoRedoNonce: 2,
      refuseEditDuringLoad,
    }, { kind: 'lock' })).toBe(true);
    expect(refuseEditDuringLoad).not.toHaveBeenCalled();
  });

  it.each([
    { mode: EDIT_MODE.View },
    { activeTool: TOOL_ID.EditKnife },
    { projectLoadNonce: 2 },
  ])('鍵を閉める前の状況が変われば止める: %o', (change) => {
    expect(deferredIntentStillCurrent(before, { ...before, ...change }, { kind: 'lock' })).toBe(false);
  });


  it('B431: 選択解除は確認の間に年を動かしても進めるが、道具・記録・選択の変化は通さない', () => {
    const onChanged = vi.fn();
    const policy = { kind: 'deselect', onChanged } as const;
    expect(deferredIntentStillCurrent(before, { ...before, currentTime: timePointYear(1200) }, policy)).toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
    expect(deferredIntentStillCurrent(before, { ...before, currentTime: timePointYear(1200), activeTool: TOOL_ID.EditKnife }, policy)).toBe(false);
    expect(deferredIntentStillCurrent(before, { ...before, currentTime: timePointYear(1200), domain: {} }, policy)).toBe(false);
    expect(deferredIntentStillCurrent(before, {
      ...before,
      currentTime: timePointYear(1200),
      selection: { ...before.selection, activeFeature: asFeatureId('b') },
    }, policy)).toBe(false);
    expect(deferredIntentStillCurrent(before, { ...before, currentTime: timePointYear(1200), mode: EDIT_MODE.View }, policy)).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(4);
  });

  it('素性の確認は道具の持ち替えと中身の同じ選び直しだけを許し、中身の違う選び直しや取り消しは通さない', () => {
    const onChanged = vi.fn();
    const policy = { kind: 'property-command', calendar, onChanged } as const;
    expect(deferredIntentStillCurrent(before, { ...before, activeTool: TOOL_ID.EditKnife }, policy)).toBe(true);
    // 同じ地物の押し直し（B425）: 中身は同じで、選択の値だけが新しい。
    expect(deferredIntentStillCurrent(before, {
      ...before,
      selection: { ...before.selection, vertexIds: new Set([vertex]) },
    }, policy)).toBe(true);
    expect(deferredIntentStillCurrent(before, {
      ...before,
      selection: { ...before.selection, activeFeature: asFeatureId('b') },
    }, policy)).toBe(false);
    expect(deferredIntentStillCurrent(before, {
      ...before,
      selection: { ...before.selection, vertexIds: new Set([asVertexId('w')]) },
    }, policy)).toBe(false);
    expect(deferredIntentStillCurrent(before, { ...before, undoRedoNonce: 2 }, policy)).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(3);
  });

});
