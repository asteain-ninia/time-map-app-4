// U20 / shell — 表示 → 全体表示 (view.fitAll) の導線契約.
//
// 「全地物が収まる全体表示へ一発で戻る」コマンドを、メニュー・キーマップ・
// ショートカット一覧の SINGLE SOURCE (STANDARD_MENUS) 経由で結線する契約を固定する。
// 打鍵（Ctrl+Home）は menu.test.ts が、ほかの打鍵と重ならないことは shortcuts.test.ts が見る。

import { describe, expect, it } from 'vitest';

import { COMMAND_ID } from './commands';
import { listShortcutEntries, MENU_KEY, STANDARD_MENUS } from './menu';
import { isEditingCommand } from './permissions';

describe('view.fitAll (全体表示) の導線', () => {
  it('sits in the 表示 menu', () => {
    const view = STANDARD_MENUS.find((m) => m.key === MENU_KEY.View);
    expect(view).toBeDefined();
    expect(view!.items.map((i) => i.commandId)).toContain(COMMAND_ID.ViewFitAll);
  });

  it('appears in the ショートカット一覧 (HB-9) rows', () => {
    const rows = listShortcutEntries();
    expect(rows.map((r) => r.commandId)).toContain(COMMAND_ID.ViewFitAll);
  });

  it('is a VIEW-axis command: stays enabled in 表示専用モード', () => {
    // 表示系コマンドは編集権限ゲートの対象外 (permissions.ts).
    expect(isEditingCommand(COMMAND_ID.ViewFitAll)).toBe(false);
  });
});
