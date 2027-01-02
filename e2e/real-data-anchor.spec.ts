// 歴史の錨の編集を、実データ（デーレ界 772 地物）のコピーで押す。
//
// 集約地物の下位領域（実データで 85 件 = 3 つの集約地物の下位領域ぜんぶ）は、ファイルの中では上位領域の歴史の錨の
// 中に書かれている。開く流れがそれを下位領域ごとの歴史の錨へ揃える（B58）ので、開いた後はどの下位領域も自分の
// 歴史の錨を持ち、編集もその下位領域の歴史に書かれる。合成データではこの「開くときに揃える」経路を通らないので、
// 本物のファイルで押す。
//
// ⚠️ 正準ファイルはアプリで直接開かない（開発ガイド §5.48）。アプリは開いたファイルを
// 保存先として昇格するので、一時ディレクトリのコピーを開く。最後に正準ファイルが 1 バイトも
// 動いていないことを確かめる。

import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { test, expect, type Page } from '@playwright/test';

import { enterEditMode, jumpToYear, launchAppWithProject, projectStats, anchorRowCount } from './helpers';
import { canonicalPath, REAL_DATA_FILE } from '../src/test-support/real-data-files';

/** 集約地物「デーレ共和国」の下位領域。 */
const CHILD_NAME = 'アアウェン州';
const OWNER_NAME = 'デーレ共和国';

/** 一覧を名前で絞り込み、最初の行を選ぶ。 */
async function selectFeatureByName(page: Page, name: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('list-mode-current').click();
  // フラット表示（絞り込み結果を平らに表示する）にしてから絞り込む。ツリー表示のままだと、一致した
  // 子へたどる経路を残すために **先祖の行も出る** ので、先頭の行が「デーレ共和国」（親）になり、
  // 子を選んだつもりで親を選んでしまう。
  await page.getByTestId('list-shape-flat').click();
  await page.getByTestId('unified-list-filter').fill(name);
  const row = page.locator('[data-testid^="feature-list-item-"]').filter({ hasText: name }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
  await page.getByTestId('sidebar-tab-properties').click();
}

test.describe('実データのコピーで下位領域の改名と歴史の錨を編集する', () => {
  test.skip(
    !existsSync(canonicalPath),
    `実データが無い (${canonicalPath})。DERLE_TMAP_DIR で置き場を指定する`,
  );

  test('1200 年でアアウェン州の名前を直すと錨が 1 本 → 2 本になり、0 年へ戻すと元の名前', async () => {
    test.setTimeout(180_000);
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-inc2-real-'));
    const workingCopy = join(workDir, REAL_DATA_FILE);
    copyFileSync(canonicalPath, workingCopy);
    const canonicalBefore = statSync(canonicalPath);

    const { app, page } = await launchAppWithProject(workingCopy);
    try {
      const before = await projectStats(page);

      await enterEditMode(page);
      await selectFeatureByName(page, CHILD_NAME);

      // ① 開くときに揃えたので、**下位領域は自分の歴史の錨を持つ**（B58）。錨の欄は自分の 0 年の錨 1 行だけ。
      const rowsAtStart = await anchorRowCount(page);
      expect(rowsAtStart).toBe(1);

      const nameInput = page.getByTestId('basic-info').getByLabel('名前');
      await expect(nameInput).toHaveValue(CHILD_NAME);

      // ② 1200 年へ移ると、保存ボタンが「作って保存」に変わる（押す前に読める）。
      await jumpToYear(page, 1200);
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(page.getByTestId('save-button')).toHaveText('1200年に錨を作成して保存');
      // 新しい錨で増える保存量の概算が出る（設計書 §A.3 の「費用」）。
      await expect(page.getByTestId('edit-time-badge-note')).toContainText('ファイルが');

      await nameInput.fill('北アアウェン州');
      await page.getByTestId('save-button').click();
      await expect(page.getByTestId('save-message')).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText('名前の変更');

      // 歴史の錨が **1 本増えた**（アアウェン州自身の歴史に 1200 年の錨が追加された。上位領域の歴史には
      // 追加されない）。
      const after = await projectStats(page);
      expect(after.anchorCount).toBe(before.anchorCount + 1);
      // 子の画面にも、その子に関わる錨として 1 行増えている。
      await expect.poll(async () => anchorRowCount(page), { timeout: 15_000 }).toBe(
        rowsAtStart + 1,
      );

      // ③ **0 年へ戻すと元の名前**（0 年の錨は黙って書き換わっていない）。
      await jumpToYear(page, 0);
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(nameInput).toHaveValue(CHILD_NAME);

      await jumpToYear(page, 1200);
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(nameInput).toHaveValue('北アアウェン州');
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }

    // 正準ファイルが 1 バイトも変更されていないことを確認する（コピーを開いた証拠。開発ガイド §
    // 5.48）。
    const canonicalAfter = statSync(canonicalPath);
    expect(canonicalAfter.size).toBe(canonicalBefore.size);
    expect(canonicalAfter.mtimeMs).toBe(canonicalBefore.mtimeMs);
  });

  test('下位領域の錨表には、**その下位領域の錨だけ**が出る（兄弟を直した錨は兄弟の歴史に立つ）', async () => {
    test.setTimeout(180_000);
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-inc2-sibling-'));
    const workingCopy = join(workDir, REAL_DATA_FILE);
    copyFileSync(canonicalPath, workingCopy);

    const { app, page } = await launchAppWithProject(workingCopy);
    try {
      await enterEditMode(page);

      // 兄弟（同じ上位領域の別の下位領域）を 1200 年で改名する。開くときに揃えたので（B58）、1200 年の錨は
      // 兄弟自身の歴史に追加される。
      const before = await projectStats(page);
      await selectFeatureByName(page, '南ケナ州');
      const siblingRows = await anchorRowCount(page);
      expect(siblingRows).toBe(1);

      await jumpToYear(page, 1200);
      await page.getByTestId('sidebar-tab-properties').click();
      const nameInput = page.getByTestId('basic-info').getByLabel('名前');
      await nameInput.fill('南ケナ公国');
      await page.getByTestId('save-button').click();
      await expect(page.getByTestId('statusbar-result')).toContainText('名前の変更');
      await expect.poll(async () => anchorRowCount(page), { timeout: 15_000 }).toBe(
        siblingRows + 1,
      );

      // 増えた錨は 1 本だけ（兄弟の歴史の 1200 年）。上位領域の歴史には立たない。
      expect((await projectStats(page)).anchorCount).toBe(before.anchorCount + 1);

      // **アアウェン州の画面には、その 1200 年の錨は出ない**（兄弟の錨は兄弟の歴史にある）。
      await selectFeatureByName(page, CHILD_NAME);
      const ownRows = await page
        .locator('[data-testid^="anchor-row-"]')
        .allTextContents();
      expect(ownRows).toHaveLength(1);
      expect(ownRows.some((t) => t.includes('1200年'))).toBe(false);

      // 上位領域（デーレ共和国）の錨表にも、1200 年の行は出ない。
      await selectFeatureByName(page, OWNER_NAME);
      const ownerRows = await page
        .locator('[data-testid^="anchor-row-"]')
        .allTextContents();
      expect(ownerRows.some((t) => t.includes('1200年'))).toBe(false);
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('兄弟を先に直しても、過去の年の改名が後ろの錨で巻き戻らない（A1 / 反証 F1）', async () => {
    test.setTimeout(240_000);
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-inc2-carry-'));
    const workingCopy = join(workDir, REAL_DATA_FILE);
    copyFileSync(canonicalPath, workingCopy);
    const canonicalBefore = statSync(canonicalPath);

    const { app, page } = await launchAppWithProject(workingCopy);
    try {
      await enterEditMode(page);
      const nameInput = page.getByTestId('basic-info').getByLabel('名前');

      // ① まず **兄弟** を 2000 年と 3000 年で直す。開くときに揃えたので（B58）、錨は兄弟自身の歴史に
      // 2 本追加され、アアウェン州の歴史には何も追加されない（旧名の写しができる場所が無い）。
      // 一度選んだら選択は年をまたいでも保たれる（名前で選び直すと、改名済みの年では元の名前で
      // 検索できなくなる）。
      await selectFeatureByName(page, '南ケナ州');
      for (const [year, newName] of [[2000, '南ケナ公国'], [3000, '南ケナ王国']] as const) {
        await jumpToYear(page, year);
        await page.getByTestId('sidebar-tab-properties').click();
        await nameInput.fill(newName);
        await page.getByTestId('save-button').click();
        await expect(page.getByTestId('statusbar-result')).toContainText('名前の変更');
      }

      // ② アアウェン州自身に、2000 年・3000 年へ「同じ姿のまま」の錨を作る（B300）。より新しい年の
      // 錨が無いままだと、1000 年の改名がそのまま効くのは当然で、引き継ぎ処理が壊れていても
      // 通ってしまう。改名で作ると旧値と違う値を持つ錨になり引き継ぎはそこで止まるのが正しいため、
      // 同じ姿のままの錨でなければならない。
      await selectFeatureByName(page, CHILD_NAME);
      for (const year of [2000, 3000]) {
        await jumpToYear(page, year);
        await page.getByTestId('sidebar-tab-properties').click();
        await page.getByTestId('create-anchor-here').click();
        await expect(page.getByTestId('statusbar-result')).toContainText('歴史の錨の追加');
      }
      await expect.poll(async () => anchorRowCount(page), { timeout: 10_000 }).toBe(3);

      // ③ そのあと 1000 年でアアウェン州を改名する。押す前の文に、より新しい年の錨（2000 年・3000
      // 年）へも同じ値を入れる旨が表示される。
      await jumpToYear(page, 1000);
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(nameInput).toHaveValue(CHILD_NAME);
      await nameInput.fill('北アアウェン州');
      const save = page.getByTestId('save-button');
      await expect(save).toContainText('1000年に錨を作成して保存');
      await expect(save).toContainText('2000年');
      await expect(save).toContainText('3000年');
      await save.click();
      await expect(page.getByTestId('statusbar-result')).toContainText('名前の変更');

      // ④ 2000 年でも 3000 年でも新しい名前（より新しい年の歴史の錨へ引き継がれた証拠）。
      for (const year of [2000, 3000]) {
        await jumpToYear(page, year);
        await page.getByTestId('sidebar-tab-properties').click();
        await expect(nameInput).toHaveValue('北アアウェン州');
      }

      // ⑤ 1000 年より古い年は元のまま。兄弟の歴史も壊れていない。
      await jumpToYear(page, 0);
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(nameInput).toHaveValue(CHILD_NAME);

      await jumpToYear(page, 2000);
      await selectFeatureByName(page, '南ケナ公国');
      await expect(nameInput).toHaveValue('南ケナ公国');
      await jumpToYear(page, 3000);
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(nameInput).toHaveValue('南ケナ王国');
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }

    const canonicalAfter = statSync(canonicalPath);
    expect(canonicalAfter.size).toBe(canonicalBefore.size);
    expect(canonicalAfter.mtimeMs).toBe(canonicalBefore.mtimeMs);
  });
});
