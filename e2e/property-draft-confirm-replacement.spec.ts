// 右の欄の「捨てますか」の確認が出ている間に、窓を閉じる・［新規］・［開く］をしても、確定していない
// 入力があることを聞く。キャンセルすれば、元の場所へ戻って入力を続けられる。
//
// 選択を外すと右の欄は「何も選んでいない」形になり、確認だけが残る。このとき入力を持っていないと
// 読むと、聞かずに窓が閉じたり文書が替わったりして、確認に答える前の入力が消える。年を替えて出した
// 確認では右の欄が残る。2 つの出し方を並べて、同じ答えになることを見る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { UNSAVED_STRINGS } from '../src/ui/file-ops/strings';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import { enterEditMode, jumpToYear, launchApp, loadProject, projectStats, requestYear } from './helpers';
import { FRESH_LAUNCH } from './shared-launch';

function writeProject(name: string, ids: readonly string[]): string {
  const path = test.info().outputPath(name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: ids.map((id, i) => {
        const face = leafTile(id, -20 + i * 50, -20, 40, 40);
        return history(id, [{ year: 1000, features: [face.feature], vertices: face.vertices }]);
      }),
    }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

const ROUTES = {
  close: '窓を閉じる',
  'file.new': '［新規］',
  'file.open': '［開く］',
} as const;

/** 窓を閉じる（× と同じ経路）か、ファイル メニューの項目を押す。 */
async function requestReplacement(
  app: ElectronApplication,
  page: Page,
  route: keyof typeof ROUTES,
): Promise<void> {
  if (route === 'close') {
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });
    return;
  }
  await page.getByTestId('menu-file').click();
  await page.getByTestId('menu-items-file').locator(`[data-command="${route}"]`).click();
}

/** 聞いたか・聞かずに窓が閉じたか・聞かずに文書が替わったか（まだどれでもなければ「待ち」）。 */
async function outcomeOf(page: Page): Promise<string> {
  if (page.isClosed()) return '聞かずに窓が閉じた';
  try {
    if (await page.getByTestId('unsaved-dialog').isVisible()) return '聞いた';
    const { featureCount } = await projectStats(page);
    return featureCount === 1 ? '待ち' : '聞かずに文書が替わった';
  } catch (error) {
    if (page.isClosed()) return '聞かずに窓が閉じた';
    throw error;
  }
}

test.describe('右の欄の確認が出ている間の、窓を閉じる・新規・開く', { annotation: FRESH_LAUNCH }, () => {
  for (const [route, routeTitle] of Object.entries(ROUTES) as [keyof typeof ROUTES, string][]) {
    for (const cause of ['year', 'deselect'] as const) {
      const causeTitle = cause === 'year' ? '年を替えて出した確認' : '選択を外して出した確認';
      test(`${causeTitle}の間の${routeTitle}: 入力があることを聞き、キャンセルで入力が残る`, async () => {
        const path = writeProject('one.gimoza', ['b']);
        // ［開く］の行き先。地物の数が違うので、替わったことが分かる。
        const other = writeProject('two.gimoza', ['c', 'd']);
        const { app, page } = await launchApp({ extraEnv: { E2E_OPEN_PATH: other } });
        try {
          expect(await loadProject(page, path)).toBe('loaded');
          await jumpToYear(page, 1200);
          await enterEditMode(page);
          await page.getByTestId('feature-list-item-b').click();
          await page.getByTestId('sidebar-tab-properties').click();
          const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
          await name.fill('Unconfirmed name');

          if (cause === 'year') {
            await requestYear(page, 1300);
          } else {
            await page.getByTestId('menu-edit').click();
            await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
          }
          const discard = page.getByTestId('draft-discard-confirm');
          await expect(discard).toBeVisible();
          // 確定済みの変更は無い（失うものは右の欄の入力だけ）。
          await expect(page.getByTestId('app-identity-dirty-slot')).toHaveAttribute('data-dirty', 'false');

          await requestReplacement(app, page, route);
          await expect
            .poll(() => outcomeOf(page), { message: `${routeTitle}で入力があることを聞くか` })
            .not.toBe('待ち');
          expect(await outcomeOf(page), `${routeTitle}で入力があることを聞くか`).toBe('聞いた');

          const lost = { dirty: false, drawing: false, property: true, ledger: false };
          await expect(page.getByTestId('unsaved-body')).toHaveText(
            UNSAVED_STRINGS.replacementBody(lost, route === 'close'),
          );
          await page.getByTestId('unsaved-cancel').click();
          await expect(page.getByTestId('unsaved-dialog')).toBeHidden();

          // 右の欄の確認は答えを待ったまま残り、元の場所へ戻れば入力がある。
          await expect(discard).toBeVisible();
          await page.getByTestId('draft-discard-keep').click();
          await expect(discard).toHaveCount(0);
          await expect(page.getByTestId('app-active-feature')).toHaveText('b');
          await expect(page.getByTestId('timeline-current')).toHaveText('1200年');
          await expect(name).toHaveValue('Unconfirmed name');
          expect((await projectStats(page)).featureCount).toBe(1);
        } finally {
          await app.close().catch(() => undefined);
        }
      });
    }
  }
});
