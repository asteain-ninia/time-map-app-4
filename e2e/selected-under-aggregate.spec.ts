// 選んだ面が、必ず描く道筋の上位領域の面に隠れない（設計書 §D.6 の規則 3）。
//
// マニュアルの録画（見本 03 ダコタ準州・04 マリ連邦）で当たった不具合の回帰の固定:
//   - 深さ 1 で下位領域を地図で選ぶと、上位領域の和の形がいちばん上に重なり、選んだ面に
//     色が付かない。選んだ面を押し直すと上位領域が選ばれる（見本 03 の再現 C）
//   - 所属変更の「新しい上位領域を作る」で 2 段下になった地物を深さ 0 で選んでいると、
//     途中の上位領域の面が上に重なり、選んだ面に色が付かない（見本 04 の再現 A）
//
// 見え方は **画面の画素** で確かめる。`getDrawnFeatureFills` は id ごとの色の表で、
// 重ね順を持たないので、選んだ面が下に隠れていても通ってしまう。

import { test, expect, type Page } from '@playwright/test';

import { samplePng } from './basemap-image-helpers';
import {
  addInputLayerBox,
  besideSquareX,
  commitFace,
  drawFace,
  armAddAreaTool,
  enterEditMode,
  launchApp,
  openDepthOptions,
  squareCorners,
} from './helpers';

const HALF = 70;

interface Hierarchy {
  readonly parentId: string;
  readonly childId: string;
  /** 下位領域の面の中心（画面座標）。 */
  readonly cx: number;
  readonly cy: number;
}

/**
 * 上位領域 1 つと下位領域 1 つを、実際の追加の操作で作る。
 *
 * 上位領域の面を描いて確定し、その横に下位領域の面を「上位領域」を選んで確定する。
 * 上位領域は集約地物になり、元の形は直轄領になる（FR-36・FR-37）。
 */
async function buildHierarchy(page: Page): Promise<Hierarchy> {
  await armAddAreaTool(page);
  const box = await addInputLayerBox(page);
  const px = box.x + box.width / 2 - HALF - 8;
  const py = box.y + box.height / 2;
  const parentId = await drawFace(page, squareCorners(px, py, HALF), { name: '上の国' });
  const cx = besideSquareX(px, HALF);
  const childId = await commitFace(page, squareCorners(cx, py, HALF), {
    parentIndex: 1,
    name: '下の州',
  });
  expect(childId).not.toBe(parentId);
  return { parentId, childId, cx, cy: py };
}

/** 地物が実際に塗られる色（`#rrggbb`）。選んでいれば選択の色。 */
async function paintedColor(page: Page, featureId: string): Promise<string> {
  return page.evaluate((id) => {
    const e2e = (window as unknown as {
      __E2E__?: { getDrawnFeatureFills: () => Record<string, string> };
    }).__E2E__;
    if (e2e === undefined) throw new Error('__E2E__ not ready');
    return e2e.getDrawnFeatureFills()[id] ?? '';
  }, featureId);
}

/** 窓の各点の画素の色（画面に合成された後の色）。 */
async function pixelsAt(page: Page, points: readonly (readonly [number, number])[]): Promise<number[][]> {
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  const png = await page.screenshot();
  const { pixels } = await samplePng(page, png, points.map(([x, y]) => [Math.round(x * dpr), Math.round(y * dpr)]));
  return pixels.map((p) => p.slice(0, 3));
}

function hexToRgb(hex: string): readonly number[] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (m === null) throw new Error(`不透明な #rrggbb ではない: ${hex}`);
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
}

/**
 * 下位領域の面が、選択の色で塗られているかを確認する。4 つの辺の中央のすぐ内側を調べる。名前は面いっぱいに
 * 大きく表示されるが、横・縦・斜めのどれに配置されても重なるのは多くて 2 か所なので、2 か所が選択の
 * 色ならよい。上位領域の面に隠れていれば、4 か所とも選択の色にならない。
 */
async function expectSelectedPainted(page: Page, h: Hierarchy): Promise<void> {
  const expected = hexToRgb(await paintedColor(page, h.childId));
  const d = HALF * 0.8;
  const probes = [[h.cx, h.cy - d], [h.cx + d, h.cy], [h.cx, h.cy + d], [h.cx - d, h.cy]] as const;
  await expect
    .poll(async () => {
      const got = await pixelsAt(page, probes);
      const selected = got.filter((p) => p.every((c, i) => Math.abs(c - expected[i]!) <= 24));
      return selected.length >= 2 ? 'selected' : got.join(' / ');
    })
    .toBe('selected');
}

async function armSelect(page: Page): Promise<void> {
  await enterEditMode(page);
  const tool = page.getByTestId('tool-edit.select');
  if ((await tool.getAttribute('aria-pressed')) !== 'true') await tool.click();
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
}

test.describe('§D.6 規則 3 — 選んだ面は、必ず描く上位領域の面に隠れない', () => {
  test('深さ 1 で地図から下位領域を選ぶと選択の色で見え、押し直しても選んだまま', async () => {
    const { app, page } = await launchApp();
    try {
      const h = await buildHierarchy(page);
      await armSelect(page);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');

      await openDepthOptions(page);
      await page.getByTestId('global-depth-slider').fill('1');
      await expect(page.getByTestId('global-depth-readout')).toContainText('1');
      await page.keyboard.press('Escape');

      await page.mouse.click(h.cx, h.cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(h.childId);
      await expectSelectedPainted(page, h);

      // 選んでいる面を押し直しても、上位領域へ移らない。
      await page.mouse.click(h.cx, h.cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(h.childId);
    } finally {
      await app.close();
    }
  });

  test('深さ 0 で「新しい上位領域を作る」で 2 段下にした地物は、選択の色で見え、押しても選んだまま', async () => {
    const { app, page } = await launchApp();
    try {
      const h = await buildHierarchy(page);

      // 一覧で下位領域に印を付ける（確定した直後は、選んだ下位領域が見えるよう上位領域の行が
      // 開いている。閉じていれば開く）。
      await page.getByTestId('sidebar-tab-list').click();
      await expect(page.getByTestId(`ledger-row-${h.parentId}`)).toBeVisible();
      const mark = page.getByTestId(`ledger-mark-${h.childId}`);
      if ((await mark.count()) === 0) await page.getByTestId(`ledger-expand-${h.parentId}`).click();
      await expect(mark).toBeVisible();
      await mark.check();

      // 所属変更: 新しい上位領域「連邦」を作り、元の上位領域の下に置く。
      await enterEditMode(page);
      const reparent = page.getByTestId('tool-edit.reparent');
      if ((await reparent.getAttribute('aria-pressed')) === 'true') await reparent.click();
      await reparent.click();
      await expect(reparent).toHaveAttribute('aria-pressed', 'true');
      await page.getByTestId('reparent-confirm').click();
      await page.getByTestId('reparent-parent-create').check();
      await page.getByTestId('reparent-parent-create-name').fill('連邦');
      await page.getByTestId('reparent-parent-create-kind').fill('連邦');
      await page.getByTestId('reparent-create-terminal-under').check();
      await page.getByTestId(`reparent-create-terminal-pick-item-${h.parentId}`).click();
      await page.getByTestId('reparent-options-confirm').click();
      await expect(page.getByTestId('reparent-options-dialog')).toHaveCount(0);

      // 確定の後、移した地物が選ばれたまま（上位領域 → 連邦 → 下位領域 の 2 段下）。
      await expect(page.getByTestId('app-active-feature')).toHaveText(h.childId);
      await expectSelectedPainted(page, h);

      await armSelect(page);
      await page.mouse.click(h.cx, h.cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(h.childId);
    } finally {
      await app.close();
    }
  });
});

/** 所属変更のツールを、変更する地物を選んでいない状態から使い始める。 */
async function armReparentAfresh(page: Page): Promise<void> {
  await armSelect(page);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('app-active-feature')).toHaveText('');
  const reparent = page.getByTestId('tool-edit.reparent');
  await reparent.click();
  await expect(reparent).toHaveAttribute('aria-pressed', 'true');
}

test.describe('要件定義書 原則 11 — 所属変更のツールで地図を押すと、いま描かれている地物が選ばれる', () => {
  test('同じ場所を押しても、深さ 0 では上位領域、深さ 1 では下位領域が対象になる', async () => {
    const { app, page } = await launchApp();
    try {
      const h = await buildHierarchy(page);

      await armReparentAfresh(page);
      await page.mouse.click(h.cx, h.cy);
      await expect(page.getByTestId('reparent-target')).toHaveText(h.parentId);

      await armSelect(page);
      await openDepthOptions(page);
      await page.getByTestId('global-depth-slider').fill('1');
      await expect(page.getByTestId('global-depth-readout')).toContainText('1');
      await page.keyboard.press('Escape');

      await armReparentAfresh(page);
      await page.mouse.click(h.cx, h.cy);
      await expect(page.getByTestId('reparent-target')).toHaveText(h.childId);
    } finally {
      await app.close();
    }
  });
});
