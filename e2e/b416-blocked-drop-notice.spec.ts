import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { FILE_DROP_STRINGS } from '../src/ui/file-ops/strings';
import { commitOneFace, launchApp, projectStats, settleRender } from './helpers';

const blockedDropNotice = FILE_DROP_STRINGS.blockedByDialog;

async function drop(page: Page, target: Locator, path?: string): Promise<void> {
  const box = await target.boundingBox();
  if (box === null) throw new Error('ドロップ先が見えていません');
  // 確認の画面を閉じた直後は、まだドロップを断る状態が残っている。
  await settleRender(page);
  const received = await page.evaluateHandle(() => ({
    result: new Promise<{ trusted: boolean; name: string }>((resolve) => {
      window.addEventListener('drop', (e) => {
        resolve({ trusted: e.isTrusted, name: e.dataTransfer?.files[0]?.name ?? '' });
      }, { capture: true, once: true });
    }),
  }));
  const cdp = await page.context().newCDPSession(page);
  try {
    const data: {
      items: { mimeType: string; data: string }[];
      files?: string[];
      dragOperationsMask: number;
    } = path === undefined
      ? { items: [{ mimeType: 'text/plain', data: 'test' }], dragOperationsMask: 1 }
      : { items: [], files: [path], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await cdp.send('Input.dispatchDragEvent', {
        type, x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2), data,
      });
    }
    expect(await received.evaluate((witness) => witness.result)).toEqual({
      trusted: true,
      name: path === undefined ? '' : basename(path),
    });
  } finally {
    await received.dispose();
    await cdp.detach();
  }
}

for (const kind of ['settings', 'unsaved'] as const) {
  test(`B416: ${kind} の板がある間のファイルのドロップだけを断って知らせる`, async () => {
    const path = test.info().outputPath('dropped.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    const face = leafTile('dropped', -18, -18, 36, 36);
    writeFileSync(path, buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [history('dropped', [{ year: 1000, features: [face.feature], vertices: face.vertices }])],
      }),
      baseMapImage: new Uint8Array(),
    }));

    const { app, page } = await launchApp();
    try {
      if (kind === 'settings') {
        await page.getByTestId('menu-tools').click();
        await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
      } else {
        await commitOneFace(page);
        await page.getByTestId('menu-file').click();
        await page.getByTestId('menu-items-file').locator('[data-command="file.new"]').click();
      }
      const board = page.getByTestId(kind === 'settings' ? 'settings-dialog' : 'unsaved-dialog');
      await expect(board).toBeVisible();
      const result = page.getByTestId('statusbar-result');
      const previousStatus = (await result.textContent()) ?? '';
      const before = await projectStats(page);

      await drop(page, board);
      await expect(result).toHaveText(previousStatus);
      await drop(page, board, path);
      await expect.soft(result).toContainText(blockedDropNotice, { timeout: 2000 });
      await expect(board).toBeVisible();
      expect(await projectStats(page)).toEqual(before);

      await page.getByTestId(kind === 'settings' ? 'settings-cancel' : 'unsaved-cancel').click();
      await expect(board).toHaveCount(0);
      expect(await projectStats(page)).toEqual(before);
      if (kind === 'settings') {
        // 普通のメニューは拒否する板とは違う。閉じた後の新しい操作だけが開く。
        await page.getByTestId('menu-tools').click();
        await drop(page, page.getByTestId('menu-items-tools'), path);
      } else {
        await drop(page, page.getByTestId('map-input-layer'), path);
        await expect(board).toBeVisible();
        await page.getByTestId('unsaved-discard').click();
      }
      await expect.poll(async () => (await projectStats(page)).heaviestFeature?.id).toBe('dropped');
      await expect(result).not.toContainText(blockedDropNotice);
    } finally {
      await app.close();
    }
  });
}
