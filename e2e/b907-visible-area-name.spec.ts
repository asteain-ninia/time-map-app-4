// B907: 広い土地の中央が画面外に出るまで拡大しても、その土地の名前を実キャンバスで読める。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { APP_FIELD_STRINGS } from '../src/ui/settings/strings';
import { launchApp, jumpToYear, liveCamera, loadProject, worldToClient } from './helpers';

function fixture(): string {
  const points = [[-55, -35], [55, -35], [55, 35], [-55, 35]] as const;
  const ids = points.map((_, i) => asVertexId(`v${i}`));
  const vertices = points.map(([lon, lat], i) => createVertex(ids[i]!, { lon, lat }));
  const feature = createLeafFeature(asFeatureId('country'), createBasicAttributes('王国', 1000, 9999),
    createColorInfo(false, '#d0d0d0', '#bbcccc', '#d0d0d0'),
    createShape([createTerritoryRing(asRingId('country-ring'), ids)]));
  const histories = [history('country', [{ year: 1000, features: [feature], vertices }])];
  const file = test.info().outputPath('wide-country.gimoza');
  mkdirSync(dirname(file), { recursive: true });
  const empty = buildEmptyProject();
  writeFileSync(file, buildTmap({
    manifest: serialize({ ...empty, histories, uiSettings: { ...empty.uiSettings!, project: { ...empty.uiSettings.project, zoomMax: 300 } } }),
    baseMapImage: new Uint8Array(),
  }));
  return file;
}

async function setFit(page: Page, fit: boolean): Promise<boolean> {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
  await page.getByTestId('settings-tab-app').click();
  const checkbox = page.getByLabel(APP_FIELD_STRINGS.fitNamesToArea, { exact: true });
  const before = await checkbox.isChecked();
  await checkbox.setChecked(fit);
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
  return before;
}

// 画面全体が明るい灰色の国で、経緯線や選択枠線がない状態。濃い画素は文字の本体だけである。
async function darkBounds(page: Page): Promise<{ count: number; minX: number; maxX: number; minY: number; maxY: number; width: number; height: number; pale: number }> {
  return page.getByTestId('map-canvas-mount').locator('canvas').first().evaluate((element) => {
    const c = element as HTMLCanvasElement, ctx = c.getContext('2d')!;
    const { width, height } = c, pixels = ctx.getImageData(0, 0, width, height).data;
    let count = 0, pale = 0, minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
      const i = 4 * (y * width + x), r = pixels[i]!, g = pixels[i + 1]!, b = pixels[i + 2]!;
      if (Math.min(r,g,b) >= 170 && pixels[i + 3]! > 200) pale += 1;
      if (Math.max(r,g,b) < 100 && pixels[i + 3]! > 200) {
        count += 1; minX = Math.min(minX,x); minY = Math.min(minY,y); maxX = Math.max(maxX,x); maxY = Math.max(maxY,y);
      }
    }
    return { count, minX, maxX, minY, maxY, width, height, pale };
  });
}

for (const fit of [false, true]) test(`B907: ${fit ? '土地に合わせる' : '一定の大きさの'}名前を拡大・パンの途中でも表示する`, async () => {
  const { app, page } = await launchApp();
  let before: boolean | undefined;
  try {
    before = await setFit(page, fit);
    expect(await loadProject(page, fixture())).toBe('loaded');
    await jumpToYear(page, 1000);
    const grid = page.getByTestId('grid-toggle');
    if (await grid.getAttribute('aria-pressed') === 'true') await grid.click();
    const layer = page.getByTestId('map-input-layer');
    await expect(layer).toHaveAttribute('data-zoom', /.+/u);
    const frame = (await layer.boundingBox())!;
    // 画面の右寄りの土地、経度 30 度をホイールの中心にする。中心経度0は画面外へ出る。
    for (let i = 0; i < 22; i += 1) {
      const cam = await liveCamera(page);
      if (cam.zoom > frame.width / 16 && cam.zoom > frame.height / 16) break;
      const at = await worldToClient(page, { lon: 30, lat: 0 });
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel(0, -360);
      await expect.poll(async () => (await liveCamera(page)).zoom).toBeGreaterThan(cam.zoom);
    }
    const cam = await liveCamera(page);
    // 画面が全部、国の中にあり、元の中心から字が届かないことを実カメラで確かめる。
    expect(cam.centerLon - frame.width / (2 * cam.zoom)).toBeGreaterThan(10);
    expect(cam.centerLon + frame.width / (2 * cam.zoom)).toBeLessThan(55);
    expect(Math.abs(cam.centerLat) + frame.height / (2 * cam.zoom)).toBeLessThan(35);
    const name = async () => {
      const b = await darkBounds(page);
      return b.pale > b.width * b.height * 0.6 && b.count > 20 &&
        b.minX >= 1 && b.maxX < b.width-1 && b.minY >= 1 && b.maxY < b.height-1;
    };
    await expect.poll(name).toBe(true);
    const first = await darkBounds(page);
    const origin = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
    await page.mouse.move(origin.x, origin.y);
    await page.mouse.down();
    await page.mouse.move(origin.x - 20, origin.y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await liveCamera(page)).centerLon).toBeGreaterThan(cam.centerLon);
    await expect.poll(name).toBe(true);
    const next = await darkBounds(page);
    const cssScale = next.width / frame.width;
    // 20px のパンで名前が反対側へ飛ぶことはない。
    expect(Math.abs((next.minX + next.maxX - first.minX - first.maxX) / 2)).toBeLessThan(85 * cssScale);
    await page.getByTestId('map-canvas-mount').locator('canvas').first().screenshot({ path: test.info().outputPath('visible-name.png') });
  } finally {
    try { if (before !== undefined) await setFit(page, before); } finally { await app.close(); }
  }
});

test('B907: 半分以上見える面名は1px端に掛かっても移動や縮小をしない', async () => {
  const { app, page } = await launchApp();
  let before: boolean | undefined;
  try {
    before = await setFit(page, true);
    expect(await loadProject(page, fixture())).toBe('loaded');
    await jumpToYear(page, 1000);
    const grid = page.getByTestId('grid-toggle');
    if (await grid.getAttribute('aria-pressed') === 'true') await grid.click();
    const layer = page.getByTestId('map-input-layer');
    const frame = (await layer.boundingBox())!;
    for (let i = 0; i < 22; i += 1) {
      const cam = await liveCamera(page);
      if (cam.zoom > frame.width / 16 && cam.zoom > frame.height / 16) break;
      const at = await worldToClient(page, { lon: 0, lat: 0 });
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel(0, -360);
      await expect.poll(async () => (await liveCamera(page)).zoom).toBeGreaterThan(cam.zoom);
    }
    const cam = await liveCamera(page);
    await expect.poll(async () => {
      const b = await darkBounds(page);
      return b.pale > b.width*b.height*.6 && b.count > 20 && b.minX > 10 && b.maxX < b.width - 10;
    }).toBe(true);
    const first = await darkBounds(page);
    const dpr = first.width / frame.width;
    const drag = Math.ceil(first.minX / dpr) + 1;
    const middle = { x:frame.x + frame.width/2, y:frame.y + frame.height/2 };
    await page.mouse.move(middle.x,middle.y);
    await page.mouse.down();
    await page.mouse.move(middle.x-drag,middle.y,{steps:5});
    await page.mouse.up();
    await expect.poll(async () => (await liveCamera(page)).centerLon).toBeGreaterThan(cam.centerLon);
    await expect.poll(async () => (await darkBounds(page)).minX).toBeLessThanOrEqual(Math.ceil(2*dpr));
    const after = await darkBounds(page);
    // 端の小さな欠けは許すが、字の高さ・右端は元の大きさと平行移動の結果であること。
    expect(Math.abs((after.maxY-after.minY)-(first.maxY-first.minY))).toBeLessThanOrEqual(Math.ceil(3*dpr));
    expect(Math.abs(after.maxX-(first.maxX-drag*dpr))).toBeLessThanOrEqual(Math.ceil(4*dpr));
  } finally {
    try { if (before !== undefined) await setFit(page,before); } finally { await app.close(); }
  }
});
