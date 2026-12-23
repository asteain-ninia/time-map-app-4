// B490: 重なりの解決の［適用］の計算が進んでいる間も、［キャンセル］と Esc で取りやめられる。
// 計算は区切りごとに画面へ譲るので、本物のクリックと打鍵が計算の途中に届くことを実アプリで見る。
// 描きかけを持たない操作（面・頂点の移動・頂点の削除・存続期間の編集）では、操作の前の状態へ戻る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { createCoordinate } from '../src/domain/coordinate';
import { history, leafTile, type EntrySpec } from '../src/domain/deletion/fixtures';
import { asRingId, asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence/index';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { RESOLVED_STRINGS } from '../src/ui/conflict/strings';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

import {
  armAddAreaTool,
  drawFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  loadProject,
  openPropertySection,
  worldToClient,
  type ScreenPoint,
} from './helpers';

/** 描く面と重なる面の歴史の錨の数。効く年ごとに重なりを見るので、多いほど計算が長くなる。 */
const ANCHORS = 2000;

function writeProject(other?: ReturnType<typeof leafTile> & { readonly end?: number }): string {
  const entries = Array.from({ length: ANCHORS }, (_, i) => {
    // 描く面と重ならない側の辺だけを、年ごとに少しずつ動かす。
    const tile = leafTile('b', -40, -20, 30 + (i % 50) * 0.1, 40);
    return { year: 1000 + i, features: [tile.feature], vertices: tile.vertices };
  });
  const histories = [history('b', entries)];
  if (other !== undefined) {
    const entry: EntrySpec = { year: 900, features: [other.feature], vertices: other.vertices };
    histories.push(history('a', [other.end === undefined ? entry : { ...entry, end: other.end }]));
  }
  const path = test.info().outputPath('conflict-apply-cancel.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

/** b の左半分に重なる面を描き、優先する側を選ぶ所まで進める。 */
async function openConflict(page: Page): Promise<void> {
  await jumpToYear(page, 1000);
  await enterEditMode(page);
  await armAddAreaTool(page);
  const corners: ScreenPoint[] = [];
  for (const [lon, lat] of [[-100, 60], [-25, 60], [-25, -60], [-100, -60]] as const) {
    const p = await worldToClient(page, { lon, lat });
    corners.push([p.x, p.y]);
  }
  await drawFace(page, corners, { name: '新しい面', waitForSelection: false });
  await expect(page.getByTestId('conflict-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('policy-choice-option').first().locator('input').check();
}

for (const how of ['キャンセルのボタン', 'Esc'] as const) {
  test(`B490: ［適用］の計算が進んでいる間に${how}で取りやめると、描いた点へ戻り、記録は増えない`, async () => {
    const path = writeProject();
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await openConflict(page);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      const cancel = (await page.getByTestId('conflict-cancel').boundingBox())!;
      await page.getByTestId('conflict-apply').click();
      await page.getByTestId('conflict-progress').waitFor({ state: 'visible' });
      if (how === 'Esc') await page.keyboard.press('Escape');
      else await page.mouse.click(cancel.x + cancel.width / 2, cancel.y + cancel.height / 2);

      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText(RESOLVED_STRINGS.cancelledBackToDrawing);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
      // 残りの計算が最後まで走る形だと、この間に記録される。
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
    } finally {
      await app.close();
    }
  });
}

/** 右の辺に切れ込み（先は (-60,0)）があり、b がその切れ込みに立っている面。切れ込みの先を消すと重なる。 */
function notched(): ReturnType<typeof leafTile> {
  const a = leafTile('a', -100, -50, 70, 100);
  if (a.feature.kind !== 'leaf') throw new Error('末端地物のはず');
  const notch = createVertex(asVertexId('v-a-notch'), createCoordinate(-60, 0));
  const ids = a.vertices.map((v) => v.id);
  ids.splice(2, 0, notch.id);
  return {
    feature: { ...a.feature, shape: createShape([createTerritoryRing(asRingId('r-a'), ids)]) },
    vertices: [...a.vertices, notch],
  };
}

async function clientOf(page: Page, lon: number, lat: number): Promise<{ readonly x: number; readonly y: number }> {
  return worldToClient(page, { lon, lat });
}

async function drag(page: Page, from: readonly [number, number], to: readonly [number, number]): Promise<void> {
  const [start, end] = [await clientOf(page, ...from), await clientOf(page, ...to)];
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up();
}

/** a を選び、道具を構える。 */
async function selectA(page: Page, at: readonly [number, number], tool: string): Promise<void> {
  await enterEditMode(page);
  await page.getByTestId('tool-edit.select').click();
  const p = await clientOf(page, ...at);
  await page.mouse.click(p.x, p.y);
  await expect(page.getByTestId('app-active-feature')).toHaveText('a');
  await page.getByTestId(tool).click();
}

/** 描きかけを持たない操作ごとの、重なりの解決の画面が出るまでの手順。 */
const EDITS: readonly {
  readonly name: string;
  readonly year: number;
  readonly other: () => Parameters<typeof writeProject>[0];
  readonly run: (page: Page) => Promise<void>;
}[] = [
  {
    name: '面の移動', year: 1000, other: () => leafTile('a', -100, -10, 40, 20),
    run: async (page) => {
      await selectA(page, [-90, 0], 'tool-edit.move');
      await drag(page, [-90, 0], [-60, 0]);
    },
  },
  {
    name: '頂点の移動', year: 1000, other: () => leafTile('a', -100, 0, 40, 30),
    run: async (page) => {
      await selectA(page, [-90, 10], 'tool-edit.vertex');
      await drag(page, [-60, 30], [-25, 30]);
    },
  },
  {
    name: '頂点の削除', year: 1000, other: notched,
    run: async (page) => {
      await selectA(page, [-90, 0], 'tool-edit.vertex');
      const p = await clientOf(page, -60, 0);
      await page.mouse.click(p.x, p.y);
      await page.keyboard.press('Delete');
      await page.getByTestId('vertex-delete-impact-confirm').click();
    },
  },
  {
    name: '存続期間の編集', year: 950, other: () => ({ ...leafTile('a', -100, -10, 70, 20), end: 990 }),
    run: async (page) => {
      await selectA(page, [-90, 0], 'tool-edit.select');
      await page.getByTestId('sidebar-tab-properties').click();
      await openPropertySection(page, 'anchor-section');
      const clear = page.getByTestId('anchor-interval-end-anchor-a-0-clear');
      if (!(await clear.isVisible())) await page.getByTestId('sidebar-panel-properties').locator('details.anchor-interval > summary').first().click();
      // 取りやめた後は「継続中」の入力が残っているので、もう一度［保存］を押すだけでよい（B29）。
      if (await clear.isEnabled()) await clear.click();
      await page.getByTestId('save-button').click();
    },
  },
];

for (const edit of EDITS) {
  test(`B490: ${edit.name}で［適用］の計算が進んでいる間に取りやめると、記録は増えず、もう一度行うと 1 手で記録される`, async () => {
    const path = writeProject(edit.other());
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, edit.year);
      await edit.run(page);
      const dialog = page.getByTestId('conflict-dialog');
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      if (await page.getByTestId('conflict-guide').isVisible()) await page.getByTestId('conflict-guide-close').click();
      // b を残し、a を削る。
      await page.getByRole('radio', { name: /leaf-b/ }).first().check();
      const cancel = (await page.getByTestId('conflict-cancel').boundingBox())!;
      await page.getByTestId('conflict-apply').click();
      await page.getByTestId('conflict-progress').waitFor({ state: 'visible', timeout: 5_000 });
      await page.mouse.click(cancel.x + cancel.width / 2, cancel.y + cancel.height / 2);
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText(RESOLVED_STRINGS.cancelled);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      // 残りの計算が最後まで走る形だと、この間に記録される。
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');

      await edit.run(page);
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      await page.getByRole('radio', { name: /leaf-b/ }).first().check();
      await page.getByTestId('conflict-apply').click();
      await expect(dialog).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
    } finally {
      await app.close();
    }
  });
}
