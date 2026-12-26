// 右サイドバー・時間軸・状態行の細かい見た目を、実際の画面の寸法で確かめる。
// 単体（jsdom）は寸法を持たないので、切れ・重なり・折り返しはここで見る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import {
  jumpToYear,
  launchApp,
  leaveViewMode,
  loadProject,
  openPropertySection,
  resizeWindow,
  worldToClient,
} from './helpers';

/** 紀元前 12000 年〜11000 年の歴史の錨と、一覧にスクロールバーが出る数の歴史の錨を持つ面 1 つ。 */
async function openLongYears(page: Page): Promise<void> {
  const a = leafTile('a', 0, 0, 20, 20);
  const empty = buildEmptyProject();
  const path = test.info().outputPath('long-years.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...empty,
      uiSettings: { project: { ...empty.uiSettings!.project, timelineMinYear: -12000, timelineMaxYear: 13000 } },
      histories: [
        history('a', [
          { year: -12000, end: -11000, features: [a.feature], vertices: a.vertices },
          ...Array.from({ length: 30 }, (_, i) => (
            { year: 1000 + i, end: 1001 + i, features: [a.feature], vertices: a.vertices }
          )),
        ]),
      ],
    }),
    baseMapImage: new Uint8Array(),
  }));
  expect(await loadProject(page, path)).toBe('loaded');
  await leaveViewMode(page);
}

async function selectA(page: Page): Promise<void> {
  await page.getByTestId('feature-list-item-a').click();
  await expect(page.getByTestId('property-title-name')).toBeVisible();
}

test('B940: 時間軸の左端の目盛りの字に、いまの年の縦線が重ならない', async () => {
  const { app, page } = await launchApp();
  try {
    const gap = await page.evaluate(() => {
      const axis = document.querySelector('[data-testid="rail-axis"]')!.getBoundingClientRect();
      const label = document.querySelector('.rail__tick[data-align="left"] .rail__tick-label')!;
      const range = document.createRange();
      range.selectNodeContents(label);
      return range.getBoundingClientRect().left - axis.left;
    });
    // いまの年が左端にあるとき、幅 2px の縦線は軸の左端から始まる。
    await expect(page.getByLabel(RAIL_STRINGS.sliderLabel)).toHaveValue('0');
    expect(gap).toBeGreaterThanOrEqual(3);
  } finally {
    await app.close();
  }
});

test('B598: 狭い窓でも、状態行のカーソルの緯度と経度が最後の桁まで読める', async () => {
  const { app, page } = await launchApp();
  try {
    for (const [width, height] of [[800, 600], [1024, 700], [1280, 720]] as const) {
      await resizeWindow(app, page, width, height);
      const map = (await page.getByTestId('map-area').boundingBox())!;
      await page.mouse.move(map.x + 40, map.y + map.height * 0.3);
      await page.mouse.move(map.x + 12, map.y + map.height * 0.3);
      const coords = page.getByTestId('statusbar-cursor-coords');
      await expect(coords).toContainText('経');
      const fit = await coords.evaluate((el) => {
        const frame = el.closest('.statusbar__frame')!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        return {
          right: frame.right - text.right,
          top: text.top - frame.top,
          bottom: frame.bottom - text.bottom,
        };
      });
      expect(fit.right, `${String(width)}px の右`).toBeGreaterThanOrEqual(0);
      // 測れるのは字の箱（行の高さ 13px より少し背が高い）なので、上下 1px のはみ出しは字に掛からない。
      expect(fit.top, `${String(width)}px の上`).toBeGreaterThanOrEqual(-1);
      expect(fit.bottom, `${String(width)}px の下`).toBeGreaterThanOrEqual(-1);
    }
  } finally {
    await app.close();
  }
});

test('B944: 歴史の錨の行は、年が長くても「編集対象」の札が最後まで読める', async () => {
  const { app, page } = await launchApp();
  try {
    await openLongYears(page);
    await jumpToYear(page, -12000);
    await selectA(page);
    await openPropertySection(page, 'anchor-section');
    const badge = page.getByTestId('anchor-edit-badge');
    await badge.scrollIntoViewIfNeeded();
    const row = await badge.evaluate((el) => {
      const button = el.closest('button')!;
      const end = button.querySelector<HTMLElement>('.anchor-list__end')!;
      return {
        // 行の内側の余白（6px）を残して収まる。はみ出した分は行の端で切られる。
        rest: button.getBoundingClientRect().right - el.getBoundingClientRect().right,
        endTitle: end.title,
        endText: end.textContent,
      };
    });
    expect(row.rest).toBeGreaterThanOrEqual(6);
    // 省略される終わりの年は、吹き出しで全部読める。
    expect(row.endTitle).toBe(row.endText);
  } finally {
    await app.close();
  }
});

test('B945: スタイルのチェック欄が欠けず、「不透明度」が 1 行に収まる', async () => {
  const { app, page } = await launchApp();
  try {
    await openLongYears(page);
    await jumpToYear(page, 1000);
    await selectA(page);
    await openPropertySection(page, 'style-section');
    const style = await page.getByTestId('style-section').evaluate((section) => {
      const box = section.querySelector<HTMLElement>('input[type="checkbox"]')!;
      return {
        // チェック欄は、透明な 4px の枠の内側だけを描く（shell.css）。
        checkboxBorder: getComputedStyle(box).borderLeftWidth,
        checkboxInk: box.getBoundingClientRect().left + 4 - section.getBoundingClientRect().left,
        opacityLines: Array.from(section.querySelectorAll('.style-section__opacity > span')).map((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        }),
      };
    });
    expect(style.checkboxBorder).toBe('4px');
    expect(style.checkboxInk).toBeGreaterThanOrEqual(0);
    expect(style.opacityLines).toEqual([1, 1]);
  } finally {
    await app.close();
  }
});

test('B946: ［表示▾］の画面は、見出しの上に区切り線を引かない', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByTestId('option-display-button').click();
    const filter = page.getByTestId('option-display-panel').getByTestId('display-filter');
    await expect(filter).toBeVisible();
    expect(await filter.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
  } finally {
    await app.close();
  }
});

test('B947: 種別をまとめて設定する画面の説明は、左から書く', async () => {
  const { app, page } = await launchApp();
  try {
    await openLongYears(page);
    await jumpToYear(page, 1000);
    await page.getByTestId('ledger-mark-a').click();
    await page.getByTestId('feature-list-item-a').click({ button: 'right' });
    await page.locator('[data-item-kind="bulkKindLabel"]').click();
    const dialog = page.getByTestId('bulk-kind-dialog');
    await expect(dialog).toBeVisible();
    const aligns = await dialog.locator('p').evaluateAll((els) => els.map((el) => getComputedStyle(el).textAlign));
    expect(aligns).toEqual(['start', 'start']);
  } finally {
    await app.close();
  }
});

test('B948: 重なりの解決で、区切りの無い長い名前が、重なり 1 件の枠の中で折り返す', async () => {
  const { app, page } = await launchApp();
  try {
    await resizeWindow(app, page, 800, 600);
    const named = (id: string, x: number): ReturnType<typeof leafTile> => {
      const tile = leafTile(id, x, 0, 20, 20);
      const attributes = { ...tile.feature.attributes, name: `${'Abcdefghij'.repeat(8)}${id}` };
      return { ...tile, feature: { ...tile.feature, attributes } };
    };
    const [a, b] = [named('a', -30), named('b', 10)];
    const path = test.info().outputPath('long-names.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [a, b].map((t, i) => history(['a', 'b'][i]!, [{ year: 0, features: [t.feature], vertices: t.vertices }])),
      }),
      baseMapImage: new Uint8Array(),
    }));
    expect(await loadProject(page, path)).toBe('loaded');
    await leaveViewMode(page);
    await page.getByTestId('feature-list-item-b').click();
    await page.getByTestId('tool-edit.move').click();
    const from = await worldToClient(page, { lon: 20, lat: 10 });
    const to = await worldToClient(page, { lon: -10, lat: 12 });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId('conflict-dialog')).toBeVisible();
    const over = await page.locator('.conflict-row__policy').first().evaluate((policy) => {
      const row = policy.closest('.conflict-row')!.getBoundingClientRect();
      return Math.max(...Array.from(policy.querySelectorAll('*'), (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return Math.max(...Array.from(range.getClientRects(), (r) => r.right)) - row.right;
      }));
    });
    expect(over).toBeLessThanOrEqual(0);
  } finally {
    await app.close();
  }
});

test('B941: 地物の絞り込みの欄にも、ほかの欄と同じフォーカスの枠が出る', async () => {
  const { app, page } = await launchApp();
  try {
    const outline = (testId: string): Promise<string> =>
      page.getByTestId(testId).evaluate((el) => getComputedStyle(el).outline);
    await page.getByTestId('unified-list-filter').focus();
    const filter = await outline('unified-list-filter');
    await page.getByTestId('bundle-expression').focus();
    expect(filter).toBe(await outline('bundle-expression'));
  } finally {
    await app.close();
  }
});
