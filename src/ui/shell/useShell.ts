// UI layer (U20 / shell): the store-binding hook for the shell chrome.
//
// **増分 5b でモードの 3 ボタンが鍵 1 個＋道具 1 段になった**（裁定 1）。この hook が
// 見せる軸は 2 本だけである:
//
//   - **鍵**（`locked`）: 読むだけ ⇄ 直せる。K-6 の唯一の判定点で、実体は
//     `store.mode === View` かどうかである（`mode` という値そのものは残す ――
//     `canEdit` / `resolveCommandEnabled` / `app-mode` の観測が全部そこを読む）。
//   - **道具**（`activeTool`）: 常に 1 つ。既定は「選択」＝ 何も構えていない状態。
//
// **内部の `mode` は導出値である**（設計書 §D.1 / `tools.ts` の `modeForTool`）:
//
//     mode = 鍵が閉じている ? 'view' : （面／線／点の道具）? 'add' : 'edit'
//
// 導出そのものはストア（`setActiveTool`）が持つ。道具を構える経路はツールバーだけでは
// ないので、UI 側で `setMode` を並べて呼ぶ形にすると必ずどこかで忘れる（教訓 5.6）。
//
// The shell holds NO map-draw state in React (技術方針 2.3).

import { useCallback } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { SessionStore } from '../state/store';
import { EDIT_MODE, type EditMode, type ToolId } from '../state/session';
import { deferredIntentStillCurrent } from './deferred-intent';
import { canEdit } from './permissions';
import { isSelectTool } from './tools';

export interface ShellBinding {
  /** 導出された内部モード（`view` / `add` / `edit`）。観測と権限判定はここを読む。 */
  readonly mode: EditMode;
  readonly activeTool: ToolId | null;
  /** 鍵が閉じているか（＝読むだけ）。`mode === View` と同値。 */
  readonly locked: boolean;
  /** True iff editing is permitted in the current mode (教訓 5.13). */
  readonly editable: boolean;
  /**
   * 鍵の開け閉め（設計書 §C.1 の 4）。閉めると `mode` は `view` になり、10 の変更経路が
   * 同時に止まる（K-6）。**選択は捨てない**（裁定 N-4: 読むだけでも選べる・読める・
   * 直せない）。開けたときは「選択」道具に戻す（設計書 §D.2）。
   */
  readonly setLocked: (locked: boolean) => void;
  /** Select / deselect a tool; the store derives `mode` from it (設計書 §D.1). */
  readonly selectTool: (tool: ToolId | null) => void;
  /** 「選択」道具を構えているか（道具を外した状態も「選択」とみなす）。 */
  readonly isSelectToolActive: boolean;
}

interface LockGuard {
  /** 開いている右欄の確認などで断るとき、その理由を知らせる。 */
  readonly refusesClose: () => boolean;
  readonly onChanged: () => void;
  /** 道具の返事を待つ間に、承認する下書きが別のものに替わっていないか。 */
  readonly isCurrent?: () => boolean;
  /** 道具の承認後も下書きを保ち、右の欄だけに聞く。承認時に両方を捨てる。 */
  readonly askBeforeClose?: (proceed: () => boolean, validate: () => boolean) => void;
}

/** Both the lock button and the view command must ask before changing mode. */
export function setShellLocked<S>(store: StoreApi<SessionStore<S>>, locked: boolean, guard?: LockGuard): void {
  const before = store.getState();
  if (!locked) {
    if (before.mode === EDIT_MODE.View) before.setMode(EDIT_MODE.Edit);
    return;
  }
  if (before.mode === EDIT_MODE.View || guard?.refusesClose()) return;
  // 取りやめになる場合は、右の欄に「読むだけ」の状態を一度も渡さない。
  before.runAfterDraftSettled((_description, discardApproved) => {
    // 道具の返事を待つ間に別の板が開いた場合も、確認を上書きせず、道具もまだ捨てない。
    if (guard?.refusesClose()) return;
    const validate = (): boolean => {
      if (deferredIntentStillCurrent(before, store.getState(), { kind: 'lock' }) &&
        (guard?.isCurrent?.() ?? true)) return true;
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
  const setLocked = useCallback((locked: boolean) => setShellLocked(store, locked), [store]);

  const selectTool = useCallback(
    (tool: ToolId | null) => {
      // 「選択」も **押したとおりの値**（`edit.select`）で入れる。
      //
      // 一度は「選ぶ ＝ 道具を外した状態（`null`）」へ寄せたが、それだと
      // **`app-active-tool` の観測が空になる** ―― 利用者は道具を押したのに、
      // 観測の上では「何も構えていない」ことになる。逆に道具の取り消し（Escape）が
      // 戻ってくる先は `null` のままなので、**`null` と `edit.select` はどちらも
      // 「選択」を意味する**。押されて見えるかどうかは {@link isSelectTool} が
      // 1 か所で判定するので、画面が 2 通りに割れることはない。
      store.getState().setActiveTool(tool, undefined, tool === null ? 'toolbar' : undefined);
    },
    [store],
  );

  return {
    mode,
    activeTool,
    locked: mode === EDIT_MODE.View,
    editable: canEdit(mode),
    setLocked,
    selectTool,
    isSelectToolActive: isSelectTool(activeTool),
  };
}
