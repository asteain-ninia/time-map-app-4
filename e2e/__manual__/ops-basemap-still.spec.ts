// マニュアルの操作の章「ベースマップの差し替え」の静止画（動画ではない）。
//
// 差し替えは［ベースマップを差し替え…］を押すと OS のファイルを選ぶ窓が出る。この窓は Playwright から操作できず、
// E2E の脱出口（`E2E_SAVE_AS_PATH`・`E2E_OPEN_PATH` のような、窓を出さずに答えを決める口）も画像を選ぶ窓には無い
// （`src/shell/main/native-dialogs.ts` の `showOpenImageDialog`）。押すと所有者の画面に本物の窓が出て止まるので、
// ここでは**押さない**。設定の画面でボタンの所までを本物の入力で開き、本物の画面をそのまま写す。
//
// 写し直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/ops-basemap-still.spec.ts
// 出力は `manual/dist/stills/ops-basemap.png`。

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { BASEMAP_STRINGS } from '../../src/ui/settings/strings';
import { launchApp } from '../helpers';
import { openOpsBase } from './ops';
import { MANUAL_STILL_DIR } from './recorder';

const STILL = 'ops-basemap.png';

test('ops-basemap-still', async () => {
  const out = join(MANUAL_STILL_DIR, STILL);
  rmSync(out, { force: true });
  const work = mkdtempSync(join(tmpdir(), 'gimoza-manual-'));
  const { app, page } = await launchApp({ extraArgs: ['--force-device-scale-factor=1'] });
  try {
    await openOpsBase(page, { workDir: work, savedPath: join(work, 'unused.gimoza') });
    // 鍵を開ける（読むだけのままだと、差し替えのボタンは押せない形で出る）。
    await page.getByTestId('mode-view').click();
    await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('menu-tools').click();
    await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    const replace = page.getByTestId('settings-basemap-replace');
    await expect(replace).toHaveText(BASEMAP_STRINGS.replace);
    await expect(replace).toBeEnabled();
    await replace.scrollIntoViewIfNeeded();
    // ポインタはボタンの上に置くだけ。押さない。
    await replace.hover();
    await page.waitForTimeout(400);
    mkdirSync(MANUAL_STILL_DIR, { recursive: true });
    await page.screenshot({ path: out });
  } finally {
    await app.close();
    rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
