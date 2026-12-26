// 起動の共通の手順（`dismissFirstRunGuide`）が、遅れて出る最初の案内も閉じてから検査へ渡すこと。
// 案内は、アプリ側の設定を読み終えてから出る。PC が混んでいると読み終わりが遅れ、閉じる前に手順が進むと、
// 案内が右サイドバーの［保存］に重なったまま残って押下を受け取る。
import { expect, test } from '@playwright/test';

import { dismissFirstRunGuide, launchApp } from './helpers';

/** 設定の読み取りを遅らせる時間。1 回の読み取りの待ちとして、固定の待ち時間が尽きる長さにする。 */
const READ_DELAY_MS = 6_000;

test('設定の読み取りが遅れても、最初の案内を閉じてから手順を始める', async () => {
  const { app, page } = await launchApp();
  try {
    await app.evaluate(({ ipcMain }, delayMs) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })
        ._invokeHandlers;
      const read = handlers.get('tmap:read-app-prefs')!;
      handlers.set('tmap:read-app-prefs', async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return read(...args);
      });
    }, READ_DELAY_MS);
    await page.reload();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await dismissFirstRunGuide(page);

    // 画面の側の読み取りより後に頼んだ読み取りが返れば、案内は出るなら出ている。
    await page.evaluate(() =>
      (window as unknown as { timeMapApi: { readAppPrefs: () => Promise<unknown> } }).timeMapApi.readAppPrefs(),
    );
    await page.waitForTimeout(200);
    await expect(page.getByTestId('first-run-guide')).toHaveCount(0, { timeout: 1_000 });
  } finally {
    await app.close();
  }
});
