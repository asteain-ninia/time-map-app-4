import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_APP_PREFS } from '../shell/ipc/contract';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => {
  vi.restoreAllMocks();
});

function mountWithGuide(): Promise<AppBench> {
  return mountApp(
    latestStore,
    buildEmptyProject(),
    (bench) => {
      Object.assign(bench.api, { readAppPrefs: async () => ({ ...DEFAULT_APP_PREFS, showFirstRunGuide: true }) });
    },
  );
}

const nameOf = (el: Element | null): string =>
  el === null ? '(なし)' : (el.getAttribute('data-testid') ?? `${el.tagName.toLowerCase()}:${el.getAttribute('aria-label') ?? el.textContent ?? ''}`);

type User = ReturnType<typeof userEvent.setup>;

/**
 * Tab を押し続け、フォーカスが `testId` に届くまでに通った部品の名前を返す。届かなければ、通った順を添えて
 * テストを失敗させる。
 */
async function tabUntil(user: User, testId: string, limit: number): Promise<readonly string[]> {
  const seen: string[] = [];
  for (let i = 0; i < limit; i += 1) {
    await user.tab();
    const now = nameOf(document.activeElement);
    seen.push(now);
    if (now === testId) return seen;
  }
  throw new Error(`Tab を ${String(limit)} 回押しても ${testId} に届かない: ${seen.join(' → ')}`);
}

describe('B599: 最初の案内はキーボードだけで閉じられる', () => {
  it('Tab で［今後表示しない］に届き、次の Tab で［閉じる］に届く。Enter で閉じる', async () => {
    const app = await mountWithGuide();
    expect(app.has('first-run-guide')).toBe(true);

    // 打鍵のあいだの待ちは要らない（40 回以上押すので、待つと遅い）。
    const user = userEvent.setup({ delay: null });
    const path = await tabUntil(user, 'first-run-guide-dismiss', 300);
    expect(new Set(path).size, path.join(' → ')).toBe(path.length);
    // 案内は画面の最前面にあり、DOM の最後に並ぶため、ほかの部品をすべて通った後にフォーカスが届く。その前の順番は、
    // メニュー → 右上の部品 → 編集ロック → オプションバー → 地図の右下 → 右サイドバー → 時間軸。
    expect(path.indexOf('menu-file')).toBe(0);
    for (const before of ['mode-view', 'map-fit-all', 'sidebar-tab-properties', 'rail-jump']) {
      expect(path, before).toContain(before);
    }

    await user.tab();
    expect(nameOf(document.activeElement)).toBe('first-run-guide-close');
    await user.keyboard('{Enter}');
    await app.flush();
    expect(app.has('first-run-guide')).toBe(false);
    expect(app.store.getState().appSettings.showFirstRunGuide).toBe(true);
  });
});
