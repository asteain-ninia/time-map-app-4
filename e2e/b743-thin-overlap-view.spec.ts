// B743: 海岸線の頂点を 1 つ飛ばして湾を埋める面を描くと、飛ばした頂点の箇所で国の土地とごく細く
// 重なる。重なりの解決画面で、その重なりがどこにあってどれだけ細いかが分かることを確かめる。あわせて、
// 普通の幅の重なりでは従来の見た目のままであること、重なりが何十件あっても小さいウィンドウで［適用］
// ［キャンセル］が押せることも確かめる。`B743_SHOT_DIR` を渡すと、画面の画像をそのフォルダへ保存する
// （渡さなければ撮らない）。

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { createCoordinate } from '../src/domain/coordinate';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature, type LeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex, type Vertex } from '../src/domain/vertex';
import { THIN_OVERLAP_STRINGS } from '../src/ui/conflict/strings';
import { closeGuideIfShown, keepFace } from './conflict-steps';
import { writeProjectFile } from './fixtures/project-file';
import { armAddAreaTool, jumpToYear, launchApp, loadProject, worldToClient, type LonLat } from './helpers';

/** 飛ばす頂点が、両隣を結ぶ線から出ている量（度）。本体の地図を最大まで拡大しても 1px に満たない。 */
const BUMP_DEG = 0.00005;
const SHOT_DIR = process.env['B743_SHOT_DIR'];
/** 検査が作る面の名前（画面の文言ではない）。 */
const COUNTRY_NAME = '湾のある国';
const BAY_NAME = '湾を埋めた面';

/** 明るい塗りと暗い塗り。拡大図は地物の色で塗るので、両方で印と線が読めることを確認する。 */
const FILLS = [
  { key: 'light', fill: '#f3e9c6' },
  { key: 'dark', fill: '#27364d' },
] as const;

/** 面を 1 つ作る。同じ座標の頂点は同じ番号にして、隣の面と共有する。 */
function polygonFace(id: string, name: string, points: readonly LonLat[], fill: string): { feature: LeafFeature; vertices: Vertex[] } {
  const vertices = points.map(([lon, lat]) => createVertex(asVertexId(`v${String(lon)}/${String(lat)}`), createCoordinate(lon, lat)));
  const ring = createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id));
  const color = createColorInfo(false, fill, '#ffd54f', '#333333');
  return { feature: createLeafFeature(asFeatureId(id), createBasicAttributes(name, 1000, 9999), color, createShape([ring])), vertices };
}

const oneYear = (face: { feature: LeafFeature; vertices: Vertex[] }) =>
  history(String(face.feature.id), [{ year: 1000, features: [face.feature], vertices: face.vertices }]);

/** 北へ開いた湾を持つ国。湾の底の海岸に、両隣を結ぶ線から `bump` 度だけ北へ出た頂点がある。 */
function bayCountryFile(fill: string, bump = BUMP_DEG): string {
  const country = polygonFace('C', COUNTRY_NAME, [
    [0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [15, 10 + bump], [10, 10], [10, 30], [0, 30],
  ], fill);
  return writeProjectFile('bay.gimoza', { histories: [oneYear(country)] });
}

/** 東西に並ぶ `count` 個の国。どの国も、北の辺の中ほどに少しだけ北へ出た頂点がある。 */
function rowOfCountriesFile(count: number): string {
  const faces = Array.from({ length: count }, (_, i) => {
    const west = i * 2;
    return polygonFace(`T${String(i)}`, `国${String(i + 1)}`, [
      [west, 0], [west + 2, 0], [west + 2, 10], [west + 1, 10 + BUMP_DEG], [west, 10],
    ], i % 2 === 0 ? '#f3e9c6' : '#27364d');
  });
  return writeProjectFile('row.gimoza', { histories: faces.map(oneYear) });
}

/**
 * 重なったまま保存されたファイル: 海岸の、0.002 度の間にある頂点を飛ばして湾を埋めた面。重なりは
 * 長さ 0.002 度・幅 0.00001 度で、どこまで拡大しても押し分けられないので、読み込みの修復から開く。
 */
function shortOverlapFile(): string {
  const country = polygonFace('C', COUNTRY_NAME, [
    [0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10.002, 10], [10.001, 10.00001], [10, 10], [10, 30], [0, 30],
  ], '#f3e9c6');
  const bay = polygonFace('B', BAY_NAME, [[10, 10], [10.002, 10], [20, 10], [20, 30], [10, 30]], '#27364d');
  return writeProjectFile('short.gimoza', { histories: [oneYear(country), oneYear(bay)] });
}

/** 面を描いて保存する。上位領域は最上位にする（国の中に描いた形として切り取られないように）。 */
async function drawTopLevelFace(page: Page, points: readonly LonLat[], name: string): Promise<void> {
  await armAddAreaTool(page);
  for (const [lon, lat] of points) {
    const at = await worldToClient(page, { lon, lat });
    await page.mouse.click(at.x, at.y);
  }
  await expect(page.getByTestId('add-vertex-count')).toHaveText(String(points.length));
  await page.getByTestId('add-complete').click();
  await page.getByTestId('add-parent').selectOption('');
  await page.getByTestId('add-name').fill(name);
  await page.getByTestId('add-save').click();
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  await closeGuideIfShown(page);
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOT_DIR === undefined || SHOT_DIR === '') return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) });
}

/** ［適用］［キャンセル］が窓の中にあり、押せる所に見えている。 */
async function expectButtonsReachable(page: Page, height: number): Promise<void> {
  for (const id of ['conflict-apply', 'conflict-cancel']) {
    const button = page.getByTestId(id);
    const box = await button.boundingBox();
    expect(box, id).not.toBeNull();
    expect(box!.y, `${id} の上端`).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height, `${id} の下端`).toBeLessThanOrEqual(height);
    // 真ん中の点で、いちばん手前にあるのがそのボタン。
    const front = await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top === el || el.contains(top);
    });
    expect(front, `${id} が手前にある`).toBe(true);
  }
}

/** 細い重なりの説明の部品（図・文・凡例）が、互いに重ならず、選んでいる行の枠からはみ出さない。 */
async function expectThinNoteLaidOut(page: Page): Promise<void> {
  const note = page.locator('[data-testid^="conflict-thin-"][role="group"]');
  await note.scrollIntoViewIfNeeded();
  const frame = (await note.boundingBox())!;
  const ids = ['conflict-thin-caption', 'conflict-thin-figure', 'conflict-thin-notice', 'conflict-thin-legend'];
  for (const optional of ['conflict-thin-stretched', 'conflict-thin-skip-hint']) {
    if ((await page.getByTestId(optional).count()) > 0) ids.push(optional);
  }
  const boxes = await Promise.all(ids.map(async (id) => ({ id, box: (await page.getByTestId(id).boundingBox())! })));
  for (const { id, box } of boxes) {
    expect(box.width, `${id} の幅`).toBeGreaterThan(0);
    expect(box.x, `${id} の左端`).toBeGreaterThanOrEqual(frame.x - 0.5);
    expect(box.x + box.width, `${id} の右端`).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
    expect(box.y, `${id} の上端`).toBeGreaterThanOrEqual(frame.y - 0.5);
    expect(box.y + box.height, `${id} の下端`).toBeLessThanOrEqual(frame.y + frame.height + 0.5);
  }
  for (const [i, p] of boxes.entries()) {
    for (const q of boxes.slice(i + 1)) {
      const apart =
        p.box.x + p.box.width <= q.box.x + 0.5 || q.box.x + q.box.width <= p.box.x + 0.5 ||
        p.box.y + p.box.height <= q.box.y + 0.5 || q.box.y + q.box.height <= p.box.y + 0.5;
      expect(apart, `${p.id} と ${q.id} が重ならない`).toBe(true);
    }
  }
  // 行の枠は、一覧の幅に収まる（横へはみ出して切れない）。
  const list = (await page.locator('.conflict-list').boundingBox())!;
  expect(frame.x + frame.width).toBeLessThanOrEqual(list.x + list.width + 0.5);
}

test.describe('重なりの解決の画面で、見えない細さの重なりの場所と細さが分かる（B743）', () => {
  for (const { key, fill } of FILLS) {
    test(`海岸の頂点を飛ばして湾を埋めると、拡大図と幅と直し方が出る（${key}）@visual`, async () => {
      const path = bayCountryFile(fill);
      const { app, page } = await launchApp();
      try {
        await page.setViewportSize({ width: 1280, height: 800 });
        expect(await loadProject(page, path)).toBe('loaded');
        await jumpToYear(page, 1000);
        await drawTopLevelFace(page, [[10, 10], [20, 10], [20, 30], [10, 30]], BAY_NAME);

        const note = page.locator('[data-testid^="conflict-thin-"][role="group"]');
        await expect(note).toBeVisible();
        // 幅は長さで言う（緯度 0.00005 度は、赤道 40,075 km の惑星で約 5.57 m）。
        await expect(page.getByTestId('conflict-thin-notice')).toHaveText(
          THIN_OVERLAP_STRINGS.noticeSubpixel('5.57 m') + THIN_OVERLAP_STRINGS.atMaxZoomSubpixel,
        );
        await expect(page.getByTestId('conflict-thin-stretched')).toBeVisible();
        await expect(page.getByRole('img', { name: THIN_OVERLAP_STRINGS.figureLabel })).toBeVisible();
        await expect(page.getByTestId('conflict-thin-skipped-vertex')).toHaveCount(1);
        await expect(page.getByTestId('conflict-thin-skip-hint')).toHaveText(
          THIN_OVERLAP_STRINGS.skipHint(BAY_NAME, COUNTRY_NAME, 1),
        );
        await expectThinNoteLaidOut(page);
        await expectButtonsReachable(page, 800);
        await page.getByTestId('conflict-dialog-scroll').evaluate((el) => { el.scrollTop = 0; });
        await shoot(page, `thin-${key}`);

        // 残す側を選んでも説明は残り、［適用］で確定できる。
        await keepFace(page.getByTestId('conflict-rows').locator('li').first(), COUNTRY_NAME);
        await expect(note).toBeVisible();
        await page.getByTestId('conflict-apply').click();
        await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
      } finally {
        await app.close();
      }
    });

    test(`普通の太さの重なりでは、細い重なりの説明を出さない（${key}）@visual`, async () => {
      const path = bayCountryFile(fill);
      const { app, page } = await launchApp();
      try {
        await page.setViewportSize({ width: 1280, height: 800 });
        expect(await loadProject(page, path)).toBe('loaded');
        await jumpToYear(page, 1000);
        await drawTopLevelFace(page, [[10, 5], [20, 5], [20, 30], [10, 30]], BAY_NAME);
        await expect(page.getByTestId('conflict-legend')).toBeVisible();
        await expect(page.locator('[data-testid^="conflict-thin-"]')).toHaveCount(0);
        await expectButtonsReachable(page, 800);
        await shoot(page, `normal-${key}`);
      } finally {
        await app.close();
      }
    });
  }

  test('小さい地図で 1px 以上あっても、輪郭線に隠れる幅の重なりには印と拡大図が出る @visual', async () => {
    // 0.2 度は、小さい地図で約 1.1px。本体の地図では拡大すれば見える。
    const path = bayCountryFile(FILLS[0].fill, 0.2);
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1000);
      await drawTopLevelFace(page, [[10, 10], [20, 10], [20, 30], [10, 30]], BAY_NAME);
      await expect(page.getByTestId('conflict-thin-notice')).toHaveText(
        THIN_OVERLAP_STRINGS.noticeUnderOutline('22.26 km') + THIN_OVERLAP_STRINGS.atMaxZoomVisible,
      );
      await expect(page.getByTestId('conflict-thin-figure')).toBeVisible();
      await expectThinNoteLaidOut(page);
      await page.getByTestId('conflict-dialog-scroll').evaluate((el) => { el.scrollTop = 0; });
      await shoot(page, 'under-outline');
    } finally {
      await app.close();
    }
  });

  test('読み込みの修復でも、短くて細い重なりに印と拡大図が出る @visual', async () => {
    const path = shortOverlapFile();
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      const loading = loadProject(page, path).catch((e: unknown) => String(e));
      await expect(page.getByTestId('repair-dialog')).toBeVisible();
      await page.getByTestId('repair-option-0-choose-subtraction').click();
      await page.getByTestId('repair-apply').click();
      await expect(page.getByTestId('conflict-dialog')).toBeVisible();
      await closeGuideIfShown(page);
      // 緯度 0.00001 度は約 1.11 m。
      await expect(page.getByTestId('conflict-thin-notice')).toHaveText(
        THIN_OVERLAP_STRINGS.noticeSubpixel('1.11 m') + THIN_OVERLAP_STRINGS.atMaxZoomSubpixel,
      );
      await expect(page.getByTestId('conflict-thin-stretched')).toBeVisible();
      // 描き直しの案内は、追加ツールで描いている面にだけ出す。
      await expect(page.getByTestId('conflict-thin-skip-hint')).toHaveCount(0);
      await expectThinNoteLaidOut(page);
      await expectButtonsReachable(page, 800);
      await page.getByTestId('conflict-dialog-scroll').evaluate((el) => { el.scrollTop = 0; });
      await shoot(page, 'short-repair');
      await page.getByTestId('conflict-cancel').click();
      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await loading;
    } finally {
      await app.close();
    }
  });

  test('細い重なりが 24 件あっても、800×600 の窓で文字が重ならず［適用］［キャンセル］が押せる @visual', async () => {
    const path = rowOfCountriesFile(24);
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 800, height: 600 });
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1000);
      await drawTopLevelFace(page, [[0, 10], [48, 10], [48, 20], [0, 20]], '北の国');
      await expect(page.locator('[data-testid^="conflict-row-select-"]')).toHaveCount(24);
      await expect(page.getByTestId('conflict-thin-notice')).toBeVisible();
      await expectThinNoteLaidOut(page);
      await expectButtonsReachable(page, 600);
      await page.getByTestId('conflict-dialog-scroll').evaluate((el) => { el.scrollTop = 0; });
      await shoot(page, 'many-800x600');
      // 説明の全体はウィンドウの高さに収まらないので、説明の上端までスクロールした画面も撮る。
      await page.getByTestId('conflict-thin-caption').evaluate((el) => { el.scrollIntoView({ block: 'start' }); });
      await shoot(page, 'many-800x600-figure');
      // 一覧の行は、隣の行と重ならない。
      const rows = page.locator('[data-testid^="conflict-row-"][data-state]');
      const first = (await rows.nth(0).boundingBox())!;
      const second = (await rows.nth(1).boundingBox())!;
      expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
      // 中ほどと最後の行を選んでも、小さい地図は全体が見えている（B1516）。
      for (const index of [12, 23]) {
        await page.locator('[data-testid^="conflict-row-select-"]').nth(index).click();
        await expect(page.locator('.conflict-preview__canvas')).toBeInViewport({ ratio: 1 });
      }
      await shoot(page, 'many-800x600-last-row');
      // 一覧の下まで送っても、ボタンは下端に残る。
      await page.getByTestId('conflict-dialog-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await expectButtonsReachable(page, 600);
      await page.getByTestId('conflict-cancel').click();
      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
});
