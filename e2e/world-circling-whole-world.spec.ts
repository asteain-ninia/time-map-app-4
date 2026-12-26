// 赤道の北と南の国を結合して、世界の全部を 1 つの国にする（B660）。画面の操作から保存・開き直しまで見る。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence';
import { createShape, createTerritoryRing, POLE_SIDE, type PoleSide } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { OUTLINE_STRINGS } from '../src/ui/property/outline-strings';
import { enterEditMode, jumpToYear, launchApp, loadProject, returnToViewMode, worldToClient } from './helpers';

type LonLat = readonly [number, number];

async function clickAt(page: Page, [lon, lat]: LonLat): Promise<void> {
  const at = await worldToClient(page, { lon, lat });
  await page.mouse.click(at.x, at.y);
}

/** 閲覧のみで、極のすぐ近くと経度 180 度の近くを含むどこをクリックしても、同じ 1 つの国が選ばれる。その番号を返す。 */
async function expectWholeWorld(page: Page): Promise<string> {
  await returnToViewMode(page);
  const owners: string[] = [];
  for (const point of [[0, 89.5], [0, -89.5], [179.5, 0], [-179.5, 40], [30, 0], [30, 50]] as const) {
    await clickAt(page, point);
    owners.push((await page.getByTestId('app-active-feature').textContent()) ?? '');
  }
  expect(new Set(owners).size).toBe(1);
  await expect(page.getByTestId('outline-value')).toHaveText(OUTLINE_STRINGS.wholeWorld);
  return owners[0]!;
}

test('北と南の国を結合すると世界の全部の国になる。極をクリックして選択でき、保存して開き直しても同じ', async () => {
  test.setTimeout(120_000);
  const file = test.info().outputPath('halves.gimoza');
  const vertices = [-120, 0, 120].map((lon, i) => createVertex(asVertexId(`v${String(i)}`), { lon, lat: 0 }));
  const half = (id: string, side: PoleSide, fill: string) => history(id, [{
    year: 1000,
    features: [createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(`国 ${id}`, 0, 1),
      createColorInfo(false, fill, '#405060', '#708090'),
      createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id), undefined, side)]),
    )],
    vertices,
  }]);
  const histories = [half('A', POLE_SIDE.North, '#a0c0e0'), half('B', POLE_SIDE.South, '#e0c0a0')];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, buildTmap({ manifest: serialize({ ...buildEmptyProject(), histories }), baseMapImage: new Uint8Array() }));

  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, file)).toBe('loaded');
    await jumpToYear(page, 1000);
    await enterEditMode(page);
    await page.getByTestId('tool-edit.merge').click();
    await clickAt(page, [40, 50]);
    await clickAt(page, [40, -30]);
    await page.screenshot({ path: test.info().outputPath('1-targets.png') });
    await page.getByTestId('merge-confirm').click();
    await page.getByTestId('merge-property-new').click();
    await page.getByTestId('merge-property-new-name').fill('全土');
    await page.getByTestId('merge-options-confirm').click();
    await expect(page.getByTestId('merge-options-dialog')).toHaveCount(0);
    const whole = await expectWholeWorld(page);
    await page.screenshot({ path: test.info().outputPath('2-whole.png') });

    await enterEditMode(page);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+s');
    await page.getByTestId('overwrite-confirm').click(); // 開いたファイルへの初回の上書き。
    await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', { timeout: 30_000 });
    expect(await loadProject(page, file)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await jumpToYear(page, 1000);
    expect(await expectWholeWorld(page)).toBe(whole);
  } finally {
    await app.close();
  }
});
