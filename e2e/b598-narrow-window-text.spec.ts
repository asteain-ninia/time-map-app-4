// B598: ［所属変更を確定］・自動保存の文字・縮尺の距離が、切れたり 2 行に分かれたりしない。
import { expect, test, type Locator, type Page } from '@playwright/test';

import { REPARENT_STRINGS } from '../src/ui/reparent/strings';
import { STATUS_STRINGS } from '../src/ui/shell/strings';

import { enterEditMode, launchApp, loadSyntheticNested, readControlMetrics, resizeWindow } from './helpers';

/** 文字が、コンテナ（既定は要素自身）の表示範囲からはみ出している量（px）。収まっていれば 0 以下。 */
const textOverflow = (locator: Locator, container: string): Promise<number> =>
  locator.evaluate((el, selector) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const box = el.closest(selector)!.getBoundingClientRect();
    return Math.max(
      ...[...range.getClientRects()].flatMap((t) => [
        box.left - t.left,
        t.right - box.right,
        box.top - t.top,
        t.bottom - box.bottom,
      ]),
    );
  }, container);

/** 確定欄のボタンの文字が切れておらず、ボタンが欄の中に収まっている。 */
async function expectCommitFits(page: Page, label: string): Promise<void> {
  const buttons = (await readControlMetrics(page)).controls.filter((m) => m.cls.includes('option-bar__commit-button'));
  expect(buttons.length, label).toBeGreaterThan(0);
  expect(buttons.filter((m) => m.clipped).map((m) => m.text), `${label}: 切れているボタン`).toEqual([]);
  const over = await page.locator('.option-bar__commit').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(over, `${label}: 確定欄からはみ出した幅`).toBeLessThanOrEqual(0);
  for (const button of await page.locator('.option-bar__commit > .option-bar__commit-button').all()) {
    // 文字が枠線に触れず、左右に 3px 以上の余白が残る。
    expect(await textOverflow(button, '.option-bar__commit-button'), label).toBeLessThanOrEqual(-3);
  }
}

for (const size of [
  { width: 800, height: 600 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]) {
  const label = `${String(size.width)}×${String(size.height)}`;

  test(`B598: ${label} で、確定のボタンと自動保存の文字が切れない`, async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(app, page, size.width, size.height);
      await loadSyntheticNested(page, 3);
      await enterEditMode(page);

      const saved = page.getByTestId('statusbar-last-saved');
      await expect(saved).toContainText('自動保存は待機中');
      expect(await textOverflow(saved, '.statusbar__frame'), `${label}: 自動保存の文字`).toBeLessThanOrEqual(0.5);
      // いちばん長い組み合わせ（保存した時刻と、書けなかった断り書き）に替えて測る。2 行になるので、文字の
      // ボックスの上下の余白が 1px 未満だけ行の外へはみ出す（字形は切れない）。
      await saved.evaluate((el, text) => {
        el.querySelector('.statusbar__saved-text')!.firstChild!.textContent = text.time;
        el.querySelector('.statusbar__saved-note')!.textContent = text.note;
      }, { time: `${STATUS_STRINGS.lastSavedPrefix}23:59`, note: STATUS_STRINGS.autoSaveFailed });
      expect(await textOverflow(saved, '.statusbar__frame'), `${label}: 書けなかった断り書き`).toBeLessThanOrEqual(1);

      await page.getByTestId('tool-edit.reparent').click();
      await expect(page.getByTestId('reparent-confirm')).toHaveText(REPARENT_STRINGS.confirm);
      await expectCommitFits(page, `${label} 所属`);
      // ツールの名前も、枠の中に収まっている。
      const name = page.getByTestId('option-bar-tool');
      expect(await textOverflow(name, '.option-bar__tool')).toBeLessThanOrEqual(0);
    } finally {
      await app.close();
    }
  });

  test(`B598: ${label} で、どの倍率でも縮尺の距離が 1 行で出る`, async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(app, page, size.width, size.height);
      const distance = page.getByTestId('map-scale-bar-label');
      const seen = new Set<string>();
      for (let i = 0; i < 16; i += 1) {
        const lines = await distance.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return { text: el.textContent, tops: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size };
        });
        expect(lines.tops, `${label}: 「${lines.text}」の行数`).toBe(1);
        seen.add(lines.text);
        await page.getByTestId('map-zoom-in').click();
      }
      // 倍率が変わらなければ、上の確認は 1 つの距離しか見ていない。
      expect(seen.size).toBeGreaterThan(3);
    } finally {
      await app.close();
    }
  });
}
