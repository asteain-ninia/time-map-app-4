// B599: 最初の案内を、キーボードだけで閉じられるか。実際の App で、Tab で焦点が届く順と、届いた後の Enter を確かめる。
//
// jsdom で言えるのは、DOM の並びでの順路と、途中で Tab を止める処理・焦点を戻す処理が無いことまで。
// 実際の窓で届くまでの回数（巻き取る器・隠れた部品で変わる）と、焦点の枠が見えるかは
// `e2e/b599-first-run-guide-keyboard.spec.ts` が確かめる。

import { cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import type { DomainProject } from '../domain/persistence/index';
import { DEFAULT_APP_PREFS } from '../shell/ipc/contract';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 最初の案内を表示する設定で App を描く。 */
function mountWithGuide(): Promise<AppBench> {
  return mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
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
    // 同じ部品に 2 回止まっていない（途中で Tab を止める処理・焦点を戻す処理が無い）。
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
    // 今回だけ閉じる。設定は変更しない。
    expect(app.store.getState().appSettings.showFirstRunGuide).toBe(true);
    // App を丸ごと描いて 40 回以上打鍵するので、ほかの検査と並んで回ると既定の 5 秒を超える。
  }, 30_000);
});
