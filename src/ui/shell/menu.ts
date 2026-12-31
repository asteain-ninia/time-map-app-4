// メニューバーの項目（FR-111）。ショートカットもここで宣言し、キー割り当て（`default-keymap.ts`）と
// ショートカット一覧はここから作る。

import { COMMAND_ID, type CommandId } from './commands';
import { MENU_TITLES, MENU_ITEM_LABELS } from './strings';
import type { Shortcut } from './shortcuts';
import { TOOL_KEY_COMMANDS } from './tools';

export const MENU_KEY = {
  File: 'file',
  Edit: 'edit',
  View: 'view',
  Tools: 'tools',
  Help: 'help',
} as const;

export type MenuKey = (typeof MENU_KEY)[keyof typeof MENU_KEY];

export interface MenuItemDef {
  readonly commandId: CommandId;
  readonly label: string;
  /** メニューに出すショートカット。 */
  readonly shortcut?: Shortcut;
  /** メニューには出さないが、同じコマンドが動く別名。 */
  readonly extraShortcuts?: readonly Shortcut[];
}

export interface MenuDef {
  readonly key: MenuKey;
  readonly title: string;
  readonly items: readonly MenuItemDef[];
}

function item(
  commandId: CommandId,
  shortcut?: Shortcut,
  extraShortcuts?: readonly Shortcut[],
): MenuItemDef {
  const base = { commandId, label: MENU_ITEM_LABELS[commandId] };
  if (shortcut === undefined) return base;
  if (extraShortcuts === undefined || extraShortcuts.length === 0) {
    return { ...base, shortcut };
  }
  return { ...base, shortcut, extraShortcuts };
}

export const STANDARD_MENUS: readonly MenuDef[] = [
  {
    key: MENU_KEY.File,
    title: MENU_TITLES.file,
    items: [
      item(COMMAND_ID.FileNew, { key: 'n', ctrlOrMeta: true }),
      item(COMMAND_ID.FileOpen, { key: 'o', ctrlOrMeta: true }),
      // バックアップから開く（V14 の手順 (a)）。打鍵は割り当てない（稀な操作）。
      item(COMMAND_ID.FileOpenBackup),
      item(COMMAND_ID.FileSave, { key: 's', ctrlOrMeta: true }),
      item(COMMAND_ID.FileSaveAs, { key: 's', ctrlOrMeta: true, shift: true }),
    ],
  },
  {
    key: MENU_KEY.Edit,
    title: MENU_TITLES.edit,
    items: [
      item(COMMAND_ID.EditUndo, { key: 'z', ctrlOrMeta: true }),
      // Ctrl+Shift+Z でもやり直せる。
      item(
        COMMAND_ID.EditRedo,
        { key: 'y', ctrlOrMeta: true },
        [{ key: 'z', ctrlOrMeta: true, shift: true }],
      ),
      item(COMMAND_ID.EditDelete, { key: 'Delete' }),
      // 現在時刻に歴史の錨が無いときだけ押せる。
      item(COMMAND_ID.EditCreateAnchorHere, { key: 'k', ctrlOrMeta: true }),
      item(COMMAND_ID.EditAnchorItems),
      // ダイアログやツールの作図中は、そちらが Escape を先に受ける。
      item(COMMAND_ID.EditDeselect, { key: 'Escape' }),
    ],
  },
  {
    key: MENU_KEY.View,
    title: MENU_TITLES.view,
    items: [
      item(COMMAND_ID.ViewToggleViewMode, { key: 'l', ctrlOrMeta: true }),
      item(COMMAND_ID.ViewFocusMenuBar, { key: 'F10' }),
      // 「+」の入力方法はキーボード配列で変わるため、Shift の有無と '=' / '+' の 4 通りを登録する。
      // US 配列は key='+' で Shift あり、JIS 配列は Shift なしの '=' が打てない。
      item(
        COMMAND_ID.ViewZoomIn,
        { key: '=', ctrlOrMeta: true },
        [
          { key: '=', ctrlOrMeta: true, shift: true },
          { key: '+', ctrlOrMeta: true },
          { key: '+', ctrlOrMeta: true, shift: true },
        ],
      ),
      item(COMMAND_ID.ViewZoomOut, { key: '-', ctrlOrMeta: true }),
      // Ctrl+0 は使えない。Electron の既定のメニューが先に取り、画面まで届かない。
      item(COMMAND_ID.ViewFitAll, { key: 'Home', ctrlOrMeta: true }),
      item(COMMAND_ID.ViewFitSelection, { key: 'f' }),
      item(COMMAND_ID.ViewToggleGrid, { key: 'g' }),
      // Shift+[ と Shift+] は、日本語配列でも US 配列でも `key` が `{`・`}` で届く。
      item(
        COMMAND_ID.ViewDepthDown,
        { key: '[', shift: true },
        [{ key: '{', shift: true }],
      ),
      item(
        COMMAND_ID.ViewDepthUp,
        { key: ']', shift: true },
        [{ key: '}', shift: true }],
      ),
      // US 配列では Shift+`,` が `<`、Shift+`.` が `>` で届くので、別名を登録する。
      item(COMMAND_ID.TimeStepBack1, { key: ',' }),
      item(COMMAND_ID.TimeStepForward1, { key: '.' }),
      item(
        COMMAND_ID.TimeStepBack10,
        { key: ',', shift: true },
        [{ key: '<', shift: true }],
      ),
      item(
        COMMAND_ID.TimeStepForward10,
        { key: '.', shift: true },
        [{ key: '>', shift: true }],
      ),
      item(COMMAND_ID.TimeStepBack100, { key: ',', ctrlOrMeta: true }),
      item(COMMAND_ID.TimeStepForward100, { key: '.', ctrlOrMeta: true }),
      item(COMMAND_ID.TimePrevAnchor, { key: '[' }),
      item(COMMAND_ID.TimeNextAnchor, { key: ']' }),
      item(COMMAND_ID.TimeFocusYear, { key: 'g', ctrlOrMeta: true }),
      item(COMMAND_ID.TimeTogglePlay, { key: ' ' }),
      item(COMMAND_ID.TimeBack, { key: 'ArrowLeft', alt: true }),
    ],
  },
  {
    key: MENU_KEY.Tools,
    title: MENU_TITLES.tools,
    items: [
      // ツールのショートカット。対応は `tools.ts` の `TOOL_KEY_COMMANDS`。
      ...TOOL_KEY_COMMANDS.map((c) => item(c.commandId, c.shortcut)),
      item(COMMAND_ID.ToolsSurvey, { key: 'u' }),
      item(COMMAND_ID.ToolsSettings),
      item(COMMAND_ID.ToolsSearch, { key: 'f', ctrlOrMeta: true }),
      item(COMMAND_ID.ToolsJump, { key: 'p', ctrlOrMeta: true }),
      // どこにフォーカスがあっても効く。
      item(COMMAND_ID.ListRename, { key: 'F2' }),
    ],
  },
  {
    key: MENU_KEY.Help,
    title: MENU_TITLES.help,
    items: [
      item(COMMAND_ID.HelpAbout),
      item(COMMAND_ID.HelpShortcuts),
      item(COMMAND_ID.HelpDiagnostics),
    ],
  },
];

export interface ShortcutListEntry {
  readonly commandId: CommandId;
  readonly label: string;
  readonly shortcut: Shortcut;
}

/** ショートカットのある項目を、メニューの順に並べたもの。 */
export function listShortcutEntries(): readonly ShortcutListEntry[] {
  const rows: ShortcutListEntry[] = [];
  for (const menu of STANDARD_MENUS) {
    for (const it of menu.items) {
      if (it.shortcut !== undefined) {
        rows.push({ commandId: it.commandId, label: it.label, shortcut: it.shortcut });
        // 別名も一覧に出す。
        for (const extra of it.extraShortcuts ?? []) {
          rows.push({ commandId: it.commandId, label: it.label, shortcut: extra });
        }
      }
    }
  }
  return rows;
}
