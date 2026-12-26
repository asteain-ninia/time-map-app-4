// 世界を一周する輪郭（FR-07）を持つ国を、海岸線の 2 点を結ぶ分断線で分ける。画面の操作から保存・開き直しまで見る。
// 土地がどちらの国のものかは、クリックして選べる国で確かめる。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence';
import { createShape, createTerritoryRing, POLE_SIDE } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { ADD_STRINGS } from '../src/ui/add/strings';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, returnToViewMode, worldToClient } from './helpers';

type LonLat = readonly [number, number];

const COAST: readonly LonLat[] = [[-120, 20], [0, 30], [120, 20]];

async function clickAt(page: Page, [lon, lat]: LonLat): Promise<void> {
  const at = await worldToClient(page, { lon, lat });
  await page.mouse.click(at.x, at.y);
}

/** 閲覧のみで `point` をクリックしたときに選ばれる国の番号。 */
async function ownerAt(page: Page, point: LonLat): Promise<string> {
  await clickAt(page, point);
  return (await page.getByTestId('app-active-feature').textContent()) ?? '';
}

/** 切り取った入り江は新しい国、残りは一周する輪郭のままの国 A、海はどちらでもない。 */
async function expectDivided(page: Page): Promise<string> {
  await returnToViewMode(page);
  const sea = await ownerAt(page, [40, -40]);
  for (const rest of [[-90, 60], [40, 80], [150, 60]] as const) expect(await ownerAt(page, rest)).toBe('A');
  await expect(page.getByTestId('outline-value')).toHaveText(ADD_STRINGS.circlingState(POLE_SIDE.North));
  const bay = await ownerAt(page, [40, 45]);
  expect(['A', '', sea]).not.toContain(bay);
  await expect(page.getByTestId('outline-value')).toHaveCount(0);
  return bay;
}

test('一周の国を分断線で分けると、入り江だけが新しい国になる。保存して開き直しても同じ', async () => {
  test.setTimeout(120_000);
  const file = test.info().outputPath('country.gimoza');
  const vertices = COAST.map(([lon, lat], i) => createVertex(asVertexId(`v${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId('A'),
    createBasicAttributes('国 A', 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId('r-A'), vertices.map((v) => v.id), undefined, POLE_SIDE.North)]),
  );
  const histories = [history('A', [{ year: 1000, features: [feature], vertices }])];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, buildTmap({ manifest: serialize({ ...buildEmptyProject(), histories }), baseMapImage: new Uint8Array() }));

  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, file)).toBe('loaded');
    await jumpToYear(page, 1000);
    await enterEditMode(page);
    await page.getByTestId('tool-edit.knife').click();
    await clickAt(page, [-60, 60]);
    await page.screenshot({ path: test.info().outputPath('1-target.png') });
    for (const point of [[10, 0], [10, 65], [70, 65], [70, 0]] as const) await clickAt(page, point);
    await expect(page.getByTestId('knife-cut-count')).toHaveText('4');
    await page.getByTestId('knife-confirm-cut').click();
    await expect(page.getByTestId('knife-inheritor-dialog')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('2-pieces.png') });
    // 既定で元の地物として残るのは、面積の広い、一周するほう。
    await page.getByTestId('knife-confirm-inheritor').click();
    await expect(page.getByTestId('add-property-form')).toBeVisible();
    await page.getByTestId('add-save').click();
    // 元の 3 点と、切り口 2 点・線の角 2 点。
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(7);

    const bay = await expectDivided(page);
    await page.screenshot({ path: test.info().outputPath('3-divided.png') });
    // 切り口 2 点と線の角 2 点を、両側の国が同じ頂点で引く。
    const shared = [...(await committedVertices(page, bay)).keys()];
    expect(shared).toHaveLength(4);
    const cited = await committedVertices(page, 'A');
    expect(shared.filter((id) => !cited.has(id))).toEqual([]);

    await enterEditMode(page);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+s');
    await page.getByTestId('overwrite-confirm').click(); // 開いたファイルへの初回の上書き。
    await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', { timeout: 30_000 });
    expect(await loadProject(page, file)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await jumpToYear(page, 1000);
    expect(await expectDivided(page)).toBe(bay);
  } finally {
    await app.close();
  }
});
