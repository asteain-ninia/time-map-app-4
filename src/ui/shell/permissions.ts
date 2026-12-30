// 閲覧モードで編集を制限する判定。ボタン・メニュー・ショートカット・右クリックは、すべてここの
// `canEdit` を使う。部品ごとに判定を書くと、制限の漏れが生じる。

import { EDIT_MODE, type EditMode } from '../state/session';
import { COMMAND_ID, type CommandId } from './commands';
import { TOOL_KEY_COMMANDS } from './tools';

/** 編集してよいモードか。 */
export function canEdit(mode: EditMode): boolean {
  return mode !== EDIT_MODE.View;
}

/**
 * 閲覧モードで止めるコマンド。
 *
 * 「設定」は入れない。設定は閲覧モードでも読めるので、開いた先のダイアログが `canEdit` を見て、
 * プロジェクト設定の変更だけを止める。
 */
const EDITING_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
  COMMAND_ID.EditDelete,
  // 選択を外すこと（`EditDeselect`）は、閲覧モードでもできるので入れない。
  COMMAND_ID.EditCreateAnchorHere,
  COMMAND_ID.EditAnchorItems,
  // ツールを選ぶことは編集の始まりなので止める。
  ...TOOL_KEY_COMMANDS.map((c) => c.commandId),
  COMMAND_ID.ListRename,
]);

export function isEditingCommand(id: CommandId): boolean {
  return EDITING_COMMANDS.has(id);
}

export interface EnabledInput {
  readonly runnable: boolean;
  readonly mode: EditMode;
}

export function resolveCommandEnabled(id: CommandId, input: EnabledInput): boolean {
  if (!input.runnable) return false;
  if (isEditingCommand(id) && !canEdit(input.mode)) return false;
  return true;
}

/**
 * 操作を断る理由が閲覧モードによるものか。ほかの理由と重なるときは、こちらを先に表示する。編集
 * ロックを解除すれば状況が変わるため。
 */
export function isViewOnlyRefusal(id: CommandId, mode: EditMode): boolean {
  return isEditingCommand(id) && !canEdit(mode);
}
