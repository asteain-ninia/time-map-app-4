// ショートカットを window で受けて実行する。
//
// 文字の欄にフォーカスがあるときは、保存などの決めたコマンドだけを通す。文字の欄の Ctrl+Z・Ctrl+Y
// は、その欄の入力を戻す（`text-history.ts`）。

import { useEffect } from 'react';

import { COMMAND_ID, type CommandId, type CommandRegistry } from './commands';
import type { EditMode } from '../state/session';
import {
  blocksGlobalShortcuts,
  consumesSpaceNatively,
  editableTargetFromEvent,
  isEditableTarget,
  isShortcutBlockingSlider,
} from './focus-guard';
import { isImeComposingKey } from '../ime-composition';
import { attachTextHistory, hasTextHistory, isComposingIn, stepTextHistory, textFieldOf } from './text-history';
import type { ToolKeyStroke } from './tool-keys';
import { MAP_FOCUS_ONLY_COMMANDS, focusIsOnMap, refusesKeyRepeat } from './map-focus-scope';
import {
  DISPATCH_RESULT,
  dispatchChord,
  keyChordFromEvent,
  type Keymap,
} from './shortcuts';

export interface UseShortcutsOptions {
  readonly keymap: Keymap;
  readonly registry: CommandRegistry;
  readonly mode: EditMode;
  /** 真の間は止める（ダイアログなどがキーボードを使っている）。 */
  readonly suspended?: boolean;
  /** 止めている間でも通すコマンド。止める理由を知っている呼び出し側が決める。 */
  readonly alwaysAllowed?: ReadonlySet<CommandId>;
  /**
   * 未確定の入力が無い欄でも通さないコマンド。ツールが戻す点を持っている間に Ctrl+Z が通ると、
   * 別の操作が取り消される。保存には効かない。
   */
  readonly editablePassthroughBlocked?: ReadonlySet<CommandId>;
  /** 止めている間に押したショートカットを伝える口。実行はしない。 */
  readonly onSuspendedRefusal?: (id: CommandId, stroke: ToolKeyStroke) => void;
  /**
   * スライダーが無効化したショートカットを通知するコールバック。ほかの理由
   * （{@link UseShortcutsOptions.onSuspendedRefusal}）があれば、そちらを優先する。
   */
  readonly onSliderRefusal?: (id: CommandId, stroke: ToolKeyStroke) => void;
}

/** 文字の入力中でも通すコマンド。文字の編集に使うキーと重ならないものだけを入れる。 */
const EDITABLE_PASSTHROUGH: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.FileSave,
  COMMAND_ID.FileSaveAs,
  // F10 は文字を打たないキーで、文字の欄の編集とは重ならない。
  COMMAND_ID.ViewFocusMenuBar,
  // Ctrl+L（編集ロックの切り替え）も文字入力と重ならない（B1560）。欄で止めると無言で
  // 何も起きない。通した先はボタン・メニューと同じコマンドで、入力が汚れていれば
  // 捨てる確認を通る。
  COMMAND_ID.ViewToggleViewMode,
]);

/**
 * 未確定の入力が無い欄（`data-pristine="true"`）でだけ通すコマンド。入力があるときに通すと、
 * 文字の取り消しのつもりで地物の編集が取り消される。
 */
const PRISTINE_EDITABLE_PASSTHROUGH: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
  // 年の欄で Enter を押した後、フォーカスが残ったまま Ctrl+K を押せるようにする。
  COMMAND_ID.EditCreateAnchorHere,
]);

export function useShortcuts(options: UseShortcutsOptions): void {
  const { keymap, registry, mode, suspended = false } = options;
  const alwaysAllowed = options.alwaysAllowed;
  const editablePassthroughBlocked = options.editablePassthroughBlocked;
  const onSuspendedRefusal = options.onSuspendedRefusal;
  const onSliderRefusal = options.onSliderRefusal;

  // 文字の履歴は画面全体で 1 つだけ付ける。このフックを 2 か所で使うと、二重に積まれる。
  useEffect(() => attachTextHistory(document), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const chord = keyChordFromEvent(e);
      // ショートカットを止めた理由を表示する。止めていなくても効かないキー、押しっぱなしの繰り
      // 返し、ほかの部品が処理したキー（preventDefault 済み）には表示しない。
      const explainRefusal = (id: CommandId): void => {
        if (MAP_FOCUS_ONLY_COMMANDS.has(id) && !focusIsOnMap(e.target)) return;
        if (e.defaultPrevented) return;
        if (e.repeat) return;
        // 実行はしない。理由だけを呼び出し側へ渡す。
        if (suspended) onSuspendedRefusal?.(id, e);
        else onSliderRefusal?.(id, e);
      };
      // 文字の欄にフォーカスがある。
      const editableTarget = editableTargetFromEvent(e);
      // スペースは、押されるボタンに譲る。通すと、1 回で 2 つ動く。
      if (e.key === ' ' && consumesSpaceNatively(editableTarget)) return;
      // スライダーからは Escape で抜ける。抜けないと、キーが全部そこで止まる。選択を外すのはその次。
      if (
        e.key === 'Escape' &&
        editableTarget?.tagName === 'INPUT' &&
        editableTarget.inputType?.toLowerCase() === 'range' &&
        !isEditableTarget(editableTarget)
      ) {
        if (e.target instanceof HTMLElement) e.target.blur();
        e.preventDefault();
        return;
      }
      // 文字の欄と、キーを自分で使うスライダーでは止める。
      if (blocksGlobalShortcuts(editableTarget)) {
        const id = keymap.resolve(chord);
        // 文字の欄の Ctrl+Z・Ctrl+Y は、戻し切った後も地図の側へ渡さない。
        const historyField =
          id === COMMAND_ID.EditUndo || id === COMMAND_ID.EditRedo ? textFieldOf(e.target) : null;
        if (historyField !== null) {
          if (isImeComposingKey(e, isComposingIn(historyField))) return;
          if (stepTextHistory(historyField, id === COMMAND_ID.EditUndo ? 'undo' : 'redo')) {
            e.preventDefault();
            return;
          }
        }
        const allowed =
          id !== undefined &&
          (EDITABLE_PASSTHROUGH.has(id) ||
            (editableTarget?.pristine === true &&
              (historyField === null || !hasTextHistory(historyField)) &&
              PRISTINE_EDITABLE_PASSTHROUGH.has(id) &&
              editablePassthroughBlocked?.has(id) !== true));
        if (!allowed) {
          // スライダーは自身で使わないキーを止めるので、理由を表示する。入力欄では表示しないが、
          // 戻す文字の無い Ctrl+Z・Ctrl+Y は、ダイアログなどが止めている間なら理由を表示する。
          if (id !== undefined && (isShortcutBlockingSlider(editableTarget) || (historyField !== null && suspended))) {
            explainRefusal(id);
          }
          return;
        }
        if (suspended && alwaysAllowed?.has(id) !== true) {
          // 保存のように入力欄でも通すコマンドが、外側の都合で止められている場合。
          if (id !== undefined && (isShortcutBlockingSlider(editableTarget) || historyField !== null)) explainRefusal(id);
          return;
        }
        const composingField = textFieldOf(e.target);
        // 変換中の F10 は、半角英数への変換に使うキー。
        if (id === COMMAND_ID.ViewFocusMenuBar && isImeComposingKey(e, composingField !== null && isComposingIn(composingField))) return;
        if (e.repeat && id !== undefined && refusesKeyRepeat(id, suspended)) {
          e.preventDefault();
          return;
        }
        const passResult = dispatchChord(chord, keymap, registry, mode);
        if (passResult !== DISPATCH_RESULT.Unbound) e.preventDefault();
        return;
      }

      if (suspended) {
        // 通すコマンド以外は preventDefault もしない。すると、ツールの Escape や Ctrl+Z
        // が動かなくなる。
        const id = keymap.resolve(chord);
        if (id === undefined) return;
        if (alwaysAllowed?.has(id) === true) {
          // ツールの点を戻し切った後の、Ctrl+Z の繰り返しを止める（`map-focus-scope.ts`）。
          if (e.repeat && refusesKeyRepeat(id, true)) {
            e.preventDefault();
            return;
          }
          const allowedResult = dispatchChord(chord, keymap, registry, mode);
          if (allowedResult !== DISPATCH_RESULT.Unbound) e.preventDefault();
          return;
        }
        explainRefusal(id);
        return;
      }

      // 地図にフォーカスがあるときだけ効くコマンドと、押しっぱなしで繰り返さないコマンド。
      const scopedId = keymap.resolve(chord);
      if (scopedId !== undefined) {
        if (MAP_FOCUS_ONLY_COMMANDS.has(scopedId) && !focusIsOnMap(e.target)) return;
        if (e.repeat && refusesKeyRepeat(scopedId, false)) {
          e.preventDefault();
          return;
        }
      }

      const result = dispatchChord(chord, keymap, registry, mode);
      // 実行できなかったショートカットも、ブラウザへは渡さない。
      if (result !== DISPATCH_RESULT.Unbound) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [keymap, registry, mode, suspended, alwaysAllowed, editablePassthroughBlocked, onSuspendedRefusal, onSliderRefusal]);
}
