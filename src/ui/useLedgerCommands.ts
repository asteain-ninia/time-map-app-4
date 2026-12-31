// 地物一覧の検索・移動・改名コマンドを登録する。
import { useEffect } from 'react';
import type { DomainRoot } from './consistency-context';
import type { createSessionStore } from './state/store';
import { LEDGER_COMMAND, type LedgerCommandStore } from './discovery/ledger-commands';
import type { LedgerFilterFocusStore } from './discovery/ledger-focus';
import { COMMAND_ID, type CommandRegistry, type CommandRefusal } from './shell/commands';
import { SIDEBAR_SECTION } from './shell/Sidebar';
import type { SidebarFocusStore } from './shell/sidebar-focus';

export function useLedgerCommands(
  registry: CommandRegistry,
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  sidebarFocusStore: SidebarFocusStore,
  ledgerFilterFocusStore: LedgerFilterFocusStore,
  ledgerCommandStore: LedgerCommandStore,
  reportViewOnlyRefusal: (reason: CommandRefusal) => void,
  setJumpOpen: (open: boolean) => void,
): void {
  // 「地物を検索」（Ctrl+F）は、地物一覧へ移り、絞り込みの欄にフォーカスを入れる。
  useEffect(() => {
    registry.register(COMMAND_ID.ToolsSearch, {
      run: () => {
        sidebarFocusStore.focus(SIDEBAR_SECTION.List);
        ledgerFilterFocusStore.focus();
      },
    });
    registry.register(COMMAND_ID.ToolsJump, { run: () => setJumpOpen(true) });
    // 一覧の改名を、キーボードとメニューから始める。一覧のその場の編集と同じ経路を通す。
    registry.register(COMMAND_ID.ListRename, {
      run: () => {
        ledgerCommandStore.send(LEDGER_COMMAND.Rename);
      },
      onRefused: reportViewOnlyRefusal,
      canRun: () => store.getState().activeFeature !== null,
    });
    return () => {
      registry.unregister(COMMAND_ID.ToolsSearch);
      registry.unregister(COMMAND_ID.ToolsJump);
      registry.unregister(COMMAND_ID.ListRename);
    };
  }, [registry, store, sidebarFocusStore, ledgerFilterFocusStore, ledgerCommandStore, reportViewOnlyRefusal, setJumpOpen]);
}
