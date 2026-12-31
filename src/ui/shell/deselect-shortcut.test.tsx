// Escape（選択を解除）の打鍵の割り当てと、共通の割り振り（useShortcuts）での扱い。
//
//   1. 既定の打鍵表は Escape を edit.deselect に割り当てる（STANDARD_MENUS が唯一の元）。
//   2. 描きかけや画面が打鍵を持っている間（suspended）は届かない。そちらの Escape が先に効く。
//   3. 閲覧モードでも届く（裁定 N-4(A)）。ほかの編集の打鍵は止まる。
//
// 1 回で何を外すかの順番は escape-ladder.test.ts と、アプリ全体を動かす検査（app-*.test.tsx）が見る。

/// <reference types="@testing-library/jest-dom" />

import { fireEvent, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CommandRegistry, COMMAND_ID, type CommandId } from './commands';
import { buildDefaultKeymap } from './default-keymap';
import { useShortcuts } from './useShortcuts';
import { EDIT_MODE, type EditMode } from '../state/session';

/** `id` に何もしない処理を登録して共通の割り振りを動かし、その処理を返す（呼ばれたかを見る）。 */
function dispatchWith(id: CommandId, mode: EditMode, suspended = false): ReturnType<typeof vi.fn> {
  const registry = new CommandRegistry();
  const run = vi.fn();
  registry.register(id, { run });
  renderHook(() => useShortcuts({ keymap: buildDefaultKeymap(), registry, mode, suspended }));
  return run;
}

describe('HB5-4 選択解除 — Escape binding + priority', () => {
  it('the default keymap binds Escape → edit.deselect', () => {
    const keymap = buildDefaultKeymap();
    const commandId = keymap.resolve({
      key: 'Escape',
      ctrlOrMeta: false,
      shift: false,
      alt: false,
    });
    expect(commandId).toBe(COMMAND_ID.EditDeselect);
  });

  it('Escape does NOTHING while suspended — a draft / modal keeps priority', () => {
    const run = dispatchWith(COMMAND_ID.EditDeselect, EDIT_MODE.Edit, true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(run).not.toHaveBeenCalled();
  });

  it('読むだけでも Escape で選択が外れる（裁定 N-4(A)）', () => {
    // 読むだけでも選べるので、選んだものを外す手が無いと行き止まりになる。通すのは選択解除だけで、ほかの編集は
    // 止まったまま（`permissions.ts` の `EDITING_COMMANDS`）。
    const run = dispatchWith(COMMAND_ID.EditDeselect, EDIT_MODE.View);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('読むだけでも、選択解除**以外**の編集の打鍵は止まったまま（K-6）', () => {
    const run = dispatchWith(COMMAND_ID.EditDelete, EDIT_MODE.View);
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(run).not.toHaveBeenCalled();
  });
});
