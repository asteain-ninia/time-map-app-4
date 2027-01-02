// 選んだだけのベースマップの画像を設定の［キャンセル］で破棄したら、「画像を選択しました…［保存］で反映され」
// の文を状態行に残さない。
import { act, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildEmptyProject } from './file-ops/save-context';
import { BASEMAP_ASPECT_STRINGS } from './file-ops/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './shell/command-result-strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let api: object = {};

/** 4096×2048（2:1）の PNG の先頭（寸法の判定が読む所まで）。 */
function png2to1(): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x10, 0, 0, 0, 0x08, 0]);
  return b;
}

async function openSettings(app: AppBench): Promise<void> {
  await app.click('menu-tools');
  act(() => {
    fireEvent.click(document.querySelector('[data-command="tools.settings"]')!);
  });
  await app.flush();
}

/** 設定を開き、画像を選んで置いた所まで進める。 */
async function stageImage(): Promise<AppBench> {
  const app = await mountApp(latestStore, buildEmptyProject(), (bench) => {
    Object.assign(bench.api, { openImage: async () => ({ ok: true, bytes: png2to1() }) });
    api = bench.api;
  });
  await app.click('mode-view');
  await openSettings(app);
  await app.click('settings-basemap-replace');
  await app.flush();
  expect(app.text('statusbar-result')).toContain(BASEMAP_ASPECT_STRINGS.applied);
  return app;
}

describe('B1527: 置いたベースマップの画像を捨てたら、選んだ知らせを残さない', () => {
  it('設定の［キャンセル］で、差し替えを中止した文に替わる', async () => {
    const app = await stageImage();
    await app.click('settings-cancel');
    await app.flush();
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.text('statusbar-result')).not.toContain(BASEMAP_ASPECT_STRINGS.applied);
    expect(app.text('statusbar-result')).toContain(BASEMAP_ASPECT_STRINGS.cancelled);
  });

  it('［保存］で確定したときは、差し替えの結果の文のまま', async () => {
    const app = await stageImage();
    await app.click('settings-save');
    await app.flush();
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.text('statusbar-result')).toContain(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.baseMapReplace));
    expect(app.text('statusbar-result')).not.toContain(BASEMAP_ASPECT_STRINGS.cancelled);
  });

  it('置いた後に選び直した画像が断られても、先に置いた画像を捨てたら中止の文に替わる', async () => {
    const app = await stageImage();
    vi.stubGlobal('alert', vi.fn());
    Object.assign(api, { openImage: async () => ({ ok: false, reason: 'too-large' }) });
    await app.click('settings-basemap-replace');
    await app.flush();
    expect(app.text('statusbar-result')).toContain(BASEMAP_ASPECT_STRINGS.applied);
    await app.click('settings-cancel');
    await app.flush();
    expect(app.text('statusbar-result')).toContain(BASEMAP_ASPECT_STRINGS.cancelled);
  });

  it('選んだ知らせを閉じてあったら、中止の文を新しく出さない', async () => {
    const app = await stageImage();
    await app.click('statusbar-result-dismiss');
    const shown = app.text('statusbar-result');
    expect(shown).not.toContain(BASEMAP_ASPECT_STRINGS.applied);
    await app.click('settings-cancel');
    await app.flush();
    expect(app.text('statusbar-result')).toBe(shown);
  });
});
