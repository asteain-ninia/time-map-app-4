// B473: ダイアログが応答を待っている間に窓を閉じようとして断られたら、理由を表示する。App の配線で
// 確認する。
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../domain/persistence';
import type { TimeMapApi } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { BASEMAP_ASPECT_STRINGS, CLOSE_REFUSED_STRINGS } from './file-ops/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[], close: null as null | (() => Promise<boolean>) }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 300×200（3:2）の PNG の先頭（寸法の判定が読む所まで）。 */
function png3to2(): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.set([0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  b.set([0, 0, 0x01, 0x2c], 16);
  b.set([0, 0, 0, 0xc8], 20);
  return b;
}

async function mount(api: Partial<TimeMapApi>): Promise<AppBench> {
  return mountApp(
    () => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    buildEmptyProject(),
    (bench) => {
      Object.assign(bench.api, {
        ...api,
        onCloseRequest: (run: () => Promise<boolean>) => {
          harness.close = run;
          return () => {};
        },
      });
    },
  );
}

/** 設定の画面で［差し替え］を押した App。`openImage` は画像の選択の代わり。 */
async function replaceBasemap(openImage: TimeMapApi['openImage']): Promise<AppBench> {
  const app = await mount({ openImage });
  await app.click('mode-view');
  await app.click('menu-tools');
  act(() => {
    fireEvent.click(document.querySelector('[data-command="tools.settings"]')!);
  });
  await app.flush();
  await app.click('settings-basemap-replace');
  return app;
}

async function askClose(app: AppBench): Promise<boolean | undefined> {
  let result: boolean | undefined;
  act(() => {
    void harness.close!().then((v) => {
      result = v;
    });
  });
  await app.flush();
  return result;
}

describe('B473: 窓を閉じる操作を断ったら理由を出す', () => {
  it('背景地図の縦横比の画面: 閉じずに理由を出し、画面はそのまま。［キャンセル］の後は閉じられる', async () => {
    const app = await replaceBasemap(async () => ({ ok: true, bytes: png3to2() }));
    expect(app.has('basemap-aspect-dialog')).toBe(true);

    expect(await askClose(app)).toBe(false);
    expect(app.text('basemap-aspect-close-refused')).toBe(BASEMAP_ASPECT_STRINGS.closeRefused);
    expect(app.has('basemap-aspect-dialog')).toBe(true);

    // 答えてから開き直した画面には、前の理由を残さない。
    await app.click('basemap-aspect-cancel');
    await app.click('settings-basemap-replace');
    expect(app.has('basemap-aspect-dialog')).toBe(true);
    expect(app.has('basemap-aspect-close-refused')).toBe(false);

    await app.click('basemap-aspect-cancel');
    expect(await askClose(app)).toBe(true);
  });

  it('以前の保存の一覧など、ほかのダイアログが答えを待っている間は、状態行で言う', async () => {
    const app = await mount({
      listBackups: async () => ({ basis: 'file', sourceName: 'bench.gimoza', entries: [] }),
    });
    act(() => {
      fireEvent.click(document.querySelector('[data-testid="menu-file"]')!);
    });
    await app.flush();
    act(() => {
      fireEvent.click(document.querySelector('[data-command="file.openBackup"]')!);
    });
    await app.flush();
    expect(app.has('backup-dialog')).toBe(true);
    expect(await askClose(app)).toBe(false);
    expect(app.text('statusbar-result')).toContain(CLOSE_REFUSED_STRINGS.blockedByDialog);
    expect(app.has('backup-dialog')).toBe(true);
  });

  it('ダイアログの無いファイルの処理の途中なら、処理が終わっていないと言う', async () => {
    const app = await replaceBasemap(() => new Promise(() => {}));
    expect(app.has('basemap-aspect-dialog')).toBe(false);
    expect(await askClose(app)).toBe(false);
    expect(app.text('statusbar-result')).toContain(CLOSE_REFUSED_STRINGS.blockedByFileOperation);
  });
});
