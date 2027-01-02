// 右サイドバーに一覧と「選んだ地物」の欄が表示され、地物を選ぶと、その欄の中に基本情報の入力欄が見えることを
// 確かめる（HB-3: 右サイドバーが空で、欄が画面の下にスタイルなしで並ぶ）。面を 1 つ実際に追加して確認する。
// サイドバーの基準画像（`toHaveScreenshot`）で、空・スタイルなしの状態に戻っていないかも確認する。

import { test, expect } from '@playwright/test';

import { commitOneFace, launchApp, openPropertySection } from './helpers';

test.describe('HB-3: 右サイドバーにプロパティ/地物/イベントパネルが結線される', () => {
  test('the sidebar mounts the three panels and the PropertyPanel is inside it', async () => {
    const { app, page } = await launchApp();
    try {
      const sidebar = page.getByTestId('sidebar');
      await expect(sidebar).toBeVisible();

      // The property panel is mounted INSIDE the sidebar's properties panel — not
      // leaked to the page bottom (the HB-3 symptom). The default active section is
      // プロパティ, so it is visible on boot.
      const propertiesPanel = page.getByTestId('sidebar-panel-properties');
      const propertyPanel = propertiesPanel.getByTestId('property-panel');
      await expect(propertyPanel).toBeVisible();

      // The unified list + both mode toggles (現在時刻 / 通史) are mounted in the panel.
      const listPanel = page.getByTestId('sidebar-panel-list');
      await expect(listPanel.getByTestId('list-mode-current')).toBeAttached();
      await expect(listPanel.getByTestId('list-mode-history')).toBeAttached();
      await expect(listPanel.getByTestId('unified-list')).toBeAttached();
    } finally {
      await app.close();
    }
  });

  test('selecting a feature shows the PropertyPanel fields visible in the sidebar', async () => {
    const { app, page } = await launchApp();
    try {
      // Commit one real 面 through the live add flow; the live selection
      // re-resolves to it (app-active-feature marker becomes non-empty).
      await commitOneFace(page);

      // The property panel re-resolved to the committed feature: its basic-info
      // form (a field host) is now VISIBLE inside the sidebar properties panel,
      // not at the page bottom.
      const propertiesPanel = page.getByTestId('sidebar-panel-properties');
      const basicInfo = propertiesPanel.getByTestId('basic-info');
      await expect(basicInfo).toBeVisible();

      // A concrete editable field is visible (proof the fields render, not just a
      // guidance message) — the 名前 input.
      const nameField = basicInfo.getByLabel('名前');
      await expect(nameField).toBeVisible();
    } finally {
      await app.close();
    }
  });

  // 素性欄に横スクロールバーが出ないこと。jsdom では測れない（レイアウトが無く矩形が常に 0、開発ガイド §5.49）。
  // fieldset は既定で `min-inline-size: min-content` を持つので、中身の幅まで広がって欄からはみ出す
  // （`.style-section__color`）。画像ではなく寸法で確認する（基準画像には不具合が写ったまま固定されうるため）。
  test('素性欄に横スクロールが出ない（畳んだ状態でも開いた状態でも）', async () => {
    const { app, page } = await launchApp();
    try {
      await commitOneFace(page);
      const propertiesPanel = page.getByTestId('sidebar-panel-properties');
      const panel = propertiesPanel.getByTestId('property-panel');
      await expect(panel).toBeVisible();

      const overflow = async (): Promise<{ scrollWidth: number; clientWidth: number }> =>
        panel.evaluate((el) => ({
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        }));

      const collapsed = await overflow();
      expect(collapsed.clientWidth).toBeGreaterThan(0);
      expect(collapsed.scrollWidth).toBeLessThanOrEqual(collapsed.clientWidth);

      // 節を全部開いても収まる（見た目の節に色見本とスライダーが入る）。
      for (const id of ['style-section', 'anchor-section', 'detail-document-section']) {
        await openPropertySection(page, id);
      }
      const opened = await overflow();
      expect(opened.scrollWidth).toBeLessThanOrEqual(opened.clientWidth);
    } finally {
      await app.close();
    }
  });

  test('visual regression: the empty sidebar renders its chrome (not blank)', { tag: '@visual' }, async () => {
    const { app, page } = await launchApp();
    try {
      // Let post-mount layout + first paint settle so the capture is stable.
      await page.waitForTimeout(1000);
      const sidebar = page.getByTestId('sidebar');
      await expect(sidebar).toBeVisible();
      // Baseline-compare the empty sidebar region (tabs + guidance). A blank /
      // unstyled sidebar (HB-3) would differ from this baseline.
      await expect(sidebar).toHaveScreenshot('sidebar-empty.png', {
        maxDiffPixelRatio: 0.02,
      });
    } finally {
      await app.close();
    }
  });

  test('visual regression: the populated property panel is styled (basic-info visible)', { tag: '@visual' }, async () => {
    const { app, page } = await launchApp();
    try {
      // Commit one 面 so the property panel renders its full chrome — the
      // basic-info form + style + anchor sections. This baseline guards against those styles being dropped.
      await commitOneFace(page);
      const propertiesPanel = page.getByTestId('sidebar-panel-properties');
      await expect(propertiesPanel.getByTestId('basic-info')).toBeVisible();
      await page.waitForTimeout(500);
      await expect(propertiesPanel).toHaveScreenshot('sidebar-property-populated.png', {
        maxDiffPixelRatio: 0.02,
      });
    } finally {
      await app.close();
    }
  });
});
