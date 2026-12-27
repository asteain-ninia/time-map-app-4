// B477: 重なりの解決・まとめて種別などの画面を閉じた後、Tab キーの移動が画面の先頭のメニューから始まっていた。
// 地図の操作で開いた画面の後は地図から、右サイドバーのボタンで開いた画面の後はそのボタンのあった位置から続く。
// フォーカスはどの要素にも残さないため、確定直後の地図の単一キーと Ctrl+Z は今までどおり効く。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { MENU_ITEM_KIND } from '../src/domain/context-menu/items';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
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

/** 離れた面 a・b と、1500 年から b と同じ所に存在する面 c（b は 1200 年で終わる）。 */
async function open(page: Page): Promise<void> {
  const a = leafTile('a', -40, 0, 10, 10);
  const b = leafTile('b', 0, 0, 10, 10);
  const c = leafTile('c', 0, 0, 10, 10);
  const path = test.info().outputPath('project.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [
        history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        history('b', [{ year: 1000, end: 1200, features: [b.feature], vertices: b.vertices }]),
        history('c', [{ year: 1500, features: [c.feature], vertices: c.vertices }]),
      ],
    }),
    baseMapImage: new Uint8Array(),
  }));
  expect(await loadProject(page, path)).toBe('loaded');
  await enterEditMode(page);
  await jumpToYear(page, 1000);
}

async function clickWorld(page: Page, lon: number, lat: number, button: 'left' | 'right' = 'left'): Promise<void> {
  const p = await worldToClient(page, { lon, lat });
  await page.mouse.click(p.x, p.y, { button });
}

async function answerConflict(page: Page, how: 'apply' | 'cancel'): Promise<void> {
  const dialog = page.getByTestId('conflict-dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('policy-choice-option').first().locator('input').check();
  await page.getByTestId(`conflict-${how}`).click();
  await expect(dialog).toHaveCount(0);
}

/** 面 b を面 a の上へ引いて、重なりの解決を出す。 */
async function dragOntoNeighbour(page: Page): Promise<void> {
  await page.getByTestId('tool-edit.select').click();
  await clickWorld(page, 5, 5);
  await expect(page.getByTestId('app-active-feature')).toHaveText('b');
  await page.getByTestId('tool-edit.move').click();
  const from = await worldToClient(page, { lon: 5, lat: 5 });
  const to = await worldToClient(page, { lon: -32, lat: 7 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/** 地図の右クリックから、印を付けた a・b の種別をまとめて変える画面を出し、答える。 */
async function bulkKindFromMap(page: Page, how: 'confirm' | 'cancel'): Promise<void> {
  await page.getByTestId('tool-edit.select').click();
  for (const id of ['a', 'b']) await page.getByTestId(`ledger-mark-${id}`).click();
  await clickWorld(page, 5, 5, 'right');
  await page.getByTestId('context-menu').locator(`[data-item-kind="${MENU_ITEM_KIND.BulkKindLabel}"]`).click();
  await page.getByTestId('bulk-kind-input').fill('州');
  await page.getByTestId(`bulk-kind-${how}`).click();
  await expect(page.getByTestId('bulk-kind-dialog')).toHaveCount(0);
}

const FROM_MAP: Readonly<Record<string, { readonly run: (page: Page) => Promise<void>; readonly commits: boolean }>> = {
  '面の移動の重なりの解決・適用': {
    run: async (page) => { await dragOntoNeighbour(page); await answerConflict(page, 'apply'); }, commits: true,
  },
  '面の移動の重なりの解決・キャンセル': {
    run: async (page) => { await dragOntoNeighbour(page); await answerConflict(page, 'cancel'); }, commits: false,
  },
  'まとめて種別・確定': { run: (page) => bulkKindFromMap(page, 'confirm'), commits: true },
  'まとめて種別・やめる': { run: (page) => bulkKindFromMap(page, 'cancel'), commits: false },
};

for (const [label, { run, commits }] of Object.entries(FROM_MAP)) {
  test(`B477: ${label}の後、Tab は地図から続き、Ctrl+Z と地図の単一キーも直後に効く`, async () => {
    const { app, page } = await launchApp();
    try {
      await open(page);
      await run(page);
      const canUndo = page.getByTestId('app-can-undo');
      await expect(page.locator('body')).toBeFocused();
      await expect(canUndo).toHaveText(commits ? '1' : '0');
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('map-zoom-in')).toBeFocused();

      // もう一度同じ操作をして、閉じた直後の打鍵を見る。
      await page.getByTestId('map-zoom-in').evaluate((el) => { el.blur(); });
      if (commits) await page.keyboard.press('Control+z');
      await expect(canUndo).toHaveText('0');
      if (label.startsWith('まとめて') && !commits) {
        for (const id of ['a', 'b']) await page.getByTestId(`ledger-mark-${id}`).click();
      }
      await run(page);
      if (commits) {
        await expect(canUndo).toHaveText('1');
        await page.keyboard.press('Control+z');
        await expect(canUndo).toHaveText('0');
      }
      await page.keyboard.press('n');
      await expect(page.getByTestId('tool-edit.vertex')).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await app.close();
    }
  });
}

test('B477: 面の追加の重なりの解決・適用の後、Tab はメニューへ戻らず、Ctrl+Z と地図の単一キーも直後に効く', async () => {
  const { app, page } = await launchApp();
  try {
    await open(page);
    await armAddAreaTool(page);
    const corners: ScreenPoint[] = [];
    for (const [lon, lat] of [[-35, 8], [-15, 8], [-15, -12], [-35, -12]] as const) {
      const p = await worldToClient(page, { lon, lat });
      corners.push([p.x, p.y]);
    }
    await drawFace(page, corners, { name: '新しい面', waitForSelection: false });
    await answerConflict(page, 'apply');
    await expect(page.locator('body')).toBeFocused();
    // ［保存］のあった右サイドバーから続く。
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('sidebar').locator(':focus')).toHaveCount(1);
    await page.locator(':focus').evaluate((el: HTMLElement) => { el.blur(); });
    await page.keyboard.press('Control+z');
    await expect(page.getByTestId('app-can-undo')).toHaveText('0');
    await page.keyboard.press('n');
    await expect(page.getByTestId('tool-edit.vertex')).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
  }
});

test('B477: 存続期間の重なりの解決・適用の後、Tab は押したボタンのあった所から続く', async () => {
  const { app, page } = await launchApp();
  try {
    await open(page);
    await page.getByTestId('feature-list-item-b').click();
    await page.getByTestId('sidebar-tab-properties').click();
    await openPropertySection(page, 'anchor-section');
    const panel = page.getByTestId('sidebar-panel-properties');
    await panel.locator('[data-testid^="anchor-interval-summary-"]').first().click();
    await panel.locator('[data-testid^="anchor-interval-end-"][data-testid$="-clear"]').first().click();
    await page.getByTestId('save-button').click();
    await answerConflict(page, 'apply');
    await expect(page.locator('body')).toBeFocused();
    await page.keyboard.press('Tab');
    // 押したのは［保存］。書類の先頭でなく、その後ろの部品へ進む。
    expect(await page.getByTestId('save-button').evaluate((button) => {
      const next = document.activeElement;
      return next !== null && next !== document.body &&
        (button.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    })).toBe(true);
    await page.locator(':focus').evaluate((el: HTMLElement) => { el.blur(); });
    await page.keyboard.press('Control+z');
    await expect(page.getByTestId('app-can-undo')).toHaveText('0');
  } finally {
    await app.close();
  }
});
