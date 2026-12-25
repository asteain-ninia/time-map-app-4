// 文字・数値の欄の Ctrl+Z・Ctrl+Y は、その欄に打った文字だけを戻し・やり直す（B507）。
//
// ブラウザの文字の取り消しは画面全体で 1 本なので、任せると、いまの欄に戻す文字が無いときに、前に書き替えた
// 別の欄（年の欄）の値が戻る。どの検査も、先に年の欄へ 2 回書いて、戻りうる文字を残してから始める。

import { expect, test, type Locator, type Page } from '@playwright/test';

import { APP_FIELD_STRINGS, BACKUP_SETTINGS_STRINGS, PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import {
  addInputLayerBox,
  armAddAreaTool,
  besideSquareX,
  commitOneFace,
  commitSquareFace,
  DEFAULT_FACE_HALF,
  jumpControls,
  jumpToYear,
  launchApp,
  openPropertySection,
  placeVertices,
  squareCorners,
  type CommittedFace,
} from './helpers';

type Tab = 'project' | 'app' | 'backup';

interface FieldCase {
  /** 欄を出して返す。 */
  readonly open: (page: Page, face: CommittedFace) => Promise<Locator>;
  /** 打つ文字。 */
  readonly text: string;
  /**
   * 何も打っていないこの欄の Ctrl+Z は、地図の操作を取り消す決まりか。真なら、打つ前の Ctrl+Z は
   * ここでは見ない（`b393-property-name-undo.spec.ts`・`b393-result-name-undo.spec.ts` が見る）。
   */
  readonly mapUndoWhenUntouched?: true;
}

const settings = (tab: Tab, label: string) => async (page: Page): Promise<Locator> => {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
  await page.getByTestId(`settings-tab-${tab}`).click();
  return page.getByTestId('settings-dialog').getByLabel(label, { exact: true });
};

const propertyField = (label: string) => async (page: Page): Promise<Locator> => {
  await page.getByTestId('sidebar-tab-properties').click();
  return page.getByTestId('basic-info').getByRole('textbox', { name: label, exact: true });
};

const listField = (testId: string) => async (page: Page): Promise<Locator> => {
  await page.getByTestId('sidebar-tab-list').click();
  return page.getByTestId(testId);
};

async function openParentDialog(page: Page): Promise<void> {
  await page.getByTestId('sidebar-tab-properties').click();
  await page.getByTestId('parent-pick').click();
  await expect(page.getByTestId('reparent-options-dialog')).toBeVisible();
}

async function openMergeDialog(page: Page, face: CommittedFace): Promise<void> {
  const x = besideSquareX(face.cx, DEFAULT_FACE_HALF, 60);
  await commitSquareFace(page, x, face.cy, 60, { name: 'B' });
  await page.getByTestId('tool-edit.merge').click();
  // 掴み済みかどうかは選択の残り方で変わるので、数を見ながら押す。
  const count = page.getByTestId('merge-target-count');
  await page.mouse.click(face.cx, face.cy);
  await page.waitForTimeout(100);
  if ((await count.textContent()) !== '2') await page.mouse.click(x, face.cy);
  await expect(count).toHaveText('2');
  await page.getByTestId('merge-confirm').click();
  await expect(page.getByTestId('merge-options-dialog')).toBeVisible();
}

const CASES: Readonly<Record<string, FieldCase>> = {
  '設定の数値（時間軸の最小年）': { open: settings('project', PROJECT_FIELD_STRINGS.timelineMinYear), text: '7' },
  '設定の文字（プロジェクト名）': { open: settings('project', PROJECT_FIELD_STRINGS.projectName), text: 'x' },
  '設定の複数行の欄（説明）': { open: settings('project', PROJECT_FIELD_STRINGS.projectDescription), text: 'x' },
  '設定のアプリ全体の数値（吸着の距離）': { open: settings('app', APP_FIELD_STRINGS.snapDistancePx), text: '7' },
  '設定のバックアップの数値（間隔）': { open: settings('backup', BACKUP_SETTINGS_STRINGS.interval), text: '7' },
  '一覧の絞り込み': { open: listField('unified-list-filter'), text: 'x' },
  '一覧の作業のまとまりの式': { open: listField('bundle-expression'), text: 'x' },
  '一覧のその場の改名': {
    open: async (page, face) => {
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId(`feature-list-item-${face.faceId}`).click();
      await page.keyboard.press('F2');
      return page.locator('.ledger__inline-input');
    },
    text: 'x',
  },
  'Ctrl+P の欄': {
    open: async (page) => {
      await page.getByTestId('statusbar-result').click();
      await page.keyboard.press('Control+p');
      return page.getByTestId('jump-palette-input');
    },
    text: 'x',
  },
  '右サイドバーの名前': { open: propertyField(PROPERTY_STRINGS.nameLabel), text: 'x', mapUndoWhenUntouched: true },
  '右サイドバーの種別': { open: propertyField(PROPERTY_STRINGS.kindLabelLabel), text: 'x', mapUndoWhenUntouched: true },
  '右サイドバーの参照名': {
    open: propertyField(PROPERTY_STRINGS.referenceNameLabel),
    text: 'x',
    mapUndoWhenUntouched: true,
  },
  '右サイドバーの作業メモ（複数行）': {
    open: async (page) => {
      await page.getByTestId('sidebar-tab-properties').click();
      await openPropertySection(page, 'detail-document-section');
      return page.getByTestId('detail-doc-textarea');
    },
    text: 'x',
  },
  '右サイドバーの存続期間の年': {
    open: async (page) => {
      await page.getByTestId('sidebar-tab-properties').click();
      const id = await page.locator('details.anchor-interval').first().getAttribute('data-testid');
      // 歴史の錨の節と、その中の存続期間の節の両方を開く。
      await page.getByTestId(id!).evaluate((el) => {
        for (let at = el.closest('details'); at !== null; at = at.parentElement?.closest('details') ?? null) at.open = true;
      });
      return page.getByTestId(`${id!.replace('anchor-interval-', 'anchor-interval-start-')}-year`);
    },
    text: '7',
  },
  '時間軸の「月日 ▾」の月': {
    open: async (page) => {
      await page.getByTestId('rail-ymd-button').click();
      const title = RAIL_STRINGS.jumpFieldTitle;
      const pane = page.getByTestId('rail-ymd-panel');
      await pane.getByRole('button', { name: RAIL_STRINGS.jumpFieldMonthUnsetLabel(title) }).click();
      return pane.getByRole('spinbutton', { name: RAIL_STRINGS.jumpFieldMonthLabel(title) });
    },
    text: '7',
  },
  'まとめて種別の画面': {
    open: async (page, face) => {
      await commitSquareFace(page, besideSquareX(face.cx, DEFAULT_FACE_HALF, 60), face.cy, 60, { name: 'B' });
      await page.getByTestId('tool-edit.select').click();
      await page.getByTestId('sidebar-tab-list').click();
      for (const mark of await page.locator('[data-testid^="ledger-mark-"]').all()) await mark.check();
      await page.getByTestId(`feature-list-item-${face.faceId}`).click({ button: 'right' });
      await page.locator('[data-item-kind="bulkKindLabel"]').click();
      return page.getByTestId('bulk-kind-input');
    },
    text: 'x',
  },
  '所属を変更する画面の新しい名前': {
    open: async (page) => {
      await openParentDialog(page);
      await page.getByTestId('reparent-parent-create').check();
      return page.getByTestId('reparent-parent-create-name');
    },
    text: 'x',
  },
  '結合の画面の新しい名前': {
    open: async (page, face) => {
      await openMergeDialog(page, face);
      await page.getByTestId('merge-property-new').click();
      return page.getByTestId('merge-property-new-name');
    },
    text: 'x',
  },
  '追加の保存の前の名前': {
    open: async (page, face) => {
      await armAddAreaTool(page);
      await addInputLayerBox(page);
      await placeVertices(page, squareCorners(besideSquareX(face.cx, DEFAULT_FACE_HALF, 60), face.cy, 60));
      await page.keyboard.press('Enter');
      return page.getByTestId('add-name');
    },
    text: 'x',
    mapUndoWhenUntouched: true,
  },
};

async function start(): Promise<{ readonly page: Page; readonly face: CommittedFace; readonly close: () => Promise<void> }> {
  const { app, page } = await launchApp();
  const face = await commitOneFace(page);
  await page.getByTestId('tool-edit.select').click();
  for (const year of [1200, 1500]) await jumpToYear(page, year);
  return { page, face, close: () => app.close() };
}

for (const [title, field] of Object.entries(CASES)) {
  test(`B507: ${title}の Ctrl+Z・Ctrl+Y は、その欄に打った文字だけを戻す`, async () => {
    const { page, face, close } = await start();
    try {
      const input = await field.open(page, face);
      await input.focus();
      const year = jumpControls(page).year;
      const redo = page.getByTestId('app-can-redo');
      const undone = await redo.textContent();
      const initial = await input.inputValue();

      /** 打鍵の後、この欄が `value` になり、年の欄・地図の操作・焦点が変わっていない。 */
      const press = async (key: 'z' | 'y', value: string, when: string): Promise<void> => {
        await page.keyboard.press(`Control+${key}`);
        expect.soft(await year.inputValue(), `${when}: 年の欄`).toBe('1500');
        expect.soft(await redo.textContent(), `${when}: 地図の操作`).toBe(undone);
        await expect.soft(input, `${when}: この欄`).toHaveValue(value, { timeout: 1000 });
        await expect.soft(input, `${when}: 焦点`).toBeFocused({ timeout: 1000 });
      };

      if (field.mapUndoWhenUntouched !== true) {
        await press('z', initial, '打つ前の Ctrl+Z');
        await press('y', initial, '打つ前の Ctrl+Y');
      }
      await page.keyboard.press('Control+a');
      await page.keyboard.type(field.text);
      await expect(input).toHaveValue(field.text);
      await press('z', initial, '打った後の Ctrl+Z');
      await press('z', initial, '戻し切った後の Ctrl+Z');
      await press('y', field.text, 'Ctrl+Y');
      await press('y', field.text, 'やり直し切った後の Ctrl+Y');
    } finally {
      await close();
    }
  });
}

test('B507: 年の欄は打った文字だけを戻し、年を移した後の Ctrl+Z は地図の操作を戻す', async () => {
  const { page, close } = await start();
  try {
    const year = jumpControls(page).year;
    const redo = page.getByTestId('app-can-redo');
    await year.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('700');
    await page.keyboard.press('Control+z');
    await expect(year).toHaveValue('1500');
    await page.keyboard.press('Control+z');
    await expect(year).toHaveValue('1500');
    await page.keyboard.press('Control+y');
    await expect(year).toHaveValue('700');
    await expect(redo).toHaveText('0');

    await page.keyboard.press('Enter');
    await expect(page.getByTestId('timeline-current')).toHaveText('700年');
    await expect(year).not.toBeFocused();
    await page.keyboard.press('Control+z');
    await expect(redo).toHaveText('1');
    await expect(year).toHaveValue('700');
    // 欄へ戻っても、移る前に打った文字の履歴は残っていない。
    await year.focus();
    await page.keyboard.press('Control+y');
    await expect(redo).toHaveText('0');
    await expect(year).toHaveValue('700');
  } finally {
    await close();
  }
});

test('B507: 同じ画面の別の欄に打った文字は、打っていない欄の Ctrl+Z では戻らない', async () => {
  const { page, face, close } = await start();
  try {
    await page.getByTestId('sidebar-tab-properties').click();
    const info = page.getByTestId('basic-info');
    const name = info.getByRole('textbox', { name: PROPERTY_STRINGS.nameLabel, exact: true });
    await name.focus();
    await page.keyboard.press('End');
    await page.keyboard.type('追記');
    const typed = await name.inputValue();
    await info.getByRole('textbox', { name: PROPERTY_STRINGS.kindLabelLabel, exact: true }).focus();
    await page.keyboard.press('Control+z');
    expect.soft(await name.inputValue()).toBe(typed);
    await expect(page.getByTestId('app-can-redo')).toHaveText('0');
    await expect(page.getByTestId('app-active-feature')).toHaveText(face.faceId);
  } finally {
    await close();
  }
});

test('B507: 数値の欄は、全部を選び直した所やカーソルを動かした所で区切って戻る', async () => {
  const { page, close } = await start();
  try {
    const input = await settings('app', APP_FIELD_STRINGS.snapDistancePx)(page);
    const initial = await input.inputValue();
    await input.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('12');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('7');
    await page.keyboard.press('Home');
    await page.keyboard.type('3');
    await expect(input).toHaveValue('37');
    await input.click({ position: { x: 4, y: 8 } });
    await page.keyboard.press('Control+a');
    await page.keyboard.type('9');
    for (const value of ['37', '7', '12', initial]) {
      await page.keyboard.press('Control+z');
      await expect(input).toHaveValue(value);
    }
  } finally {
    await close();
  }
});

test('B507: 名前に打って保存しないまま同じ年の月へ移っても、Ctrl+Z で打った文字を戻せる', async () => {
  const { page, face, close } = await start();
  try {
    const name = await propertyField(PROPERTY_STRINGS.nameLabel)(page);
    const initial = await name.inputValue();
    const redo = page.getByTestId('app-can-redo');
    const undone = await redo.textContent();
    await name.press('End');
    await page.keyboard.type('x');
    const month = await CASES['時間軸の「月日 ▾」の月']!.open(page, face);
    await month.fill('2');
    await page.keyboard.press('Escape');
    await jumpControls(page).go.click();
    await expect(page.getByTestId('timeline-current')).toHaveText('1500年2月');
    await expect(name).toHaveValue(`${initial}x`);
    await name.focus();
    await page.keyboard.press('Control+z');
    await expect(name).toHaveValue(initial);
    await page.keyboard.press('Control+y');
    await expect(name).toHaveValue(`${initial}x`);
    await expect(redo).toHaveText(undone!);
  } finally {
    await close();
  }
});

test('B507: 選ぶだけの欄と Alt+Backspace でも、年の欄の値は戻らない', async () => {
  const { page, close } = await start();
  try {
    const year = jumpControls(page).year;
    const name = await settings('project', PROJECT_FIELD_STRINGS.projectName)(page);
    const select = page.getByTestId('settings-dialog').getByLabel(PROJECT_FIELD_STRINGS.defaultPaletteTheme, { exact: true });
    await select.focus();
    await page.keyboard.press('Control+z');
    expect.soft(await year.inputValue(), '選ぶだけの欄').toBe('1500');
    await name.focus();
    await page.keyboard.press('Alt+Backspace');
    expect.soft(await year.inputValue(), 'Alt+Backspace').toBe('1500');
    await page.keyboard.type('x');
    await page.keyboard.press('Alt+Backspace');
    await expect(name).toHaveValue('');
    expect.soft(await year.inputValue(), '打った後の Alt+Backspace').toBe('1500');
  } finally {
    await close();
  }
});

test('B507: 作業メモの Ctrl+Z は、改行ごとに戻り、戻した所が見えるまで欄の中を送る', async () => {
  const { page, close } = await start();
  try {
    await page.getByTestId('sidebar-tab-properties').click();
    await openPropertySection(page, 'detail-document-section');
    const memo = page.getByTestId('detail-doc-textarea');
    await memo.focus();
    for (let line = 0; line < 30; line += 1) {
      await page.keyboard.type(String(line));
      await page.keyboard.press('Enter');
    }
    const lines = await memo.inputValue();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('先頭');
    await page.keyboard.press('Control+End');
    const scrollTop = (): Promise<number> => memo.evaluate((el) => el.scrollTop);
    expect(await scrollTop()).toBeGreaterThan(0);
    await page.keyboard.press('Control+z');
    await expect(memo).toHaveValue(lines);
    await expect(memo).toBeFocused();
    expect(await scrollTop()).toBe(0);
    await page.keyboard.press('Control+z');
    await expect(memo).toHaveValue(lines.slice(0, -1));
    expect(await scrollTop()).toBeGreaterThan(0);
  } finally {
    await close();
  }
});

test('B507: 日本語の変換は途中で切れず、確定した語ごとに戻る', async () => {
  const { page, close } = await start();
  try {
    const name = await settings('project', PROJECT_FIELD_STRINGS.projectName)(page);
    await name.focus();
    const cdp = await page.context().newCDPSession(page);
    const convert = async (steps: readonly string[], result: string): Promise<void> => {
      for (const text of steps) {
        await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      }
      await cdp.send('Input.insertText', { text: result });
    };
    await convert(['に', 'にほ', 'にほん'], '日本');
    await convert(['ご'], '語');
    await expect(name).toHaveValue('日本語');

    // 変換の途中の Ctrl+Z は、変換中の文字にも別の欄にも触らない。
    await cdp.send('Input.imeSetComposition', { text: 'の', selectionStart: 1, selectionEnd: 1 });
    await expect(name).toHaveValue('日本語の');
    await page.keyboard.press('Control+z');
    await expect.soft(name).toHaveValue('日本語の');
    expect.soft(await jumpControls(page).year.inputValue()).toBe('1500');
    await cdp.send('Input.insertText', { text: '野' });
    await expect(name).toHaveValue('日本語野');

    for (const value of ['日本語', '日本', '', '']) {
      await page.keyboard.press('Control+z');
      await expect.soft(name).toHaveValue(value, { timeout: 1000 });
    }
    for (const value of ['日本', '日本語', '日本語野']) {
      await page.keyboard.press('Control+y');
      await expect.soft(name).toHaveValue(value, { timeout: 1000 });
    }
    expect.soft(await jumpControls(page).year.inputValue()).toBe('1500');
  } finally {
    await close();
  }
});
