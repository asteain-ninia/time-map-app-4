import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { buildEmptyProject } from '../file-ops/save-context';
import { EDIT_MODE } from '../state/session';
import { createSessionStore } from '../state/store';
import { COMMAND_ID, COMMAND_REFUSAL, CommandRegistry, type CommandRefusal } from './commands';
import { TOOL_ID, TOOL_KEY_COMMANDS } from './tools';
import { useToolCommands } from './useToolCommands';

it('ツールを選ぶキーと測量のキーを順に登録し、通知の変更で測量は登録し直さず、閉じると全て外す', () => {
  const registry = new CommandRegistry();
  const register = vi.spyOn(registry, 'register');
  const store = createSessionStore({ initialDomain: buildEmptyProject(), initial: { mode: EDIT_MODE.Edit } });
  const { rerender, unmount } = renderHook(
    (report: (reason: CommandRefusal) => void) => useToolCommands(registry, store, report),
    { initialProps: vi.fn() },
  );
  const tools = TOOL_KEY_COMMANDS.map((c) => c.commandId);
  const all = [...tools, COMMAND_ID.ToolsSurvey];
  expect(register.mock.calls.map(([id]) => id)).toEqual(all);
  expect(registry.dispatch(COMMAND_ID.ToolsAddPoint)).toBe(true);
  expect(store.getState().activeTool).toBe(TOOL_ID.AddPoint);
  const state = store.getState();
  registry.dispatch(COMMAND_ID.ToolsAddPoint);
  expect(store.getState()).toBe(state);

  register.mockClear();
  const report = vi.fn();
  rerender(report);
  expect(register.mock.calls.map(([id]) => id)).toEqual(tools);
  registry.reportRefusal(COMMAND_ID.ToolsAddLine, COMMAND_REFUSAL.ViewOnly);
  expect(report).toHaveBeenCalledWith(COMMAND_REFUSAL.ViewOnly);
  registry.dispatch(COMMAND_ID.ToolsSurvey);
  expect(store.getState().survey.active).toBe(true);
  registry.dispatch(COMMAND_ID.ToolsSurvey);
  expect(store.getState().survey.active).toBe(false);
  unmount();
  for (const id of all) expect(registry.isRunnable(id)).toBe(false);
});
