// バグ狩り 2026-11-08-3 の 1-3: 設定の「アプリ全体設定」（吸着の距離・頂点の印の上限・取り消しの上限）が
// プロジェクトのファイルに入っていたので、新規・別のプロジェクト・起動し直しで黙って既定へ戻り、
// 変えただけでプロジェクトに未保存の印が付いた。いまはアプリ側の設定ファイル（userData の
// `app-prefs.json`。E2E では `e2e/helpers.ts` がワーカーごとに作る一時の userData）に置く。
//
// 見ること: 変えてもプロジェクトは未保存にならない。新規・別のプロジェクトを開く・起動し直しの
// どこで読んでも、変えた値のまま。
//
// 同じワーカーの後の検査（b102-snap-cap など既定の 50px を前提にするもの）を汚さないよう、
// 最後にアプリ側の設定を既定へ戻す。

import { test, expect, type Page } from '@playwright/test';

import { APP_FIELD_STRINGS } from '../src/ui/settings/strings';
import { DEFAULT_APP_PREFS } from '../src/shell/ipc/contract';

import { launchApp, loadSyntheticProject } from './helpers';
import { FRESH_LAUNCH } from './shared-launch';

const CHANGED = {
  [APP_FIELD_STRINGS.snapDistancePx]: '12',
  [APP_FIELD_STRINGS.vertexMarkerCap]: '3000',
  [APP_FIELD_STRINGS.undoStackSize]: '7',
} as const;

async function openAppSettings(page: Page): Promise<void> {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  await page.getByTestId('settings-tab-app').click();
}

/** 設定の「アプリ全体設定」の 3 欄を読む（読んだら閉じる）。 */
async function readAppSettings(page: Page): Promise<Record<string, string>> {
  await openAppSettings(page);
  const out: Record<string, string> = {};
  for (const label of Object.keys(CHANGED)) {
    out[label] = await page.getByLabel(label, { exact: true }).inputValue();
  }
  await page.getByTestId('settings-cancel').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
  return out;
}

async function isDirty(page: Page): Promise<boolean> {
  return (await page.getByTestId('app-identity-dirty').count()) > 0;
}

async function resetAppPrefs(page: Page): Promise<void> {
  await page.evaluate(async (defaults) => {
    const api = (window as unknown as { timeMapApi: { writeAppPrefs: (p: unknown) => Promise<unknown> } }).timeMapApi;
    await api.writeAppPrefs(defaults);
  }, {
    snapDistancePx: DEFAULT_APP_PREFS.snapDistancePx,
    vertexMarkerCap: DEFAULT_APP_PREFS.vertexMarkerCap,
    undoStackSize: DEFAULT_APP_PREFS.undoStackSize,
  });
}

test.describe('1-3 アプリ全体設定はどのプロジェクトでも共通', { annotation: FRESH_LAUNCH }, () => {
  test('変えても未保存にならず、新規・別のプロジェクト・起動し直しで変わらない', async () => {
    test.setTimeout(120_000);
    {
      const { app, page } = await launchApp();
      try {
        await loadSyntheticProject(page, 3);
        expect(await isDirty(page)).toBe(false);

        await openAppSettings(page);
        for (const [label, value] of Object.entries(CHANGED)) {
          await page.getByLabel(label, { exact: true }).fill(value);
        }
        await page.getByTestId('settings-save').click();
        await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
        // アプリ全体設定だけを変えても、プロジェクトに未保存の印は付かない。
        expect(await isDirty(page)).toBe(false);
        expect(await readAppSettings(page)).toEqual(CHANGED);

        // 新規にしても変わらない。
        await page.getByTestId('menu-file').click();
        await page.getByTestId('menu-items-file').locator('[data-command="file.new"]').click();
        await expect.poll(() => page.evaluate(() => document.querySelectorAll('[data-testid="unsaved-dialog"]').length)).toBe(0);
        expect(await readAppSettings(page)).toEqual(CHANGED);

        // 別のプロジェクトを開いても変わらない。
        await loadSyntheticProject(page, 5);
        expect(await readAppSettings(page)).toEqual(CHANGED);
      } catch (error) {
        // 途中で落ちても後続の検査へ 12px を漏らさない（同じワーカーの userData）。
        await resetAppPrefs(page).catch(() => undefined);
        throw error;
      } finally {
        await app.close();
      }
    }
    // 起動し直しても変わらない（同じワーカーの userData）。終わったら既定へ戻す。
    {
      const { app, page } = await launchApp();
      try {
        expect(await readAppSettings(page)).toEqual(CHANGED);
        await loadSyntheticProject(page, 3);
        expect(await readAppSettings(page)).toEqual(CHANGED);
      } finally {
        await resetAppPrefs(page).catch(() => undefined);
        await app.close();
      }
    }
  });
});
