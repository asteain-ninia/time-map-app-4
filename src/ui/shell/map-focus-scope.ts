// 地図にフォーカスがあるときだけ効くショートカットと、押しっぱなしで繰り返さないショートカット。
//
// 地図はフォーカスを持たない（押すと `body` へ移る）ので、次のどれかを「地図に
// フォーカスがある」とみなす。
//   - どこにもフォーカスが無い（`body` / `html`）
//   - 地図の区画（`.map-area`）の中
//   - ツールバー（`.toolbar`）の中（「測る」を押した直後に `U` で終えられるように）
//
// メニューから選んだときは、フォーカスの場所に関わらず効く。

import { COMMAND_ID, type CommandId } from './commands';
import { TOOL_KEY_COMMANDS } from './tools';

/** 地図に焦点があるとき（上の「効く」）だけ打鍵で効くコマンド。 */
export const MAP_FOCUS_ONLY_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.ToolsSurvey,
  // ツールの単一キー。`Shift+F`（面）はどこでも効くので入らない。
  ...TOOL_KEY_COMMANDS.filter((c) => c.mapFocusOnly).map((c) => c.commandId),
]);

/** キーの長押しで繰り返さないコマンド。切り替えのコマンドは、繰り返すと最終的な状態が定まらない。 */
export const NO_REPEAT_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  // ダイアログを閉じた Escape の繰り返しで、選択やツールまで解除されないようにする。ツール側の
  // 処理は `useToolKeydown.ts` が止める。
  COMMAND_ID.EditDeselect,
  COMMAND_ID.ToolsSurvey,
  // 閲覧のみと編集可能の切り替え（Ctrl+L）。
  COMMAND_ID.ViewToggleViewMode,
  // グリッドの表示の切り替え（G）。
  COMMAND_ID.ViewToggleGrid,
  // 再生と一時停止の切り替え（Space）。
  COMMAND_ID.TimeTogglePlay,
  // 繰り返しは「すでに歴史の錨があります」と断られ、作成した結果の文を消してしまう。
  COMMAND_ID.EditCreateAnchorHere,
  // 保存の繰り返しは「変更はありません」と断られ、保存した結果の文を消してしまう。
  COMMAND_ID.FileSave,
  COMMAND_ID.FileSaveAs,
  // F10 で元の場所へ戻った直後の繰り返しで、またメニューバーへ移らないようにする。
  COMMAND_ID.ViewFocusMenuBar,
  // 作図中の内容を捨てる確認が出た後に、繰り返しが届かないようにする。
  ...TOOL_KEY_COMMANDS.filter((c) => c.mapFocusOnly).map((c) => c.commandId),
]);

/**
 * ツールがキーボード操作を受け付けている間だけ、繰り返さないコマンド。ツールの点をすべて戻した後の
 * Ctrl+Z の繰り返しで、確定済みの編集まで取り消さないようにする。通常の Ctrl+Z は繰り返す。
 */
const NO_REPEAT_WHILE_SUSPENDED_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
]);

/** 押しっぱなしのキーを無視するか。`suspended` は、ツールなどがショートカットを止めている間。 */
export function refusesKeyRepeat(id: CommandId, suspended: boolean): boolean {
  return NO_REPEAT_COMMANDS.has(id) || (suspended && NO_REPEAT_WHILE_SUSPENDED_COMMANDS.has(id));
}

/** 地図の区画と、道具のレール（上の説明）。 */
const MAP_FOCUS_SCOPE_SELECTOR = '.map-area, .toolbar';

/** 地図にフォーカスがあるとみなすか。 */
export function focusIsOnMap(target: EventTarget | null): boolean {
  if (target === null) return true;
  if (typeof Element === 'undefined' || !(target instanceof Element)) return true;
  const doc = target.ownerDocument;
  if (target === doc.body || target === doc.documentElement) return true;
  return target.closest(MAP_FOCUS_SCOPE_SELECTOR) !== null;
}
