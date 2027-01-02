// 編集ロックとツールの読み書き用インターフェース。モードはストアがツールから決める（`tools.ts` の
// `modeForTool`）。

import { useCallback } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { SessionStore } from '../state/store';
import { EDIT_MODE, type ToolId } from '../state/session';
import { canEdit } from './permissions';
import { isSelectTool } from './tools';

export interface ShellBinding {
  readonly activeTool: ToolId | null;
  /** 鍵が閉じているか（＝読むだけ）。`mode === View` と同値。 */
  readonly locked: boolean;
  readonly editable: boolean;
  readonly selectTool: (tool: ToolId | null) => void;
  /** 「選択」道具を構えているか（道具を外した状態も「選択」とみなす）。 */
  readonly isSelectToolActive: boolean;
}

interface LockGuard {
  readonly onChanged: () => void;
  /** ツールの承認後も下書きを保ち、右の欄だけに確認する。承認時に両方を破棄する。 */
  readonly askBeforeClose?: (proceed: () => boolean, validate: () => boolean) => void;
}

/** モードを変える前に、下書きの確認をする。 */
export function setShellLocked<S>(store: StoreApi<SessionStore<S>>, locked: boolean, guard?: LockGuard): void {
  const before = store.getState();
  if (!locked) {
    if (before.mode === EDIT_MODE.View) before.setMode(EDIT_MODE.Edit);
    return;
  }
  if (before.mode === EDIT_MODE.View) return;
  // 取りやめになる場合は、右の欄に「読むだけ」の状態を一度も渡さない。
  before.runAfterDraftSettled((_description, discardApproved) => {
    // 確認を待つ間に文書が切り替わったときだけ拒否する。記録や年が変わっただけなら、そのまま
    // ロックする。
    const validate = (): boolean => {
      if (before.projectLoadNonce === store.getState().projectLoadNonce) return true;
      guard?.onChanged();
      return false;
    };
    if (!validate()) return;
    const close = (): boolean => {
      if (!validate()) return false;
      discardApproved?.();
      store.getState().setMode(EDIT_MODE.View);
      return true;
    };
    // 確認が2つ要る場合、2枚目を断っても道具・右欄の入力が揃って残る。
    if (guard?.askBeforeClose !== undefined) guard.askBeforeClose(close, validate);
    else close();
  }, false, 'lock', guard !== undefined);
}

export function useShell<S>(store: StoreApi<SessionStore<S>>): ShellBinding {
  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);

  const selectTool = useCallback(
    (tool: ToolId | null) => {
      // 「選択」は `edit.select` のまま入れる。Escape で外れたときの `null` も「選択」を意味し、
      // {@link isSelectTool} が見分ける。
      store.getState().setActiveTool(tool, undefined, tool === null ? 'toolbar' : undefined);
    },
    [store],
  );

  return {
    activeTool,
    locked: mode === EDIT_MODE.View,
    editable: canEdit(mode),
    selectTool,
    isSelectToolActive: isSelectTool(activeTool),
  };
}
