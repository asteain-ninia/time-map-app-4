// 描きかけと右サイドバーの入力が両方あるときの確認の順、保存が拒否された画面の扱い、押しっぱなしの Enter を実機のキー
// 操作で確認する。細かい組み合わせは単体テスト（src/ui/app-draft-confirm-order.test.tsx）で確認する。

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { createCoordinate } from '../src/domain/coordinate';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { ADD_STRINGS } from '../src/ui/add/strings';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { STATUS_STRINGS } from '../src/ui/shell/strings';
import { enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';
import { writeProjectFile } from './fixtures/project-file';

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
  return writeProjectFile('confirm-order.gimoza', { histories: [
      pair('a', 'エー', a, moved),
      pair('t', 'ティー', leafTile('t', -160, 20, 40, 30), leafTile('t', -160, 20, 20, 30)),
    ] });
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
/** 追加の名前欄が開いている間も、選んだ地物の入力欄は隠して保持される。 */
const nameInput = () => page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true });
const modals = () => page.locator('[aria-modal="true"]');

async function tapAll(points: Points): Promise<void> {
  for (const [lon, lat] of points) {
    const at = await worldToClient(page, { lon, lat });
    await page.mouse.click(at.x, at.y);
  }
}

/** 面を 1 つ追加して元に戻し、「エー」の名前を打ち替える（保存しない）。 */
async function typedNameWithRedo(): Promise<void> {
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
  await expect(page.getByTestId('app-can-redo')).toHaveText('1');
}

async function drawThreePoints(): Promise<void> {
  await click('tool-add.area');
  await tapAll([[60, -5], [72, -5], [72, 7]]);
}

async function typedNameAndThreePoints(): Promise<void> {
  await typedNameWithRedo();
  await drawThreePoints();
}

/** 点を置く段階ではやり直せないので、輪郭を閉じて空の名前欄から Ctrl+Y を押す。 */
async function redoFromAddName(): Promise<void> {
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('add-name')).toBeFocused();
  await expect(phase()).toHaveAttribute('data-phase', 'propertyForm');
  await page.keyboard.press('Control+y');
}

async function toRejected(save: () => Promise<void> = () => click('add-save')): Promise<void> {
  await click('tool-add.area');
  await tapAll([[20, 20], [30, 40], [45, 40], [45, 25]]);
  await click('add-complete');
  await page.getByTestId('add-name').fill('描いた面');
  await save();
  await expect(phase()).toHaveAttribute('data-phase', 'rejected');
}

/** ボタンにフォーカスを当てて Enter キーを押し続ける（2 回目からは OS のキーリピートと同じ入力になる）。 */
async function holdEnterOn(id: string): Promise<void> {
  await page.getByTestId(id).focus();
  for (let i = 0; i < 15; i += 1) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(30);
  }
  await page.keyboard.up('Enter');
}

test('空の名前の欄の Ctrl+Y で出る確認は 1 枚で、［続ける］なら点も右サイドバーの名前も残る', async () => {
  await typedNameAndThreePoints();
  await redoFromAddName();
  await expect(page.getByTestId('add-draft-discard-confirm')).toBeVisible();
  await expect(modals()).toHaveCount(1);
  await click('add-draft-discard-no');
  await expect(modals()).toHaveCount(0);
  await expect(phase()).toHaveAttribute('data-phase', 'propertyForm');
  await expect(page.getByTestId('add-name')).toHaveValue('');
  await expect(page.getByTestId('add-vertex-count')).toHaveText('3');
  await expect(page.getByTestId('option-bar-target')).toHaveText(ADD_STRINGS.targetVerticesConfirmed(3));
  await expect(nameInput()).toHaveValue('打った名前');
});

for (const { label, draw, count, points } of [
  { label: '面の追加', draw: drawThreePoints, count: 'add-vertex-count', points: '3' },
  { label: '分割', draw: async () => {
    await click('tool-edit.knife');
    await tapAll([[10, 25], [10, -5]]);
  }, count: 'knife-point-count', points: '2' },
] as const) test(`${label}: 点を置いている間はメニューの［やり直し］が押せず、確認も出ず両方の入力が残る`, async () => {
  await typedNameWithRedo();
  await draw();
  await expect(page.getByTestId(count)).toHaveText(points);
  await click('menu-edit');
  const menu = page.getByTestId('menu-items-edit');
  const redo = menu.locator('[data-command="edit.redo"]');
  await expect(redo).toBeDisabled();
  await expect(redo).toHaveAttribute('aria-disabled', 'true');
  await expect(redo.locator('xpath=..')).toHaveAttribute('title', STATUS_STRINGS.redoWhileDrawing);
  // 無効なボタンにも吹き出しで理由が出ることを、実際にマウスを乗せて見る。
  await redo.hover();
  await expect(menu.getByTestId('tooltip-bubble').filter({ hasText: STATUS_STRINGS.redoWhileDrawing })).toBeVisible();
  // locator.click() は無効なボタンを待ち続ける。実際のマウス操作でその位置をクリックし、確認が
  // 表示されないことを確かめる。
  const box = (await redo.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(modals()).toHaveCount(0);
  await expect(page.getByTestId(count)).toHaveText(points);
  await expect(nameInput()).toHaveValue('打った名前');
  await expect(page.getByTestId('app-active-feature')).toHaveText('a');
  await expect(page.getByTestId('app-can-redo')).toHaveText('1');
});

test('空の名前の欄の Ctrl+Y でも確認は 1 枚ずつ出て、［破棄する］の後に右サイドバーの入力へ戻れる', async () => {
  await typedNameAndThreePoints();
  await redoFromAddName();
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
