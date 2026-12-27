// 右の欄の「捨てますか」の確認は画面全体を覆うので、出ている間は［新規］・［開く］を含めてメニューを
// 押せない。届くのは窓を閉じる操作だけで、そのときは確定していない入力があることを聞く。キャンセル
// すれば、元の場所へ戻って入力を続けられる。
//
// 選択を外すと右の欄は「何も選んでいない」形になり、確認だけが残る。このとき入力を持っていないと
// 読むと、聞かずに窓が閉じて、確認に答える前の入力が消える。年を替えて出した確認では右の欄が残る。
// 2 つの出し方を並べて、同じ答えになることを見る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { UNSAVED_STRINGS } from '../src/ui/file-ops/strings';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';

import {
  armAddAreaTool, enterEditMode, expectCoveredByDraftConfirm, jumpToYear, launchApp, loadProject, placeVertices,
  projectStats, requestYear, squareCorners, worldToClient,
} from './helpers';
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

/** 窓を閉じる（× と同じ経路）。 */
async function requestClose(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
}

/** 聞いたか・聞かずに窓が閉じたか（まだどちらでもなければ「待ち」）。 */
async function outcomeOf(page: Page): Promise<string> {
  if (page.isClosed()) return '聞かずに窓が閉じた';
  try {
    return await page.getByTestId('unsaved-dialog').isVisible() ? '聞いた' : '待ち';
  } catch (error) {
    if (page.isClosed()) return '聞かずに窓が閉じた';
    throw error;
  }
}

test.describe('右の欄の確認が出ている間の、窓を閉じる・新規・開く', { annotation: FRESH_LAUNCH }, () => {
  for (const cause of ['year', 'deselect'] as const) {
    const causeTitle = cause === 'year' ? '年を替えて出した確認' : '選択を外して出した確認';
    test(`${causeTitle}の間: メニューは押せず、窓を閉じると入力があることを聞き、キャンセルで入力が残る`, async () => {
      const path = writeProject('one.gimoza', ['b']);
      const { app, page } = await launchApp();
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

        // ［新規］・［開く］のあるファイル メニューも、一覧も、時間軸も、確認に覆われて押せない。
        await expectCoveredByDraftConfirm(page, 'menu-file');
        await expectCoveredByDraftConfirm(page, 'feature-list-item-b');
        await expectCoveredByDraftConfirm(page, 'timeline-current');
        // 打鍵の［新規］・［開く］も確認が鍵盤を持つ間は効かない。
        await page.keyboard.press('Control+n');
        await page.keyboard.press('Control+o');
        await expect(page.getByTestId('unsaved-dialog')).toHaveCount(0);
        expect((await projectStats(page)).featureCount).toBe(1);

        await requestClose(app);
        await expect
          .poll(() => outcomeOf(page), { message: '窓を閉じるときに入力があることを聞くか' })
          .not.toBe('待ち');
        expect(await outcomeOf(page), '窓を閉じるときに入力があることを聞くか').toBe('聞いた');

        const lost = { dirty: false, drawing: false, property: true, ledger: false };
        await expect(page.getByTestId('unsaved-body')).toHaveText(UNSAVED_STRINGS.replacementBody(lost, true));
        await page.getByTestId('unsaved-cancel').click();
        await expect(page.getByTestId('unsaved-dialog')).toBeHidden();

        // 右の欄の確認は答えを待ったまま残り、元の場所へ戻れば入力がある。
        await expect(discard).toBeVisible();
        await page.getByTestId('draft-discard-confirm-cancel').click();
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
});

// 追加の保存が進んでいる間に設定を開き、保存が終わって新しい地物へ選択が移ると、設定が開いたまま確認
// ダイアログが表示される。確認ダイアログは設定の上に表示され、先に回答させる。保存は一瞬で終わるので、途中で
// 止めてから設定を開く。
test('設定を開いている間に立った確認は、設定の上に出る。Esc は確認だけに効き、入力も設定も残る', async () => {
  const path = writeProject('settings.gimoza', ['b']);
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1200);
    await enterEditMode(page);
    await page.getByTestId('feature-list-item-b').click();
    await page.getByTestId('sidebar-tab-properties').click();
    const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
    await name.fill('Unconfirmed name');

    await armAddAreaTool(page);
    const at = await worldToClient(page, { lon: 30, lat: 5 });
    await placeVertices(page, squareCorners(at.x, at.y, 30));
    await page.getByTestId('add-complete').click();
    await page.getByTestId('add-name').fill('New face');
    // 進み具合を出す長さだけ時計を進め、区切りの続き（遅れ 0 の setTimeout）を溜めておく。
    const release = await page.evaluateHandle(() => {
      const now = performance.now.bind(performance);
      const later = window.setTimeout;
      const held: (() => void)[] = [];
      let skew = 0;
      performance.now = () => { skew += 130; return now() + skew; };
      window.setTimeout = ((run: () => void, delay?: number) =>
        delay === 0 ? held.push(run) : later(run, delay)) as typeof window.setTimeout;
      return () => {
        performance.now = now;
        window.setTimeout = later;
        for (const run of held) run();
      };
    });
    await page.getByTestId('add-save').click();
    await expect(page.getByTestId('add-save-busy')).toBeVisible();
    await page.getByTestId('menu-tools').click();
    await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
    const settings = page.getByTestId('settings-dialog');
    await expect(settings).toBeVisible();
    await page.getByTestId('settings-tab-project').click();
    const maxYear = page.getByLabel(PROJECT_FIELD_STRINGS.timelineMaxYear);
    await maxYear.fill('3000');
    await release.evaluate((run) => run());

    const confirm = page.getByTestId('draft-discard-confirm');
    await expect(confirm).toBeVisible();
    await expect(settings).toBeVisible();
    await expectCoveredByDraftConfirm(page, 'settings-save');
    await expectCoveredByDraftConfirm(page, 'settings-tab-project');
    await expect.poll(() => confirm.evaluate((node) => node.contains(document.activeElement))).toBe(true);

    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(maxYear).toBeFocused();
    await expect(maxYear).toHaveValue('3000');
    await expect(page.getByTestId('app-active-feature')).toHaveText('b');
    await expect(name).toHaveValue('Unconfirmed name');
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(name).toHaveValue('Unconfirmed name');
  } finally {
    await app.close().catch(() => undefined);
  }
});
