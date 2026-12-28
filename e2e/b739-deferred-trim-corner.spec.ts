// B739: 1200 年で削り、1300 年の錨も削られるときの切り口の共有。実際のファイルを開き、頂点削除・
// 重なりのダイアログ・頂点移動と年の切り替えで確認する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { fid, history } from '../src/domain/deletion/fixtures';
import { createAggregateFeature, createLeafFeature } from '../src/domain/feature';
import { asRingId, asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { armVertexTool, committedVertices, jumpToYear, launchApp, leaveViewMode, loadProject, openDepthOptions, worldToClient } from './helpers';

type Corner = readonly [string, number, number];
const WEST: Corner = ['v0/0', 0, 0], EAST: Corner = ['v40/0', 40, 0];
const TIP: Corner = ['v40/30', 40, 30], NORTH: Corner = ['v0/30', 0, 30];
const S1: Corner = ['v-1-0', 16, 26], S2: Corner = ['v-2-1', 31, 26];
const S3: Corner = ['v-0-3', 31, 0], S4: Corner = ['v-3-2', 31, -8];
const S5: Corner = ['v-4-3', 18, -8], S6: Corner = ['v-0-2', 17.5294118, 0];
const CHILD = 'f-5-4', DD = 'f-0-0';
const color = createColorInfo(true, '#111111', '#222222', '#333333');

function face(id: string, name: string, ring: string, points: readonly Corner[], child = false, direct = false) {
  const vertices = points.map(([v, lon, lat]) => createVertex(asVertexId(v), { lon, lat }));
  const feature = createLeafFeature(fid(id), createBasicAttributes(name, 0, 9999), color,
    createShape([createTerritoryRing(asRingId(ring), vertices.map(v => v.id))]),
    { ...(child ? { parentId: fid('K') } : {}), ...(direct ? { directDomain: true } : {}) });
  return { features: [feature], vertices };
}

function writeMaterial(): string {
  // 実Appで1100年に州を描いた直後の記録と同じ頂点列。1300年の同じ形の錨を残す。
  const country = face('K', '国', 'r-K', [WEST, EAST, TIP, NORTH]);
  const aggregate = { features: [createAggregateFeature(fid('K'), createBasicAttributes('国', 0, 9999), color)], vertices: [] };
  const child = face(CHILD, '州', 'r-6-5', [S1, S2, S3, S4, S5, S6], true);
  const direct = face(DD, '国 直轄領', 'r-K', [WEST, S6, S1, S2, S3, EAST, TIP, NORTH], true, true);
  const project = { ...buildEmptyProject(), histories: [
    history('K', [{ year: 1000, ...country }, { year: 1100, ...aggregate }, { year: 1300, ...aggregate }]),
    history(CHILD, [{ year: 1100, ...child }]),
    history(DD, [{ year: 1100, end: 1300, ...direct }, { year: 1300, ...direct }]),
  ] };
  const path = test.info().outputPath('b739.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize(project), baseMapImage: new Uint8Array() }));
  return path;
}

async function rightId(page: Page, featureId: string): Promise<string | undefined> {
  return [...await committedVertices(page, featureId)].find(([, p]) =>
    Math.abs(p.lon - 31) < 1e-6 && Math.abs(p.lat - 6.75) < 1e-6)?.[0];
}

test('B739: 両年の切り口を同じ頂点にして、その角を動かすと両年の直轄領が連動する', async () => {
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, writeMaterial())).toBe('loaded');
    await jumpToYear(page, 1200); await leaveViewMode(page);
    await openDepthOptions(page);
    await page.getByTestId('global-depth-slider').fill('1');
    await page.keyboard.press('Escape');
    await page.getByTestId('ledger-expand-K').click();
    await page.getByTestId('feature-list-item-' + DD).click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(DD);
    await armVertexTool(page);
    const corner = await worldToClient(page, { lon: 40, lat: 30 });
    await page.mouse.click(corner.x, corner.y);
    await expect(page.getByTestId('app-active-vertex')).toHaveText('v40/30');
    await page.keyboard.press('Delete');
    await page.getByTestId('vertex-delete-impact-confirm').click();
    const dialog = page.getByTestId('conflict-dialog');
    await expect(dialog).toBeVisible();
    const guide = page.getByTestId('conflict-guide');
    if (await guide.isVisible()) await page.getByTestId('conflict-guide-close').click();
    const choices = dialog.locator('input[type="radio"][data-testid^="policy-"][data-testid$="-' + CHILD + '"]');
    expect(await choices.count()).toBeGreaterThan(0);
    for (const choice of await choices.all()) await choice.check();
    await page.getByTestId('conflict-apply').click();
    await expect(dialog).toHaveCount(0);
    const id = await rightId(page, CHILD);
    expect(id).toBeDefined();
    expect(await rightId(page, DD)).toBe(id);
    await jumpToYear(page, 1300);
    expect(await rightId(page, DD)).toBe(id);
    expect(await rightId(page, CHILD)).toBe(id);
    await jumpToYear(page, 1200);
    await page.getByTestId('feature-list-item-' + CHILD).click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(CHILD);
    await armVertexTool(page);
    const before = await committedVertices(page, CHILD);
    const at = await worldToClient(page, { lon: 31, lat: 6.75 });
    const target = await worldToClient(page, { lon: 27, lat: 6.75 });
    await page.mouse.move(at.x, at.y); await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 8 }); await page.mouse.up();
    // 実機のピクセル丸めがあるので目標の座標との完全一致ではなく、新しい共通頂点と連動した状態で
    // 確認する。
    const moved = async () => [...await committedVertices(page, CHILD)].find(([v, p]) =>
      !before.has(v) && Math.abs(p.lon - 27) < 1 && Math.abs(p.lat - 6.75) < 1);
    await expect.poll(moved).toBeDefined();
    const [newId, newPoint] = (await moved())!;
    expect((await committedVertices(page, DD)).get(newId)).toEqual(newPoint);
    await jumpToYear(page, 1300);
    expect((await committedVertices(page, DD)).get(newId)).toEqual(newPoint);
    expect((await committedVertices(page, CHILD)).get(newId)).toEqual(newPoint);
  } finally {
    await app.close();
  }
});
