// ［表示］を押して開く板の［種別ごとの見え方］は、板の幅の中に収まる。
//
// 見つけた所: マニュアルの係争地の見本（20・21・22）の録画。窓 1280×800 で［表示］を開くと、
// 板の幅 346px に対して種別の行が 869px あり、［隠す］［薄くする］［目立たせる］が板の右の
// 外に出た。横に送ってボタンを出すと、今度は行の頭の種別の名前が左に隠れた。
//
// 根は 2 つあった:
//   1. 板は「表示 ▾」のボタンと同じ包み（オプションバーの設定欄）の子として描かれる。
//      設定欄は帯を 1 行に保つために `white-space: nowrap` を持つので、`position: fixed` で
//      浮いている板の中の文もそれを受け継ぎ、案内の文が 1 行のまま 869px に延びた。
//   2. `fieldset` は既定で `min-inline-size: min-content` を持つので、種別の欄が中身の
//      いちばん長い 1 行（1. の案内の文、または折り返さない長い種別の名前）まで広がり、
//      行もそれに合わせて延びた。1. だけ直しても、長い種別の名前で同じ形が戻る。
//
// jsdom は幅を測れないので、ここで実寸を見る。長い種別の名前を 1 つ足して、2. も確かめる。

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect } from '@playwright/test';

import { launchApp, leaveViewMode, loadSyntheticProject } from './helpers';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(projectRoot, 'screenshots');
mkdirSync(shotDir, { recursive: true });

/** 1 行に収まらない長さの種別（20 文字を超える）。 */
const LONG_KIND = 'とても長い種別の名前を付けた地物がある場合の見え方の例';
/** 名前の欄が最低これだけの幅を持つ（全角 4 文字ぶん。「…」で縮んでも何の行かが読める）。 */
const MIN_NAME_WIDTH = 48;

test('［表示］の板で、種別の行の名前とボタンが板の幅の中に並ぶ（窓 1280×800）', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await expect
      .poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight]))
      .toEqual([1280, 800]);
    await loadSyntheticProject(page, 10);
    await leaveViewMode(page);
    // 1 件に長い種別を付ける（右クリック →［まとめて種別を付ける］）。
    await page.getByTestId('ledger-mark-syn-0001').check();
    await page.getByTestId('feature-list-item-syn-0001').click({ button: 'right' });
    await page.locator('[data-item-kind="bulkKindLabel"]').click();
    await page.getByTestId('bulk-kind-input').fill(LONG_KIND);
    await page.getByTestId('bulk-kind-confirm').click();
    await expect(page.getByTestId('bulk-kind-dialog')).toHaveCount(0);

    await page.getByTestId('option-display-button').click();
    const panel = page.getByTestId('option-display-panel');
    await expect(page.getByTestId('display-filter')).toBeVisible();
    await expect(page.getByTestId(`display-filter-label-row-${LONG_KIND}`)).toBeVisible();
    // 記録用の写真（直す前の赤の回でも撮れるよう、確かめより先に撮る）。
    await page.screenshot({ path: resolve(shotDir, 'display-kind-rows-fit.png') });

    const measured = await panel.evaluate((el) => {
      const p = el.getBoundingClientRect();
      const innerLeft = p.left + el.clientLeft;
      const innerRight = innerLeft + el.clientWidth;
      const rows = [...el.querySelectorAll<HTMLElement>('.display-filter__label-row')].map((row) => {
        const name = row.querySelector('.display-filter__label-name')!.getBoundingClientRect();
        const buttons = [...row.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
        return {
          testid: row.getAttribute('data-testid') ?? '',
          nameLeft: name.left,
          nameWidth: name.width,
          buttonCount: buttons.length,
          buttonsRight: Math.max(...buttons.map((b) => b.right)),
        };
      });
      return {
        innerLeft,
        innerRight,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        rows,
      };
    });

    // 合成の 2 種別＋長い種別の 3 行（行が 0 行のまま緑にならない）。
    expect(measured.rows.map((r) => r.testid)).toHaveLength(3);
    for (const row of measured.rows) {
      expect(row.buttonCount, row.testid).toBe(3);
      expect(row.buttonsRight, `${row.testid} のボタンの右端`).toBeLessThanOrEqual(measured.innerRight);
      expect(row.nameLeft, `${row.testid} の名前の左端`).toBeGreaterThanOrEqual(measured.innerLeft);
      expect(row.nameWidth, `${row.testid} の名前の幅`).toBeGreaterThanOrEqual(MIN_NAME_WIDTH);
    }
    // 板のどこにも横へはみ出す中身が無い（案内の文・点/線/面の欄・グリッドの欄も含む）。
    expect(measured.scrollWidth).toBeLessThanOrEqual(measured.clientWidth);
  } finally {
    await app.close();
  }
});
