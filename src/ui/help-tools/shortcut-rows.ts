// ショートカット一覧の行を組む。1 つの操作を 1 行にし、キーの無いツールも行にする（B593）。

import {
  ALL_TOOLS,
  TOOL_KEY_COMMANDS,
  TOOL_LABELS,
  formatShortcut,
  listShortcutEntries,
  type Platform,
} from '../shell/index';

export interface ShortcutRow {
  /** コマンドの id。キーの無いツールではツールの id。 */
  readonly id: string;
  readonly label: string;
  /** 画面に出すキー。空なら、キーの無いツール。 */
  readonly keys: readonly string[];
}

/** ツールバーの名前から、先頭の印を除く（ほかの行は印を付けない）。 */
function toolName(tool: string): string {
  const label = TOOL_LABELS[tool as keyof typeof TOOL_LABELS] ?? tool;
  return label.slice(label.indexOf(' ') + 1);
}

/** ツールバーでこのツールのすぐ後ろに並ぶ、キーの無いツールの行。 */
function keylessRowsAfter(commandId: string): readonly ShortcutRow[] {
  const at = TOOL_KEY_COMMANDS.find((c) => c.commandId === commandId);
  if (at === undefined) return [];
  const rows: ShortcutRow[] = [];
  for (const tool of ALL_TOOLS.slice(ALL_TOOLS.indexOf(at.tool) + 1)) {
    if (TOOL_KEY_COMMANDS.some((c) => c.tool === tool)) break;
    rows.push({ id: tool, label: toolName(tool), keys: [] });
  }
  return rows;
}

/**
 * 並びはメニューの順。同じ表示になるキーは 1 つだけ出す（N-35）。拡大は、US 配列と JIS 配列の
 * 両方で Ctrl++ を受けるために `=` と `+` × Shift の有無の 4 通りを登録しているが、表示では `=` も
 * `+` も「+」になる。減らすのは表示だけで、登録しているキーは減らさない。
 */
export function shortcutRows(platform: Platform): readonly ShortcutRow[] {
  const keysById = new Map<string, { readonly label: string; readonly keys: Set<string> }>();
  for (const { commandId, label, shortcut } of listShortcutEntries()) {
    const row = keysById.get(commandId) ?? { label, keys: new Set<string>() };
    row.keys.add(formatShortcut(shortcut, platform));
    keysById.set(commandId, row);
  }
  return [...keysById].flatMap(([id, { label, keys }]) => [
    { id, label, keys: [...keys] },
    ...keylessRowsAfter(id),
  ]);
}
