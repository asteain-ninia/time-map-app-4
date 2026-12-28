// E2E 専用の合成データ投入用の 4 つの関数は、実機の読み込み・新規作成と同じく状態行をクリアしてから
// 反映する（B223）。クリアしないと、反映時に破棄した入力途中の通知が前の文の後ろに続いてしまう。

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { timePointYear } from '../../domain/time/time-point';
import { E2E_HARNESS_BRIDGE_KEY } from '../../shell/ipc/e2e-harness';
import type { DomainRoot } from '../consistency-context';
import { StatusMessageStore } from '../shell/status-message';
import { createSessionStore } from '../state/store';
import { E2E_GLOBAL, type E2eHarnessActions } from './harness';
import { useAppE2eHarness } from './useAppE2eHarness';

afterEach(() => {
  delete (globalThis as Record<string, unknown>)[E2E_HARNESS_BRIDGE_KEY];
});

describe('合成データの投入口は状態行を消してから反映する（B223）', () => {
  it('投入口 4 つとも、前の文を残さない', () => {
    (globalThis as Record<string, unknown>)[E2E_HARNESS_BRIDGE_KEY] = { harness: true };
    const store = createSessionStore<DomainRoot>({
      initialDomain: { histories: [], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS },
      initial: { currentTime: timePointYear(1000) },
    });
    const statusMessages = new StatusMessageStore();
    renderHook(() => useAppE2eHarness(store, statusMessages));
    const actions = (globalThis as Record<string, unknown>)[
      E2E_GLOBAL
    ] as E2eHarnessActions;

    const loads: readonly (() => void)[] = [
      () => actions.loadSyntheticProject(3),
      () => actions.loadSyntheticAnchors(3),
      () => actions.loadSyntheticNested(2),
      () => actions.loadSyntheticAggregateMove(),
    ];
    for (const load of loads) {
      statusMessages.notice('前の文');
      act(load);
      expect(statusMessages.get()).toBeNull();
    }
  });
});
