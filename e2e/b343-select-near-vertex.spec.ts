// B343（所有者の答え 2026-12-11 の問 25）: 鍵を開けた［選択］で、面情報の境に重ねた線情報や小さい面情報を
// 地図で押して、動かさずに離したら、押した所の地物を選ぶ（近くの頂点を掴まない）。
//
// ［選択］は頂点と辺の印を描かず、掴みもしない（B114。`shell/tools.ts` の `toolShowsVertexHandles`）。左で
// 押すと地図の移動として始まり、動かさずに離したときだけ、押した所の地物を選ぶ（`PointerDispatcher.pointerUp`）。
// この spec はそれを見本の実データで確かめる。比べのため、同じ点を［頂点］の道具で押すと頂点を掴むことも
// 確かめる ―― ［頂点］は頂点を先に見る道具で、この答えの外である。
//
//   - 見本 21（西サハラ）の砂の壁: 2 つの区域の境と同じ座標に重ねた線情報で、頂点が細かい。線の上でいちばん
//     頂点から離れた点でも、頂点は掴む半径（下限 8 画素）の内にある（前提として確かめる）。
//   - 見本 20（カシミール）のシアチェン氷河: 1 度あたり 48 画素ほどの表示で、内側のどの点も輪の頂点が掴む半径の
//     内にある小さい面情報。

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { test, expect, type Page } from '@playwright/test';

import type { FeatureId } from '../src/domain/ids';
import { asFeatureId } from '../src/domain/ids';
import { GRAB_RADIUS_MIN_PX } from '../src/ui/map/grab-radius';
import { clearLinePoint, deepInsidePoint } from './__manual__/line-memo';
import { frameMapAt, openSample, readProjectFile, sampleStartIn } from './__manual__/sample';
import { launchApp, liveCamera, worldToClient, type WorldPos } from './helpers';

/** 鍵を開け、［選択］で `at` を押して離すと `expected` を選び、頂点を掴まない。［頂点］で同じ点を押すと頂点を掴む。 */
async function expectSelectPicksFeature(page: Page, at: WorldPos, expected: FeatureId): Promise<void> {
  await page.getByTestId('mode-view').click();
  await expect(page.getByTestId('app-mode')).toHaveText('edit');
  await expect(page.getByTestId('app-active-tool')).toHaveText('');
  const active = page.getByTestId('app-active-feature');
  const activeVertex = page.getByTestId('app-active-vertex');
  const p = await worldToClient(page, at);
  await page.mouse.click(p.x, p.y);
  await expect(active).toHaveText(expected);
  await expect(activeVertex).toHaveText('');

  // 比べ: ［頂点］の道具で同じ点を押すと、頂点を掴む。
  await page.getByTestId('tool-edit.vertex').click();
  await page.mouse.click(p.x, p.y);
  await expect(activeVertex).not.toHaveText('');
}

function scenarioFiles(): { readonly workDir: string; readonly savedPath: string } {
  const workDir = mkdtempSync(join(tmpdir(), 'gimoza-b343-'));
  return { workDir, savedPath: join(workDir, 'saved.gimoza') };
}

test('B343: 鍵を開けた［選択］で、面の境に重ねた線情報（見本 21 の砂の壁）を押して離すと、その線情報を選ぶ', async () => {
  test.setTimeout(180_000);
  const sampleId = '21-western-sahara';
  const year = 1991;
  const files = scenarioFiles();
  const { app, page } = await launchApp();
  try {
    await openSample(page, files, { sampleId, year, frame: asFeatureId('western-sahara') });
    const pristine = readProjectFile(sampleStartIn(files, sampleId).pristinePath);
    const berm = asFeatureId('berm');
    const pick = clearLinePoint(pristine, year, berm, { west: -17.5, east: -8.5, south: 20.5, north: 28 });
    // 前提: 砂の壁の上でいちばん頂点から離れた点でも、頂点は掴む半径の内にある。
    const { zoom } = await liveCamera(page);
    expect(pick.clearanceDeg * zoom, '押す点からいちばん近い頂点・辺の真ん中まで（画素）').toBeLessThan(GRAB_RADIUS_MIN_PX);
    await expectSelectPicksFeature(page, pick.at, berm);
  } finally {
    await app.close();
  }
});

test('B343: 鍵を開けた［選択］で、小さい面情報（見本 20 のシアチェン氷河）の内側を押して離すと、その面情報を選ぶ', async () => {
  test.setTimeout(180_000);
  const sampleId = '20-kashmir';
  const year = 1984;
  const files = scenarioFiles();
  const { app, page } = await launchApp();
  try {
    await openSample(page, files, { sampleId, year });
    const box = (await page.getByTestId('map-input-layer').boundingBox())!;
    // 見本 20 の録画と同じ寄せ方（東経 72〜81 度・北緯 32〜37.5 度が入る縮尺。1 度あたり 48 画素まで）。
    await frameMapAt(page, { lon: 76.5, lat: 34.8 }, Math.min(48, box.width / 10, box.height / 6.5));
    const pristine = readProjectFile(sampleStartIn(files, sampleId).pristinePath);
    const siachen = asFeatureId('siachen');
    const pick = deepInsidePoint(pristine, year, siachen);
    // 前提: 内側でいちばん辺から離れた点でも、輪は掴む半径の内にある。
    const { zoom } = await liveCamera(page);
    expect(pick.clearanceDeg * zoom, '押す点からいちばん近い辺まで（画素）').toBeLessThan(GRAB_RADIUS_MIN_PX);
    await expectSelectPicksFeature(page, pick.at, siachen);
  } finally {
    await app.close();
  }
});
