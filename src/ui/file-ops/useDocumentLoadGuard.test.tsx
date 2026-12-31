import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { COMMAND_ID, CommandRegistry } from '../shell/commands';
import { StatusMessageStore } from '../shell/status-message';
import { APP_STRINGS } from '../shell/strings';
import { createSessionStore } from '../state/store';
import { buildEmptyProject } from './index';
import { useDocumentLoadGuard } from './useDocumentLoadGuard';

it('読み込みの中止で断りとドラッグ中止の控えを消し、画面を閉じると編集の制限を外す', async () => {
  const store = createSessionStore({ initialDomain: buildEmptyProject() });
  const registry = new CommandRegistry();
  const status = new StatusMessageStore();
  const loadStarted = { current: vi.fn() };
  const run = vi.fn();
  registry.register(COMMAND_ID.EditDelete, { run });
  const { result, unmount } = renderHook(() => useDocumentLoadGuard(store, registry, status, loadStarted));
  const { onLoadActivity, dragCancelledByLoadRef } = result.current;
  store.getState().setDocumentLoadActive(true);
  onLoadActivity(true);
  expect(loadStarted.current).toHaveBeenCalledOnce();
  dragCancelledByLoadRef.current = true;
  expect(registry.dispatch(COMMAND_ID.EditDelete)).toBe(false);
  await Promise.resolve();
  expect(status.get()?.text).toBe(APP_STRINGS.editRefusedDuringLoad);
  store.getState().setDocumentLoadActive(false);
  onLoadActivity(false);
  expect(status.get()).toBeNull();
  expect(dragCancelledByLoadRef.current).toBe(false);

  store.getState().setDocumentLoadActive(true);
  onLoadActivity(true);
  dragCancelledByLoadRef.current = true;
  act(() => {
    store.setState({ projectLoadNonce: 1, documentLoadActive: false });
    onLoadActivity(false);
  });
  expect(status.get()?.text).toContain(APP_STRINGS.dragCancelledByProject);
  expect(dragCancelledByLoadRef.current).toBe(false);
  expect(result.current.onLoadActivity).toBe(onLoadActivity);
  unmount();
  store.getState().setDocumentLoadActive(true);
  expect(registry.dispatch(COMMAND_ID.EditDelete)).toBe(true);
  expect(run).toHaveBeenCalledOnce();
});
