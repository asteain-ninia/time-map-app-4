// 世界の全部が 1 つの国（B660）。赤道の北と南の国の結合で作り、分割と、一周する穴の追加で編集する。画面の操作から
// 保存・開き直しまで見る。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { serialize, type FeatureHistory } from '../src/domain/persistence';
import { createShape, createTerritoryRing, POLE_SIDE, type PoleSide } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { ADD_STRINGS } from '../src/ui/add/strings';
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

/** 記録 `histories` だけのファイルを開き、存在する年へ移って `run` を行う。 */
async function withFile(histories: readonly FeatureHistory[], run: (page: Page, file: string) => Promise<void>): Promise<void> {
  const file = test.info().outputPath('world.gimoza');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, buildTmap({ manifest: serialize({ ...buildEmptyProject(), histories }), baseMapImage: new Uint8Array() }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, file)).toBe('loaded');
    await jumpToYear(page, 1000);
    await run(page, file);
  } finally {
    await app.close();
  }
}

async function saveAndReopen(page: Page, file: string): Promise<void> {
  await enterEditMode(page);
  await page.getByTestId('statusbar').click();
  await page.keyboard.press('Control+s');
  await page.getByTestId('overwrite-confirm').click(); // 開いたファイルへの初回の上書き。
  await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', { timeout: 30_000 });
  expect(await loadProject(page, file)).toBe('loaded');
  await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
  await jumpToYear(page, 1000);
}

test('北と南の国を結合すると世界の全部の国になる。極をクリックして選択でき、保存して開き直しても同じ', async () => {
  test.setTimeout(120_000);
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
  await withFile(histories, async (page, file) => {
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

    await saveAndReopen(page, file);
    expect(await expectWholeWorld(page)).toBe(whole);
  });
});

test('世界の全部の国を、閉じた線で分割し、一周する穴を追加できる。保存して開き直しても同じ', async () => {
  test.setTimeout(120_000);
  const whole = history('A', [{
    year: 1000,
    features: [createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('国 A', 0, 1),
      createColorInfo(false, '#a0c0e0', '#405060', '#708090'),
      createShape([createTerritoryRing(asRingId('r-A'), [], undefined, POLE_SIDE.North)]),
    )],
    vertices: [],
  }]);
  await withFile([whole], async (page, file) => {
    const ownerAt = async (point: LonLat): Promise<string> => {
      await clickAt(page, point);
      return (await page.getByTestId('app-active-feature').textContent()) ?? '';
    };
    const outline = page.getByTestId('outline-value');

    await enterEditMode(page);
    await page.getByTestId('tool-edit.knife').click();
    for (const point of [[0, -60], [-40, -10], [20, -10], [20, 30], [-40, 30], [-40, -10]] as const) await clickAt(page, point);
    await page.getByTestId('knife-confirm-cut').click();
    await page.screenshot({ path: test.info().outputPath('1-pieces.png') });
    await page.getByTestId('knife-confirm-inheritor').click();
    await page.getByTestId('add-name').fill('新しい国');
    await page.getByTestId('add-save').click();
    await expect(page.getByTestId('add-name')).toHaveCount(0);
    await returnToViewMode(page);
    const inner = await ownerAt([-10, 10]);
    const outer = await ownerAt([120, 0]);
    expect(inner).not.toBe(outer);
    for (const point of [[0, 89.5], [0, -89.5], [179.5, 40]] as const) expect(await ownerAt(point)).toBe(outer);
    await expect(outline).toHaveText(OUTLINE_STRINGS.wholeWorldWithHoles(1));

    await enterEditMode(page);
    await page.getByTestId('tool-edit.ring').click();
    for (const point of [[120, 0], [-120, 60], [0, 65], [120, 60]] as const) await clickAt(page, point);
    await page.getByTestId('ring-edit-confirm').click();
    const expectSea = async (): Promise<void> => {
      await returnToViewMode(page);
      expect(await ownerAt([120, 0])).toBe(outer);
      await expect(outline).toHaveText(ADD_STRINGS.circlingState(POLE_SIDE.South));
      expect(await ownerAt([0, -89.5])).toBe(outer);
      expect(await ownerAt([-10, 10])).toBe(inner);
      expect([outer, inner]).not.toContain(await ownerAt([60, 80]));
    };
    await expectSea();
    await page.screenshot({ path: test.info().outputPath('2-sea.png') });
    await saveAndReopen(page, file);
    await expectSea();
  });
});
