// 描きかけと右サイドバーの入力が両方あるときの確認の順、保存が拒否された画面の扱い、押しっぱなしの Enter を実機のキー
// 操作で確認する。細かい組み合わせは単体テスト（src/ui/app-draft-confirm-order.test.tsx）で確認する。
import { mkdirSync, writeFileSync } from 'node:fs';

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { createCoordinate } from '../src/domain/coordinate';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';

type Tile = ReturnType<typeof leafTile>;
type Points = readonly (readonly [number, number])[];

let app: ElectronApplication;
let page: Page;

const named = (tile: Tile, name: string) => ({ ...tile.feature, attributes: { ...tile.feature.attributes, name } });

/** 「エー」は 2000 年に角が 1 つ動く。「ティー」は 2000 年に西半分だけになる。 */
function writeWorld(): string {
  const pair = (id: string, name: string, before: Tile, after: Tile) => history(id, [
    { year: 1000, features: [named(before, name)], vertices: before.vertices },
    { year: 2000, features: [named(after, name)], vertices: after.vertices },
  ]);
  const a = leafTile('a', 0, 0, 20, 20);
  const moved = { ...a, vertices: a.vertices.map((v, i) => (i === 2 ? { ...v, coordinate: createCoordinate(20, 60) } : v)) };
  mkdirSync(test.info().outputDir, { recursive: true });
  const path = test.info().outputPath('confirm-order.gimoza');
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories: [
      pair('a', 'エー', a, moved),
      pair('t', 'ティー', leafTile('t', -160, 20, 40, 30), leafTile('t', -160, 20, 20, 30)),
    ] }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

test.beforeEach(async () => {
  ({ app, page } = await launchApp());
  await loadProject(page, writeWorld());
  await jumpToYear(page, 1500);
  await enterEditMode(page);
});

test.afterEach(async () => { await app.close(); });

const click = (id: string) => page.getByTestId(id).click();
const phase = () => page.getByTestId('add-tool');
/** 右サイドバーの名前の欄（追加の道具の名前の欄が無いとき）。 */
const nameInput = () => page.getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true });
const modals = () => page.locator('[aria-modal="true"]');

async function tapAll(points: Points): Promise<void> {
  for (const [lon, lat] of points) {
    const at = await worldToClient(page, { lon, lat });
    await page.mouse.click(at.x, at.y);
  }
}

/** 面を 1 つ追加して元に戻し、「エー」の名前を打ち替えてから、別の面を 3 点打つ。 */
async function typedNameAndThreePoints(): Promise<void> {
  await click('tool-add.area');
  await tapAll([[-60, 60], [-48, 60], [-48, 72], [-60, 72]]);
  await click('add-complete');
  await page.getByTestId('add-name').fill('先の面');
  await click('add-save');
  await expect(phase()).toHaveAttribute('data-phase', 'idle');
  await click('tool-edit.select');
  await click('menu-edit');
  await page.getByTestId('menu-items-edit').locator('[data-command="edit.undo"]').click();
  await tapAll([[10, 10]]);
  await nameInput().fill('打った名前');
  await click('tool-add.area');
  await tapAll([[60, -5], [72, -5], [72, 7]]);
}

async function toRejected(save: () => Promise<void> = () => click('add-save')): Promise<void> {
  await click('tool-add.area');
  await tapAll([[20, 20], [30, 40], [45, 40], [45, 25]]);
  await click('add-complete');
  await page.getByTestId('add-name').fill('描いた面');
  await save();
  await expect(phase()).toHaveAttribute('data-phase', 'rejected');
}

/** ボタンに焦点を置いて Enter を押し続ける（2 打目からは OS の繰り返しと同じ合図になる）。 */
async function holdEnterOn(id: string): Promise<void> {
  await page.getByTestId(id).focus();
  for (let i = 0; i < 15; i += 1) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(30);
  }
  await page.keyboard.up('Enter');
}

test('メニューの［やり直し］で出る確認は 1 枚で、［続ける］なら点も右サイドバーの名前も残る', async () => {
  await typedNameAndThreePoints();
  await click('menu-edit');
  await page.getByTestId('menu-items-edit').locator('[data-command="edit.redo"]').click();
  await expect(page.getByTestId('add-draft-discard-confirm')).toBeVisible();
  await expect(modals()).toHaveCount(1);
  await click('add-draft-discard-no');
  await expect(modals()).toHaveCount(0);
  await expect(page.getByTestId('add-vertex-count')).toHaveText('3');
  await expect(nameInput()).toHaveValue('打った名前');
});

test('空の名前の欄の Ctrl+Y でも確認は 1 枚ずつ出て、［破棄する］の後に右サイドバーの入力へ戻れる', async () => {
  await typedNameAndThreePoints();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('add-name')).toBeFocused();
  await page.keyboard.press('Control+y');
  await expect(page.getByTestId('add-draft-discard-confirm')).toBeVisible();
  await expect(modals()).toHaveCount(1);
  await click('add-draft-discard-yes');
  await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
  await expect(modals()).toHaveCount(1);
  await click('draft-discard-confirm-cancel');
  await expect(modals()).toHaveCount(0);
  await expect(nameInput()).toHaveValue('打った名前');
});

for (const [how, save] of [
  ['［保存］を押して', () => click('add-save')],
  ['名前の欄の Enter で', () => page.keyboard.press('Enter')],
] as const) test(`${how}断られた画面の Esc は、確認を出さずに点を打つ局面へ戻り、点も名前も残る`, async () => {
  await toRejected(save);
  await page.keyboard.press('Escape');
  await expect(phase()).toHaveAttribute('data-phase', 'drawing');
  await expect(modals()).toHaveCount(0);
  await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
  await click('add-complete');
  await expect(page.getByTestId('add-name')).toHaveValue('描いた面');
});

test('断られた画面で道具を替えても窓を閉じても、先に聞く', async () => {
  await toRejected();
  await click('tool-edit.select');
  await click('add-draft-discard-no');
  await expect(phase()).toHaveAttribute('data-phase', 'rejected');
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });
  await click('unsaved-cancel');
  await click('add-rejected-back');
  await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
});

test('面の追加: 重なりの解決の［キャンセル］で Enter を押し続けても、点を打つ局面に留まる', async () => {
  await click('tool-add.area');
  await tapAll([[-20, 5], [30, 5], [30, 15], [-20, 15]]);
  await click('add-complete');
  await page.getByTestId('add-name').fill('重なる面');
  await click('add-save');
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  await holdEnterOn('conflict-cancel');
  await expect(page.getByTestId('conflict-dialog')).toBeHidden();
  await expect(phase()).toHaveAttribute('data-phase', 'drawing');
  // 指を離してからの 1 打は、ふだんどおり閉じて確定する。
  await page.keyboard.press('Enter');
  await expect(phase()).toHaveAttribute('data-phase', 'propertyForm');
});

test('輪郭の編集: 重なりの解決の［キャンセル］で Enter を押し続けても、確定のボタンが押され直さない', async () => {
  await click('tool-edit.ring');
  await tapAll([[10, 10], [-170, 30], [-110, 30], [-110, 40], [-170, 40]]);
  await expect(page.getByTestId('ring-edit-vertex-count')).toHaveText('4');
  await click('ring-edit-confirm');
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  await holdEnterOn('conflict-cancel');
  await expect(page.getByTestId('conflict-dialog')).toBeHidden();
  await expect(page.getByTestId('ring-edit-tool')).toHaveAttribute('data-flow', 'drafting');
  await expect(page.getByTestId('ring-edit-vertex-count')).toHaveText('4');
});
