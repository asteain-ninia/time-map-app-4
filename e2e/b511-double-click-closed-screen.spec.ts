// B511: 画面を閉じるボタンをダブルクリックしても、2 回目は下の画面にも次の確認にも届かない。
//
// 本物のマウスのダブルクリックで見る。真下に何があるかは画面ごとに違うので、2 回目の合図が文書へ 1 つも
// 届かないことを全部の画面で数え、動く部品（時間軸のつまみ・地図の［全体］）の上では年と地図も見る。

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';
import { SURVEY_STRINGS } from '../src/ui/survey/strings';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import { openSettingsAndReplace, stubImagePicker, writePng } from './basemap-image-helpers';
import {
  armAddAreaTool,
  armVertexTool,
  commitOneFace,
  commitSquareFace,
  DEFAULT_FACE_HALF,
  drawFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  leaveViewMode,
  liveCamera,
  loadProject,
  loadSyntheticAnchors,
  loadSyntheticNested,
  openPreSaveBoard,
  openSurveyCoords,
  openVertexCandidatesOnTinySquare,
  railView,
  worldToClient,
  type ScreenPoint,
} from './helpers';

let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  ({ app, page } = await launchApp());
  await page.setViewportSize({ width: 1280, height: 800 });
});

test.afterEach(async () => { await app.close(); });

const click = (id: string): Promise<void> => page.getByTestId(id).click();
const modals = (): Locator => page.locator('[aria-modal="true"]');

/** 面 b と、集約地物 w（下位領域 e）。`overlapping` なら b に重なる面 c も居て、開くと修復を聞かれる。 */
function writeProject(overlapping = false): string {
  const b = leafTile('b', -40, -20, 30, 40);
  const e = leafTile('e', 10, -20, 30, 40, 'w');
  const c = leafTile('c', -20, -20, 20, 40);
  const path = test.info().outputPath('double-click.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [
        history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
        history('w', [{ year: 1000, features: [aggregate('w', ['e'])], vertices: [] }]),
        history('e', [{ year: 1000, features: [e.feature], vertices: e.vertices }]),
        ...(overlapping ? [history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }])] : []),
      ],
    }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

async function openProject(): Promise<void> {
  expect(await loadProject(page, writeProject())).toBe('loaded');
  await jumpToYear(page, 1000);
  await enterEditMode(page);
}

async function tap(lon: number, lat: number): Promise<void> {
  const p = await worldToClient(page, { lon, lat });
  await page.mouse.click(p.x, p.y);
}

/** b をまたぐ四角を描いて［保存］し、重なりの解決の画面を出す。 */
async function openConflictByDrawing(): Promise<void> {
  await openProject();
  await armAddAreaTool(page);
  const corners: ScreenPoint[] = [];
  for (const [lon, lat] of [[-100, 60], [-25, 60], [-25, -60], [-100, -60]] as const) {
    const p = await worldToClient(page, { lon, lat });
    corners.push([p.x, p.y]);
  }
  await drawFace(page, corners, { name: '新しい面', waitForSelection: false });
}

/** b を動かして e に重ね、重なりの解決の画面を出す（描きかけの無い操作）。 */
async function openConflictByMoving(): Promise<void> {
  await openProject();
  await click('tool-edit.select');
  await tap(-25, 0);
  await expect(page.getByTestId('app-active-feature')).toHaveText('b');
  await click('tool-edit.move');
  const [from, to] = [await worldToClient(page, { lon: -25, lat: 0 }), await worldToClient(page, { lon: 5, lat: 0 })];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

async function menu(name: string, command: string): Promise<void> {
  await click(`menu-${name}`);
  await page.getByTestId(`menu-items-${name}`).locator(`[data-command="${command}"]`).click();
}

/** 確定済みの未保存の変更を 1 つ作る（一覧で b の名前を変える）。 */
async function renameB(): Promise<void> {
  await openProject();
  await tap(-25, 0);
  await page.getByTestId('ledger-scroller').press('F2');
  await page.getByTestId('ledger-name-input-b').fill('変えた名前');
  await page.getByTestId('ledger-name-input-b').press('Enter');
  await expect(page.getByTestId('app-identity-dirty-slot')).toHaveAttribute('data-dirty', 'true');
}

async function drawThreePoints(cx: number, cy: number): Promise<void> {
  await armAddAreaTool(page);
  for (const [dx, dy] of [[0, 0], [60, 0], [60, 60]] as const) await page.mouse.click(cx + dx, cy + dy);
  await expect(page.getByTestId('add-vertex-count')).toHaveText('3');
}

/** 右サイドバーの名前を打ち替える（確定しない）。 */
async function typeName(faceId: string): Promise<void> {
  await click('tool-edit.select');
  await click('sidebar-tab-list');
  await click(`feature-list-item-${faceId}`);
  await click('sidebar-tab-properties');
  await page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel).fill('入力中');
}

/** 2 枚目の面を追加して取り消し、［やり直し］を押せるようにする。 */
async function drawSecondFaceAndUndo(cx: number, cy: number): Promise<void> {
  await commitSquareFace(page, cx, cy, 30);
  await menu('edit', 'edit.undo');
}

/** 設定で年の上限を見ている年（1500 年）より古くし、色の一覧にも 1 色足して保存する。描きかけと入力の両方が失われる。 */
async function saveLowerMaxYear(): Promise<void> {
  await menu('tools', 'tools.settings');
  await click('settings-tab-project');
  await page.getByLabel(PROJECT_FIELD_STRINGS.timelineMaxYear).fill('1400');
  await click('settings-palette-add');
  await click('settings-save');
}

const TYPES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'] as const;

/** 部品の上でダブルクリックし、文書へ届いた合図を「種類→届いた先」で返す。 */
async function doubleClick(target: Locator, at?: { readonly x: number; readonly y: number }): Promise<readonly string[]> {
  const box = (await target.boundingBox())!;
  const x = box.x + (at?.x ?? box.width / 2);
  const y = box.y + (at?.y ?? box.height / 2);
  const seen = await page.evaluateHandle((types) => {
    const log: string[] = [];
    for (const type of types) {
      document.addEventListener(type, (e) => {
        const el = e.target as Element;
        const named = el.closest('[data-testid]');
        log.push(`${type}→${named?.getAttribute('data-testid') ?? el.tagName}`);
      }, true);
    }
    return log;
  }, [...TYPES]);
  await page.mouse.dblclick(x, y, { delay: 30 });
  await page.waitForTimeout(300);
  return seen.jsonValue();
}

/** 1 回目の 5 つの合図だけが届いている。 */
function expectOnlyFirstPress(log: readonly string[]): void {
  expect(log.map((entry) => entry.split('→')[0]), log.join('\n'))
    .toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
}

/** 画面ごとの出し方と、押すと閉じる所。`leaves` は、閉じた後に残る（次に出る）画面の数。 */
const SCREENS: readonly {
  readonly name: string;
  readonly open: () => Promise<void>;
  /** 押す部品の testid。`[` で始まるときはそのまま探す式。 */
  readonly press: string;
  /** 押す場所（省くと真ん中）。覆いは、真ん中が画面の下に隠れる。 */
  readonly at?: { readonly x: number; readonly y: number };
  readonly leaves?: number;
}[] = [
  { name: '重なりの解決［キャンセル］', open: openConflictByDrawing, press: 'conflict-cancel' },
  { name: '設定［キャンセル］', open: () => menu('tools', 'tools.settings'), press: 'settings-cancel' },
  { name: '設定の背面の覆い', open: () => menu('tools', 'tools.settings'), press: 'settings-backdrop', at: { x: 200, y: 400 } },
  { name: 'ショートカット一覧［閉じる］', open: () => menu('help', 'help.shortcuts'), press: 'shortcuts-panel-close' },
  { name: 'ショートカット一覧の背面の覆い', open: () => menu('help', 'help.shortcuts'), press: 'shortcuts-panel-backdrop', at: { x: 200, y: 400 } },
  {
    name: '分割の継承先［キャンセル］', press: 'knife-modal-cancel',
    open: async () => {
      const { cx, cy } = await commitOneFace(page);
      await click('tool-edit.knife');
      await page.mouse.click(cx, cy);
      await page.mouse.click(cx - DEFAULT_FACE_HALF - 40, cy);
      await page.mouse.click(cx + DEFAULT_FACE_HALF + 40, cy);
      await click('knife-confirm-cut');
    },
  },
  {
    name: '結合の選択［キャンセル］', press: 'merge-options-cancel',
    open: async () => {
      const m = (await page.getByTestId('map-input-layer').boundingBox())!;
      const [cx, cy] = [m.x + m.width / 2, m.y + m.height / 2];
      await commitSquareFace(page, cx - 150, cy, 70);
      await commitSquareFace(page, cx + 150, cy, 70);
      await enterEditMode(page);
      await click('tool-edit.merge');
      await page.mouse.click(cx - 150, cy);
      await page.mouse.click(cx + 150, cy);
      await click('merge-confirm');
    },
  },
  {
    name: '所属の変更［キャンセル］', press: 'reparent-options-cancel',
    open: async () => {
      const { cx, cy } = await commitOneFace(page);
      await enterEditMode(page);
      await click('tool-edit.reparent');
      await page.mouse.click(cx, cy);
      await click('reparent-confirm-none');
    },
  },
  ...(['cancel', 'confirm'] as const).map((answer) => ({
    name: `地物の削除の確認（${answer}）`, press: `delete-impact-${answer}`,
    open: async () => {
      const { faceId } = await commitOneFace(page);
      await enterEditMode(page);
      await click('sidebar-tab-list');
      await page.getByTestId(`feature-list-item-${faceId}`).click({ button: 'right' });
      await page.locator('[data-item-kind="delete"]').click();
    },
  })),
  {
    name: '頂点の削除の確認［キャンセル］', press: 'vertex-delete-impact-cancel',
    open: async () => {
      const { corners } = await commitOneFace(page);
      await armVertexTool(page);
      await page.mouse.click(corners[0]![0], corners[0]![1], { button: 'right' });
      await page.locator('[data-item-kind="deleteVertex"]').click();
    },
  },
  {
    name: '輪郭の削除の確認［キャンセル］', press: 'ring-delete-impact-cancel',
    open: async () => {
      const { cx, cy } = await commitOneFace(page);
      const r = DEFAULT_FACE_HALF / 3;
      await click('tool-edit.ring');
      for (const [dx, dy] of [[0, 0], [-r, -r], [r, -r], [0, r]] as const) await page.mouse.click(cx + dx, cy + dy);
      await click('ring-edit-confirm');
      await click('ring-edit-submode');
      await page.mouse.click(cx + DEFAULT_FACE_HALF * 0.7, cy);
      await page.mouse.click(cx, cy - r / 2);
    },
  },
  {
    name: 'この年に終わらせる確認［キャンセル］', press: 'end-here-impact-cancel',
    open: async () => {
      await loadSyntheticNested(page, 2, [1000]);
      await enterEditMode(page);
      await jumpToYear(page, 1500);
      await click('sidebar-tab-list');
      await page.getByTestId('unified-list-filter').fill('合成の連邦');
      await click('feature-list-item-syn-nest-parent');
      await click('sidebar-tab-properties');
      await click('end-here');
    },
  },
  {
    name: '種別ラベルを一括設定［キャンセル］', press: 'bulk-kind-cancel',
    open: async () => {
      const { faceId } = await commitOneFace(page);
      await enterEditMode(page);
      await click('sidebar-tab-list');
      await page.getByTestId(`ledger-mark-${faceId}`).check();
      await page.getByTestId(`feature-list-item-${faceId}`).click({ button: 'right' });
      await page.locator('[data-item-kind="bulkKindLabel"]').click();
    },
  },
  ...(['no', 'yes'] as const).map((answer) => ({
    name: `作成中の形を破棄する確認（${answer}）`, press: `add-draft-discard-${answer}`,
    open: async () => {
      const { cx, cy } = await commitOneFace(page);
      await drawThreePoints(cx + 150, cy);
      await click('tool-edit.select');
    },
  })),
  ...(['cancel', 'confirm'] as const).map((answer) => ({
    name: `右サイドバーの入力を捨てる確認（${answer}）`, press: `draft-discard-confirm-${answer}`,
    open: async () => {
      const { faceId } = await commitOneFace(page);
      await typeName(faceId);
      await menu('edit', 'edit.deselect');
    },
  })),
  {
    name: '終了の確認［キャンセル］', press: 'unsaved-cancel',
    open: async () => {
      await renameB();
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });
    },
  },
  {
    name: '終了の確認［保存］の後に出る上書きの確認', press: 'unsaved-save', leaves: 1,
    open: async () => {
      await renameB();
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });
    },
  },
  {
    name: '上書きの確認［キャンセル］', press: 'overwrite-cancel',
    open: async () => { await renameB(); await page.keyboard.press('Control+s'); },
  },
  { name: '保存前の確認［キャンセル］', press: 'pre-save-cancel', open: () => openPreSaveBoard(page) },
  { name: '以前の保存の一覧［キャンセル］', press: 'backup-cancel', open: () => menu('file', 'file.openBackup') },
  {
    name: '修復［読み込みをやめる］', press: 'repair-abort',
    open: async () => { void loadProject(page, writeProject(true)).catch(() => undefined); },
  },
  {
    name: 'ベースマップの縦横比［キャンセル］（下に設定の画面が残る）', press: 'basemap-aspect-cancel', leaves: 1,
    open: async () => {
      await stubImagePicker(app, await writePng(page, mkdtempSync(join(tmpdir(), 'tmap-e2e-b511-')), 300, 200));
      await openSettingsAndReplace(page);
    },
  },
  { name: '地物・年へ移動する欄［閉じる］', press: 'jump-palette-close', open: () => page.keyboard.press('Control+p') },
  { name: '頂点の候補の一覧［閉じる］', press: 'vertex-candidates-close', open: async () => { await openVertexCandidatesOnTinySquare(page); } },
  {
    name: '時間軸でまとまった歴史の錨の一覧［閉じる］', press: 'anchor-bundle-close',
    open: async () => {
      await loadSyntheticAnchors(page, 12, { asAggregateChild: false, withinOneYear: 12 });
      await leaveViewMode(page);
      await jumpToYear(page, 1200);
      await click('sidebar-tab-list');
      await click('feature-list-item-syn-anchor-child');
      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      const view = await railView(page);
      const x = lane.x + ((1200 - view.minYear) / (view.maxYear - view.minYear)) * view.pixelLength;
      await page.mouse.click(x, lane.y + lane.height / 2);
    },
  },
  { name: 'メニューバーの項目', press: '[data-testid="menu-items-view"] [data-command="view.zoomIn"]', open: () => click('menu-view') },
  {
    name: '地図の右クリックメニューの項目', press: '[data-testid="context-menu"] [data-command="view.zoomIn"]',
    open: async () => {
      const { cx, cy } = await commitOneFace(page);
      await click('tool-edit.select');
      await page.mouse.click(cx, cy, { button: 'right' });
    },
  },
];

for (const screen of SCREENS) {
  test(`B511: ${screen.name}をダブルクリックしても、2 回目はどこにも届かない`, async () => {
    await screen.open();
    const target = screen.press.startsWith('[') ? page.locator(screen.press) : page.getByTestId(screen.press);
    await expect(target).toBeVisible();
    const log = await doubleClick(target, screen.at);
    expectOnlyFirstPress(log);
    await expect(target).toHaveCount(0);
    await expect(modals()).toHaveCount(screen.leaves ?? 0);
  });
}

const year = (): Locator => page.getByTestId('timeline-current');

test('B511: 重なりの解決の［キャンセル］をダブルクリックしても、真下の時間軸は動かず、描いた点へ戻るだけになる', async () => {
  await openConflictByDrawing();
  const before = await liveCamera(page);
  await doubleClick(page.getByTestId('conflict-cancel'));
  await expect(modals()).toHaveCount(0);
  await expect(year()).toHaveText('1000年');
  await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
  expect(await liveCamera(page)).toEqual(before);
});

test('B511: 描きかけの無い操作の［キャンセル］をダブルクリックしても、地図も年も動かない', async () => {
  await openConflictByMoving();
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  const before = await liveCamera(page);
  const log = await doubleClick(page.getByTestId('conflict-cancel'));
  expectOnlyFirstPress(log);
  expect(await liveCamera(page)).toEqual(before);
  await expect(year()).toHaveText('1000年');
});

test('B511: 閉じた直後に同じ場所を普通に 1 回押すと、真下の時間軸に届く', async () => {
  await openConflictByMoving();
  const box = (await page.getByTestId('conflict-cancel').boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(x, y);
  // 間を空けない。`mouse.click` は連打の数（detail）を 1 から数え直す。
  await page.mouse.click(x, y);
  await expect(modals()).toHaveCount(0);
  await expect(year()).not.toHaveText('1000年');
});

test('B511: 閉じた直後の最初の押下で、時間軸のつまみを引ける', async () => {
  await openConflictByMoving();
  await click('conflict-cancel');
  const slider = page.getByRole('slider', { name: RAIL_STRINGS.sliderLabel });
  const [box, at] = [(await slider.boundingBox())!, Number(await slider.inputValue())];
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * at, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0.6);
});

test('B511: 閉じた直後の最初の押下で、地図を引いて動かせる', async () => {
  await openProject();
  await click('tool-edit.select');
  await menu('tools', 'tools.settings');
  await click('settings-cancel');
  await expect(modals()).toHaveCount(0);
  const before = await liveCamera(page);
  const m = (await page.getByTestId('map-input-layer').boundingBox())!;
  await page.mouse.move(m.x + 60, m.y + 60);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(m.x + 140, m.y + 60, { steps: 5 });
  await page.mouse.up({ button: 'middle' });
  expect((await liveCamera(page)).centerLon).not.toBe(before.centerLon);
});

for (const button of ['close', 'dismiss'] as const) {
  test(`B511: 初回起動のガイド（${button}）をダブルクリックしても、2 回目はどこにも届かない`, async () => {
    await app.close();
    ({ app, page } = await launchApp({ keepFirstRunGuide: true }));
    const target = page.getByTestId(`first-run-guide-${button}`);
    await expect(target).toBeVisible();
    try {
      expectOnlyFirstPress(await doubleClick(target));
      await expect(target).toHaveCount(0);
    } finally {
      // 「今後表示しない」はアプリ側の設定に残る。戻さないと、同じワーカーの後の検査でガイドが出なくなる。
      await page.evaluate(() => {
        const api = (window as unknown as { timeMapApi: { writeAppPrefs: (p: unknown) => Promise<unknown> } }).timeMapApi;
        return api.writeAppPrefs({ showFirstRunGuide: true });
      });
    }
  });
}

test('B511: 連打の 2 回目が、縮んだ吹き出しの外の地図に落ちても、押下と離しが揃って届き、その後の動きで地図が動かない', async () => {
  await click('survey-toggle');
  const layer = page.getByTestId('survey-input-layer');
  await expect(layer).toBeVisible();
  const m = (await layer.boundingBox())!;
  await page.mouse.click(m.x + 120, m.y + 220);
  await page.mouse.click(m.x + 220, m.y + 260);
  await expect(page.getByTestId('survey-line-count')).toHaveText('1');
  await openSurveyCoords(page);
  const before = await liveCamera(page);
  const row = (await page.getByTestId('survey-format-dms').boundingBox())!;
  // 吹き出しは右サイドバーにもかかるので、真下が地図になる左端を押す。
  const at = { x: 4, y: row.height / 2 };
  const [x, y] = [row.x + at.x, row.y + at.y];
  expect(x, `吹き出しの行の左端が地図の外（右端 ${String(m.x + m.width)}）`).toBeLessThan(m.x + m.width);
  const log = await doubleClick(page.getByTestId('survey-format-dms'), at);
  // 2 回目は、まだ開いている吹き出しの外を押した普通の押下として、押下から離しまで揃って地図へ届く。
  expect.soft(log.filter((entry) => entry.endsWith('→survey-input-layer')).map((entry) => entry.split('→')[0]), log.join('\n'))
    .toEqual(expect.arrayContaining(['pointerdown', 'mousedown', 'pointerup', 'mouseup']));
  await expect(page.getByTestId('survey-coords-button')).toHaveAttribute('aria-expanded', 'false');
  // 始点が 1 つ置かれて終点を待つ。線は増えない。
  await expect.soft(page.getByTestId('survey-guide')).toContainText(SURVEY_STRINGS.guideAwaitingEnd);
  await page.mouse.move(x + 60, y, { steps: 6 });
  await page.waitForTimeout(200);
  expect.soft(await liveCamera(page)).toEqual(before);
  await expect(page.getByTestId('survey-line-count')).toHaveText('1');
});

test('B511: 閉じずに残る画面の中の連打は、2 回とも効く', async () => {
  await enterEditMode(page);
  await menu('tools', 'tools.settings');
  await click('settings-tab-project');
  const removes = page.locator('[data-testid^="settings-palette-remove-"]');
  const before = await removes.count();
  await page.getByTestId('settings-palette-add').scrollIntoViewIfNeeded();
  await page.getByTestId('settings-palette-add').dblclick();
  await expect(removes).toHaveCount(before + 2);
});

test('B511: 作成中の形を破棄する確認の［破棄する］の 2 回目は、続けて出る右サイドバーの確認の答えにならない', async () => {
  const { faceId, cx, cy } = await commitOneFace(page);
  await drawSecondFaceAndUndo(cx + 220, cy);
  await typeName(faceId);
  await drawThreePoints(cx + 150, cy);
  await menu('edit', 'edit.redo');
  await expect(page.getByTestId('add-draft-discard-confirm')).toBeVisible();
  const log = await doubleClick(page.getByTestId('add-draft-discard-yes'));
  expectOnlyFirstPress(log);
  await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
});

test('B511: 設定の画面の中で問いが入れ替わっても、［破棄する］の 2 回目は次の問いの答えにならない', async () => {
  await jumpToYear(page, 1500);
  const { faceId, cx, cy } = await commitOneFace(page);
  await typeName(faceId);
  await drawThreePoints(cx + 150, cy);
  await saveLowerMaxYear();
  await expect(page.getByTestId('settings-drawing-consent')).toBeVisible();
  const log = await doubleClick(page.getByTestId('settings-drawing-discard'));
  expectOnlyFirstPress(log);
  await expect(page.getByTestId('settings-property-consent')).toBeVisible();
});

test('B511: 設定の画面の中の問いの［設定に戻る］の 2 回目は、戻った設定の画面を押さない', async () => {
  await jumpToYear(page, 1500);
  const { cx, cy } = await commitOneFace(page);
  await drawThreePoints(cx + 150, cy);
  await saveLowerMaxYear();
  const log = await doubleClick(page.getByTestId('settings-drawing-keep'));
  expectOnlyFirstPress(log);
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
});
