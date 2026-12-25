// 作業リストの式の境目を、合成4地物と実際の画面で確かめる。
import { expect, test } from '@playwright/test';
import { enterEditMode, launchApp, loadSyntheticProject } from './helpers';

test('空・壊れた式・0件では作らず、明示的な全件一致では4件を作る', async () => {
  const { app, page } = await launchApp();
  try {
    await loadSyntheticProject(page, 4);
    await enterEditMode(page);
    await page.getByTestId('list-shape-flat').click();
    const expression = page.getByTestId('bundle-expression');
    const make = page.getByTestId('bundle-make');
    const result = page.getByTestId('statusbar-result');
    const nextStep = page.getByTestId('option-bar-next-step');
    const position = page.getByTestId('bundle-position');
    const count = page.getByTestId('unified-list-count');
    await expect(count).toHaveText('4件');
    for (const [source, reason] of [
      ['', '式が空です'],
      ['[', '式の構文が正しくありません'],
      ['(?!)', 'この式に一致する地物がありません'],
    ] as const) {
      await expression.fill(source);
      await make.click();
      await expect(result).toContainText(reason);
      await expect(nextStep).toContainText(reason);
      await expect(position).toHaveCount(0);
      await expect(count).toHaveText('4件');
    }
    await expression.fill('.*');
    await make.click();
    await expect(result).toContainText('4 件の作業リストを作成しました。');
    await expect(nextStep).not.toContainText('この式に一致する地物がありません');
    await expect(position).toHaveText('1 / 4');
    await expect(page.getByTestId('bundle-label')).toHaveText('.*');
    await page.getByTestId('bundle-next').click();
    await expect(position).toHaveText('2 / 4');

    // 0件の作り直しを断っても、作業中の4件と現在位置が失われない。
    await expression.fill('^該当なし$');
    await make.click();
    await expect(result).toContainText('この式に一致する地物がありません');
    await expect(position).toHaveText('2 / 4');
    await expect(page.getByTestId('bundle-label')).toHaveText('.*');
    await page.getByTestId('bundle-only-unfinished').check();
    await expect(count).toHaveText('4 / 4件');
  } finally {
    await app.close();
  }
});
