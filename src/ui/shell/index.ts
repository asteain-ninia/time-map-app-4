// UI layer (U20 / shell): public barrel.
//
// The app layout shell, the mode/tool/toolbar/menu chrome, the operability
// infrastructure (draggable panel, tooltip, context menu, shortcuts), and the
// single edit-permission gate (教訓 5.13). Later units mount their content into
// the slots and register their commands.

// --- layout components ------------------------------------------------------
export { AppShell } from './AppShell';
export { SIDEBAR_SECTION } from './Sidebar';
export { formatTimestamp } from './status-format';

// --- commands / shortcuts / permissions -------------------------------------
export {
  COMMAND_ID,
  type CommandId,
  CommandRegistry,
} from './commands';
export {
  type Platform,
  detectPlatform,
  formatShortcut,
} from './shortcuts';
export {
  canEdit,
  isEditingCommand,
} from './permissions';

// --- menu / tools / strings -------------------------------------------------
export { listShortcutEntries } from './menu';
export { ALL_TOOLS, TOOL_KEY_COMMANDS } from './tools';
export * from './strings';
