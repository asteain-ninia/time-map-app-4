// 設定・重なりの解決・所属の変更の画面を開いたまま窓を閉じると、終了の確認がその上に出て、マウスで
// 押せる。キャンセルすれば元の画面に戻り、その画面もそのまま押せる。
//
// 画面はどれも窓いっぱいの幕を持つので、重なりの順が違うと、確認は見えているのに押せないか、元の画面の
// 後ろに隠れる。押せることは `force` を使わない click で見る（押さない試し押しでも、覆われていれば落ちる）。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { manifestSchema } from '../src/domain/persistence/schema';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { OVERWRITE_STRINGS } from '../src/ui/file-ops/strings';

import {
  armAddAreaTool,
  drawFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  loadProject,
  worldToClient,
  type ScreenPoint,
} from './helpers';
import { FRESH_LAUNCH } from './shared-launch';

const RENAMED = 'Renamed';

/** 面 b と、b の行き先になる集約地物 w（下位領域 e）。 */
function writeProject(): string {
  const b = leafTile('b', -40, -20, 30, 40);
  const e = leafTile('e', 10, -20, 30, 40, 'w');
  const path = test.info().outputPath('close-over.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [
        history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
        history('w', [{ year: 1000, features: [aggregate('w')], vertices: [] }]),
        history('e', [{ year: 1000, features: [e.feature], vertices: e.vertices }]),
      ],
    }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

function namesIn(path: string): readonly string[] {
  const payload = unzipSync(new Uint8Array(readFileSync(path)))['manifest.json']!;
  const manifest = manifestSchema.parse(JSON.parse(strFromU8(payload)));
  return manifest.histories.flatMap((h) =>
    h.entries.flatMap((entry) => entry.anchor.snapshot.features.map((f) => f.attributes.name)));
}

/** ファイルを開き、b の名前を変えて、確定済みの未保存の変更を 1 つ作る。 */
async function openWithUnsavedRename(page: Page, path: string): Promise<void> {
  expect(await loadProject(page, path)).toBe('loaded');
  await jumpToYear(page, 1000);
  await enterEditMode(page);
  // 一覧から選ぶと地図がその地物へ寄るので、地図で選ぶ（重なる面を描く場所を画面の中に残す）。
  const p = await worldToClient(page, { lon: -25, lat: 0 });
  await page.mouse.click(p.x, p.y);
  await expect(page.getByTestId('app-active-feature')).toHaveText('b');
  await page.getByTestId('ledger-scroller').press('F2');
  const inline = page.getByTestId('ledger-name-input-b');
  await inline.fill(RENAMED);
  await inline.press('Enter');
  await expect(page.getByTestId('feature-list-item-b')).toContainText(RENAMED);
  await expect(page.getByTestId('app-identity-dirty-slot')).toHaveAttribute('data-dirty', 'true');
}

/** 窓を閉じる（× / Alt+F4 と同じ経路）。 */
async function requestClose(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
}

async function openSettings(page: Page): Promise<void> {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
}

/** 開く画面ごとの、開き方・画面の部品・その画面を閉じるボタン。 */
const SCREENS = {
  settings: {
    title: '設定',
    dialog: 'settings-dialog',
    cancel: 'settings-cancel',
    open: openSettings,
  },
  conflict: {
    title: '重なりの解決',
    dialog: 'conflict-dialog',
    cancel: 'conflict-cancel',
    // b の左半分に重なる面を描く（角は、b の角へ吸着しない所に打つ）。
    open: async (page: Page): Promise<void> => {
      await armAddAreaTool(page);
      const corners: ScreenPoint[] = [];
      for (const [lon, lat] of [[-100, 60], [-25, 60], [-25, -60], [-100, -60]] as const) {
        const p = await worldToClient(page, { lon, lat });
        corners.push([p.x, p.y]);
      }
      await drawFace(page, corners, { name: 'Overlapping', waitForSelection: false });
    },
  },
  reparent: {
    title: '所属の変更',
    dialog: 'reparent-options-dialog',
    cancel: 'reparent-options-cancel',
    open: async (page: Page): Promise<void> => {
      await page.getByTestId('sidebar-tab-properties').click();
      await page.getByTestId('parent-pick').click();
    },
  },
} as const;

test.describe('ほかの画面を開いたままの終了の確認', { annotation: FRESH_LAUNCH }, () => {
  for (const screen of Object.values(SCREENS)) {
    test(`${screen.title}の画面の上に終了の確認が出て押せ、キャンセルで元の画面に戻る`, async () => {
      const path = writeProject();
      const { app, page } = await launchApp();
      try {
        await openWithUnsavedRename(page, path);
        await screen.open(page);
        const under = page.getByTestId(screen.dialog);
        await expect(under).toBeVisible();

        await requestClose(app);
        const unsaved = page.getByTestId('unsaved-dialog');
        await expect(unsaved).toBeVisible();
        // 終わらせる 2 つは、押さない試し押しで届くことだけを見る。
        await page.getByTestId('unsaved-save').click({ trial: true });
        await page.getByTestId('unsaved-discard').click({ trial: true });
        await page.getByTestId('unsaved-cancel').click();
        await expect(unsaved).toBeHidden();

        // 元の画面が残り、そのまま押せる。
        await expect(under).toBeVisible();
        await page.getByTestId(screen.cancel).click();
        await expect(under).toHaveCount(0);
        await expect(page.getByTestId('app-identity-dirty-slot')).toHaveAttribute('data-dirty', 'true');
        expect(namesIn(path)).not.toContain(RENAMED);
      } finally {
        await app.close().catch(() => undefined);
      }
    });
  }

  test('設定の画面の上の「保存して終了」: 上書きの確認も前に出て、やめれば元の画面に戻り、上書きすれば終わる', async () => {
    const path = writeProject();
    const { app, page } = await launchApp();
    try {
      // 終わったあとは `app.process()` が読めないので、先に取っておく。
      const mainProcess = app.process();
      await openWithUnsavedRename(page, path);
      await openSettings(page);
      const settings = page.getByTestId('settings-dialog');
      await expect(settings).toBeVisible();

      const overwrite = page.getByTestId('overwrite-dialog');
      await requestClose(app);
      await page.getByTestId('unsaved-save').click();
      await expect(overwrite).toBeVisible();
      await expect(page.getByTestId('overwrite-body')).toHaveText(
        OVERWRITE_STRINGS.body('close-over.gimoza'),
      );

      // やめると、書かず、終わらず、設定の画面に戻る。
      await page.getByTestId('overwrite-cancel').click();
      await expect(overwrite).toHaveCount(0);
      await expect(page.getByTestId('unsaved-dialog')).toBeHidden();
      await expect(settings).toBeVisible();
      await expect(page.getByTestId('statusbar-result')).toContainText(OVERWRITE_STRINGS.cancelled);
      expect(namesIn(path)).not.toContain(RENAMED);

      await requestClose(app);
      await page.getByTestId('unsaved-save').click();
      await expect(overwrite).toBeVisible();
      await page.getByTestId('overwrite-confirm').click({ trial: true });
      // 押すと書き込みを行ってからウィンドウが閉じるので、クリックの応答より先に接続が切れることがある
      // （close-guard.spec.ts の`pressButtonThatEndsApp` と同じ競合）。押せたことは、書き込まれた内容と
      // 正常な終了で確かめる。
      await page.getByTestId('overwrite-confirm').click().catch((error: unknown) => {
        if (!page.isClosed()) throw error;
      });
      await expect.poll(() => mainProcess.exitCode).toBe(0);
      expect(namesIn(path)).toContain(RENAMED);
    } finally {
      await app.close().catch(() => undefined);
    }
  });
});
