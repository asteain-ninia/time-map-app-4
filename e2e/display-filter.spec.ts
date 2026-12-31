// 表示の絞り込みと強調が、描画・当たり判定・一覧・メニューまで通っていることを実アプリで確かめる。描画の件数は
// 地図と同じ処理を通る `window.__E2E__` の値で見るので、設定が描画まで届かなければ変わらない。

import { test, expect, type Page } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  commitOneFace,
  commitSquareFace,
  drawFace,
  enterEditMode,
  launchApp,
  openDepthOptions,
  squareCorners,
  openDisplayFilter,
} from './helpers';
import { drawnFeatureCount, drawnFeatureFills, waitForE2EHook } from './map-observations';

/** アクティブな地物の頂点の印の数（非表示か未選択なら 0）。 */
async function readVertexHandleCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const e2e = (window as unknown as {
      __E2E__?: { getVertexHandlePositions?: () => readonly unknown[] };
    }).__E2E__;
    return e2e?.getVertexHandlePositions ? e2e.getVertexHandlePositions().length : -1;
  });
}

test.describe('FR-113 — 表示制御フィルタの全結線', () => {
  test('面オフ→描画数減→オン復活 / 右クリック非表示→選択不可→全て再表示 / 不透明度', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await waitForE2EHook(page);

      const { faceId, cx, cy } = await commitOneFace(page);

      // 選んでいる地物は、隠しても地図に残る。描いた直後の面は選ばれたままなので、先に選択を外す。
      await enterEditMode(page);
      await page.mouse.click(cx + 300, cy); // 空き地を押す
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await openDisplayFilter(page);

      const withArea = await drawnFeatureCount(page);
      expect(withArea).toBeGreaterThan(0);

      // --- 1. 種別の面をオフにすると描かれず、戻すと描かれる ---
      const areaToggle = page.getByTestId('display-filter-kind-area');
      await expect(areaToggle).toBeChecked();
      await areaToggle.uncheck();
      await expect.poll(async () => drawnFeatureCount(page)).toBeLessThan(withArea);
      await areaToggle.check();
      await expect.poll(async () => drawnFeatureCount(page)).toBe(withArea);

      // --- 2. 不透明度 ---
      const opacity = page.getByTestId('display-filter-opacity');
      await opacity.evaluate((el) => {
        (el as HTMLInputElement).value = '0.3';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await expect(opacity).toHaveValue('0.3');
      await expect.poll(async () => drawnFeatureCount(page)).toBe(withArea);

      // --- 3. 右クリックの「この地物を非表示」と、全て再表示 ---
      await enterEditMode(page);
      // 隠す前は「頂点」で印が出る（隠したあとと比べる）。
      await page.mouse.click(cx, cy);
      await page.getByTestId('tool-edit.vertex').click();
      await expect.poll(async () => readVertexHandleCount(page)).toBeGreaterThan(0);
      await page.getByTestId('tool-edit.select').click();
      await page.mouse.click(cx, cy, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toBeVisible();
      const hideItem = menu.locator('[data-item-kind="hideFeature"]');
      await expect(hideItem).toBeVisible();
      await expect(hideItem).toHaveText('この地物を非表示');
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await hideItem.click();
      await expect(menu).toHaveCount(0);

      // 隠しても選択は外さない。外すと、右サイドバーが空になって、見ていた地物の情報を失う。
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await expect(page.getByTestId('property-panel')).toBeVisible();
      await expect(page.getByLabel('名前', { exact: true })).toHaveCount(1);
      await expect(page.getByTestId(`ledger-row-${faceId}`)).toHaveAttribute(
        'data-hidden',
        'true',
      );

      await expect.poll(async () => Object.keys(await drawnFeatureFills(page))).toContain(faceId);
      // 地図には描かれるが、ツールの対象から外れる（`isToolTargetVisible`）ので、頂点の印は出ない。印を出すのは「頂点」の
      // ツールなので、選んでから確かめる。
      await page.getByTestId('tool-edit.vertex').click();
      await expect(page.getByTestId('tool-edit.vertex')).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => readVertexHandleCount(page)).toBe(0);
      await page.getByTestId('tool-edit.select').click();

      await page.mouse.click(cx + 300, cy); // 空き地を押す
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect.poll(async () => drawnFeatureCount(page)).toBeLessThan(withArea);
      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText('');

      // 一覧の行は残る。消えると、隠したことを取り消せない。
      await openDisplayFilter(page);
      await expect(page.getByTestId(`feature-list-item-${faceId}`)).toHaveCount(1);
      await expect(page.getByTestId(`ledger-row-${faceId}`)).toHaveAttribute(
        'data-hidden',
        'true',
      );

      const showAll = page.getByTestId('display-filter-show-all');
      await expect(showAll).toBeEnabled();
      await expect(showAll).toContainText('1 件');
      await showAll.click();
      await expect.poll(async () => drawnFeatureCount(page)).toBe(withArea);
      await expect(page.getByTestId(`ledger-row-${faceId}`)).toHaveAttribute(
        'data-hidden',
        'false',
      );
      await enterEditMode(page);
      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
    } finally {
      await app.close();
    }
  });

  // 閉じたパネルが残ってクリックを奪う不具合（教訓 5.56）は閉じた状態でしか見つからず、開いたパネルが何を覆うかは
  // 開いた状態でしか分からないので、両方を走査する。
  test('K-2: 表示 ▾ は開いていても閉じていても、地図の当たりを黙って奪わない', async () => {
    test.setTimeout(180_000);
    const { app, page } = await launchApp();
    try {
      const scan = async (): Promise<string[]> => {
        const b = (await page.getByTestId('map-input-layer').boundingBox())!;
        const out: string[] = [];
        for (let i = 0; i < 5; i += 1) {
          for (let j = 0; j < 5; j += 1) {
            const x = b.x + (b.width * (i + 0.5)) / 5;
            const y = b.y + (b.height * (j + 0.5)) / 5;
            out.push(
              await page.evaluate(
                ({ px, py }) => {
                  const el = document.elementFromPoint(px, py);
                  if (el === null) return 'null';
                  const panel = document.querySelector('[data-testid="option-display-panel"]');
                  if (panel !== null && panel.contains(el)) return 'display-panel';
                  return el.getAttribute('data-testid') ?? el.className.toString();
                },
                { px: x, py: y },
              ),
            );
          }
        }
        return out;
      };

      expect(new Set(await scan())).toEqual(new Set(['map-input-layer']));

      // 覆っているのはパネルそのものだけ（見えない層が奪っていない）。
      await page.getByTestId('option-display-button').click();
      await expect(page.getByTestId('display-filter')).toBeVisible();
      const opened = await scan();
      for (const hit of opened) {
        expect(['map-input-layer', 'display-panel']).toContain(hit);
      }

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('option-display-panel')).toBeHidden();
      expect(new Set(await scan())).toEqual(new Set(['map-input-layer']));
    } finally {
      await app.close();
    }
  });

  // 開いたまま残ると、パネルの中の種別の一覧と件数が古くなる。
  test('表示 ▾ は年・鍵・道具が変わったら閉じる（K-5）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await page.getByTestId('option-display-button').click();
      await expect(page.getByTestId('display-filter')).toBeVisible();
      await enterEditMode(page);
      await expect(page.getByTestId('option-display-panel')).toBeHidden();
    } finally {
      await app.close();
    }
  });

  test('FR-42 N=1 展開 → FR-113 深度フィルタ M=1 で子が隠れる (順次合成)', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await waitForE2EHook(page);

      await armAddAreaTool(page);
      const box = await addInputLayerBox(page);
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      const px = cx - 180;
      await drawFace(page, squareCorners(px, cy, 60));

      // 右の面の上位領域に左の面を選ぶので、左の面が集約地物になる。
      const ccx = cx + 100;
      await commitSquareFace(page, ccx, cy, 60, { parentIndex: 1 });

      // 選んでいる地物と、その上位領域までは必ず描かれるので、選択を外してから数える。
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');

      // 深さ 1 では、集約地物の代わりに下位領域（直轄領と右の面）を描く。
      const n0 = await drawnFeatureCount(page);
      await openDepthOptions(page);
      await page.getByRole('button', { name: '深さを上げる' }).click();
      await expect(page.getByTestId('global-depth-readout')).toContainText('深さ: 1');
      const n1 = await drawnFeatureCount(page);
      expect(n1).toBeGreaterThan(n0);

      // 深さの絞り込みを入れると最初は 0 なので、深さ 1 の下位領域は隠れる。
      await openDisplayFilter(page);
      await page.getByTestId('display-filter-depth-toggle').check();
      const depthInput = page.getByTestId('display-filter-depth');
      await expect(depthInput).toHaveValue('0');
      await expect.poll(async () => drawnFeatureCount(page)).toBeLessThan(n1);
    } finally {
      await app.close();
    }
  });

  test('FR-113 Phase 2: 右クリック強調 → 他が淡くなる / 種別強調 / 重なりは無効化 / 強調をすべて解除', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await waitForE2EHook(page);

      // 重ならない 2 つの面を左右に置き、片方だけが淡くなることを見る。
      const mapInput = page.getByTestId('map-input-layer');
      const m0 = (await mapInput.boundingBox())!;
      const cx = m0.x + m0.width / 2;
      const cy = m0.y + m0.height / 2;
      const leftId = await commitSquareFace(page, cx - 150, cy, 70);
      const rightId = await commitSquareFace(page, cx + 150, cy, 70);
      expect(leftId).not.toBe('');
      expect(rightId).not.toBe(leftId);

      const plain = await drawnFeatureFills(page);
      expect(Object.keys(plain)).toEqual(expect.arrayContaining([leftId, rightId]));

      // --- 1. 右クリックの「この地物を強調」で、もう一方の面が淡くなる ---
      await enterEditMode(page);
      await page.mouse.click(cx - 150, cy, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toBeVisible();
      const emphasize = menu.locator('[data-item-kind="emphasizeFeature"]');
      await expect(emphasize).toBeVisible();
      await expect(emphasize).toHaveText('この地物を強調');
      await expect(emphasize).toBeEnabled();
      await expect(menu.locator('[data-item-kind="unemphasizeFeature"]')).toHaveCount(0);
      // 右クリックは対象を選択するので、選択色の影響を除くために、この状態の色を基準にする。
      const beforeEmphasis = await drawnFeatureFills(page);
      await emphasize.click();
      await expect(menu).toHaveCount(0);

      await expect
        .poll(async () => (await drawnFeatureFills(page))[rightId])
        .not.toBe(beforeEmphasis[rightId]);
      // 強調した面の色は変わらない（選択色を流用しない）。
      expect((await drawnFeatureFills(page))[leftId]).toBe(beforeEmphasis[leftId]);
      // 強調は、何を描くかを変えない。
      expect(Object.keys(await drawnFeatureFills(page)).length).toBe(Object.keys(plain).length);

      // --- 2. もう一度右クリックすると「強調を解除」に入れ替わる ---
      await page.mouse.click(cx - 150, cy, { button: 'right' });
      await expect(menu).toBeVisible();
      const unemphasize = menu.locator('[data-item-kind="unemphasizeFeature"]');
      await expect(unemphasize).toBeVisible();
      await expect(unemphasize).toHaveText('強調を解除');
      await expect(unemphasize).toBeEnabled();
      await expect(menu.locator('[data-item-kind="emphasizeFeature"]')).toHaveCount(0);
      await unemphasize.click();
      await expect(menu).toHaveCount(0);
      await expect
        .poll(async () => (await drawnFeatureFills(page))[rightId])
        .toBe(beforeEmphasis[rightId]);

      // --- 3. パネルで種別を強調する ---
      await openDisplayFilter(page);
      const clearEmphasis = page.getByTestId('display-filter-clear-emphasis');
      await expect(clearEmphasis).toBeDisabled();
      const emphasizeArea = page.getByTestId('display-filter-emphasize-area');
      await expect(emphasizeArea).not.toBeChecked();
      // 左の面が選ばれている状態の色を基準にする。
      const beforeKindEmphasis = await drawnFeatureFills(page);
      await emphasizeArea.check();
      await expect(clearEmphasis).toBeEnabled();
      await expect(page.getByTestId('display-filter-kind-area')).toBeChecked();
      expect(Object.keys(await drawnFeatureFills(page)).length).toBe(Object.keys(plain).length);
      // 両方の面が強調の対象なので、淡くなるものは無く、選択色にもならない。
      await expect
        .poll(async () => (await drawnFeatureFills(page))[rightId])
        .toBe(beforeKindEmphasis[rightId]);
      expect((await drawnFeatureFills(page))[leftId]).toBe(beforeKindEmphasis[leftId]);

      // --- 3b. 種別の強調と重なる個別の強調は、項目は出るが無効になり、理由が付く ---
      await page.mouse.click(cx - 150, cy, { button: 'right' });
      await expect(menu).toBeVisible();
      const overlapped = menu.locator('[data-item-kind="emphasizeFeature"]');
      await expect(overlapped).toBeVisible();
      await expect(overlapped).toBeDisabled();
      await expect(overlapped).toHaveAttribute('title', /強調をすべて解除/);
      await expect(menu.locator('[data-item-kind="hideFeature"]')).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);

      // --- 4. 「強調をすべて解除」 ---
      // 地図を右クリックしたときに表示のパネルが閉じているので、開き直す。
      await openDisplayFilter(page);
      await clearEmphasis.click();
      await expect(emphasizeArea).not.toBeChecked();
      await expect(clearEmphasis).toBeDisabled();
      await expect
        .poll(async () => (await drawnFeatureFills(page))[rightId])
        .toBe(beforeKindEmphasis[rightId]);
      await expect
        .poll(async () => (await drawnFeatureFills(page))[leftId])
        .toBe(beforeKindEmphasis[leftId]);
    } finally {
      await app.close();
    }
  });

  test('Codex F1: an FR-113-hidden leaf is NOT a merge target (raw-leaf tool-acquisition gate)', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await waitForE2EHook(page);

      const mapInput = page.getByTestId('map-input-layer');
      const m0 = (await mapInput.boundingBox())!;
      const cx = m0.x + m0.width / 2;
      const cy = m0.y + m0.height / 2;
      await commitSquareFace(page, cx - 150, cy, 70);
      await commitSquareFace(page, cx + 150, cy, 70);

      await enterEditMode(page);
      await page.mouse.click(cx - 150, cy, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toBeVisible();
      await menu.locator('[data-item-kind="hideFeature"]').click();
      await expect(menu).toHaveCount(0);
      // 選んでいる地物は隠しても描かれるので、選択を外してからツールを選ぶ。
      await expect(page.getByTestId('app-active-feature')).not.toHaveText('');
      await page.mouse.click(cx, cy - 200); // 空き地を押す
      await expect(page.getByTestId('app-active-feature')).toHaveText('');

      const mergeTool = page.getByTestId('tool-edit.merge');
      await expect(mergeTool).toBeEnabled();
      await mergeTool.click();
      await expect(mergeTool).toHaveAttribute('aria-pressed', 'true');
      const targetCount = page.getByTestId('merge-target-count');
      await page.mouse.click(cx - 150, cy); // 隠れている面
      await expect(targetCount).toHaveText('0');
      await page.mouse.click(cx + 150, cy); // 見えている面
      await expect(targetCount).toHaveText('1');
    } finally {
      await app.close();
    }
  });
});
