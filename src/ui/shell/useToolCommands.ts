import { useEffect } from 'react';
import type { DomainRoot } from '../consistency-context';
import type { createSessionStore } from '../state/store';
import { COMMAND_ID, type CommandRefusal, type CommandRegistry } from './commands';
import { TOOL_KEY_COMMANDS } from './tools';

export function useToolCommands(
  registry: CommandRegistry,
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  reportViewOnlyRefusal: (reason: CommandRefusal) => void,
): void {
  useEffect(() => {
    for (const c of TOOL_KEY_COMMANDS) {
      registry.register(c.commandId, {
        run: () => {
          const s = store.getState();
          // 同じキーで作成中の形を破棄しない。
          if (s.activeTool === c.tool) return;
          s.setActiveTool(c.tool);
        },
        onRefused: reportViewOnlyRefusal,
      });
    }
    return () => {
      for (const c of TOOL_KEY_COMMANDS) registry.unregister(c.commandId);
    };
  }, [registry, store, reportViewOnlyRefusal]);

  useEffect(() => {
    registry.register(COMMAND_ID.ToolsSurvey, {
      run: () => {
        const s = store.getState();
        if (s.survey.active) s.surveyDisable();
        // 測量を始めるとツールが外れる。描きかけや入力があれば先に聞く。
        else s.runAfterDraftSettled(() => store.getState().surveyEnable(), false, 'action');
      },
    });
    return () => registry.unregister(COMMAND_ID.ToolsSurvey);
  }, [registry, store]);
}
