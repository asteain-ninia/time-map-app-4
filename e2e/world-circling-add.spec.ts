// 世界を一周する輪郭（FR-07）を面のツールで描く。点 1 個の円・海岸線・［反対側にする］を、画面の操作から保存・開き直しまで見る。
// 土地の側は、極の近くをクリックして選べるかで確かめる。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import {
  armAddAreaTool,
  committedVertices,
  enterEditMode,
  launchApp,
  loadProject,
  returnToViewMode,
  worldToClient,
} from './helpers';

type LonLat = readonly [number, number];

const NORTH: LonLat = [40, 85];
const SOUTH: LonLat = [40, -85];
/** 東へ一周する海岸線。途中で西へ戻る入り江がある。 */
const COAST: readonly LonLat[] = [
  [-160, 62], [-120, 50], [-80, 66], [-40, 48], [0, 60], [50, 45], [30, 38], [80, 35], [120, 58], [160, 50],
];

async function clickAt(page: Page, [lon, lat]: LonLat): Promise<void> {
  const at = await worldToClient(page, { lon, lat });
  await page.mouse.click(at.x, at.y);
}

/** 名前を付けて保存し、地物の id を返す。 */
async function confirmAs(page: Page, name: string): Promise<string> {
  await page.getByTestId('add-complete').click();
  await page.getByTestId('add-name').fill(name);
  await page.getByTestId('add-save').click();
  await expect(page.getByTestId('add-property-form')).toHaveCount(0);
  await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
  return (await page.getByTestId('app-active-feature').innerText()).trim();
}

/** 北と南の極の近くのうち、クリックして `id` が選ばれるのは `land` の側だけである。 */
async function expectLandAt(page: Page, id: string, land: LonLat, sea: LonLat): Promise<void> {
  await returnToViewMode(page);
  await clickAt(page, sea);
  await expect(page.getByTestId('app-active-feature')).not.toHaveText(id);
  await clickAt(page, land);
  await expect(page.getByTestId('app-active-feature')).toHaveText(id);
}

async function withApp(run: (page: Page, file: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'tmap-e2e-circling-'));
  const file = join(dir, 'circling.gimoza');
  const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: file } });
  try {
    await run(page, file);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function saveAndReopen(page: Page, file: string): Promise<void> {
  await page.getByTestId('statusbar').click();
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', { timeout: 30_000 });
  expect(await loadProject(page, file)).toBe('loaded');
  await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
}

test('点 1 個を置いて［一周の輪郭にする］を押すと、近い極の側が土地になる。保存して開き直しても同じ', async () => {
  test.setTimeout(120_000);
  await withApp(async (page, file) => {
    await armAddAreaTool(page);
    await clickAt(page, [20, -60]);
    await expect(page.getByTestId('add-complete')).toBeDisabled();
    await page.getByTestId('add-circle-world').click();
    await expect(page.getByTestId('option-bar-target')).toHaveText('頂点 1 個・一周（南極側が土地）');
    const id = await confirmAs(page, '南の大陸');
    expect((await committedVertices(page, id)).size).toBe(1);
    await expectLandAt(page, id, SOUTH, NORTH);

    await saveAndReopen(page, file);
    expect((await committedVertices(page, id)).size).toBe(1);
    await expectLandAt(page, id, SOUTH, NORTH);
  });
});

test('海岸線をたどって最初の点に戻ると一周の輪郭になる。極や地図の端に頂点はできず、元に戻す・やり直すが効く', async () => {
  test.setTimeout(120_000);
  await withApp(async (page) => {
    await armAddAreaTool(page);
    for (const point of COAST) await clickAt(page, point);
    await clickAt(page, COAST[0]!);
    await expect(page.getByTestId('add-vertex-count')).toHaveText(String(COAST.length));
    await expect(page.getByTestId('option-bar-target')).toHaveText(
      `頂点 ${String(COAST.length)} 個・一周（北極側が土地）`,
    );
    const id = await confirmAs(page, '北の大陸');
    expect((await committedVertices(page, id)).size).toBe(COAST.length);
    await expectLandAt(page, id, NORTH, SOUTH);

    // 元に戻すは編集モードでだけ効く。
    await enterEditMode(page);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await committedVertices(page, id)).size).toBe(0);
    await page.keyboard.press('Control+y');
    await expect.poll(async () => (await committedVertices(page, id)).size).toBe(COAST.length);
    await expectLandAt(page, id, NORTH, SOUTH);
  });
});

test('確定の前に［反対側にする］を押すと、遠いほうの極の側が土地になる', async () => {
  test.setTimeout(120_000);
  await withApp(async (page) => {
    await armAddAreaTool(page);
    for (const point of COAST) await clickAt(page, point);
    await page.getByTestId('add-flip-circling-side').click();
    await expect(page.getByTestId('option-bar-target')).toContainText('一周（南極側が土地）');
    const id = await confirmAs(page, '海の国');
    await expectLandAt(page, id, SOUTH, NORTH);
  });
});
