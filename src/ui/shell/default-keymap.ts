// 既定のキー割り当てを、メニューの定義から作る。

import type { CommandId } from './commands';
import { STANDARD_MENUS } from './menu';
import { buildKeymap, type Keymap, type Shortcut } from './shortcuts';

export function buildDefaultKeymap(): Keymap {
  const bindings: { shortcut: Shortcut; commandId: CommandId }[] = [];
  for (const menu of STANDARD_MENUS) {
    for (const item of menu.items) {
      if (item.shortcut !== undefined) {
        bindings.push({ shortcut: item.shortcut, commandId: item.commandId });
        // 別名のキー（やり直しの Ctrl+Shift+Z など）も同じコマンドに割り当てる。
        for (const extra of item.extraShortcuts ?? []) {
          bindings.push({ shortcut: extra, commandId: item.commandId });
        }
      }
    }
  }
  return buildKeymap(bindings);
}
