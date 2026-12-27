// 読み込みの修復で「重なり分を片方から差し引きます。」を選ぶ道を、マウスのクリックだけで通す。
//
// 重なりの解決の画面は、修復の画面の幕（`file-ops-backdrop`）と同じ層の中に出る。その層は
// `pointer-events: none` で、受け直す指定が無いと、画面は見えているのにクリックが背後の幕に取られ、
// 残す地物も［適用］も［キャンセル］も押せない。jsdom は覆いを持たないので単体では見えない。
// この検査では `force` と DOM の `click()` を使わない（届かないことを見逃す）。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import { enterEditMode, jumpToYear, launchApp, leafReport, loadProject } from './helpers';

/** 40 度角の面 2 枚が、経度 10 度ぶん（それぞれの幅の 4 分の 1）重なっているファイルを書く。 */
function writeOverlapping(): string {
  const a = leafTile('a', -40, -20, 40, 40);
  const b = leafTile('b', -10, -20, 40, 40);
  const path = test.info().outputPath('overlapping.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [
        history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
      ],
    }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

/** 修復の画面で差し引きを選び、［修復して読み込む］で重なりの解決の画面へ進む。 */
async function openSubtraction(page: Page): Promise<void> {
  await page.getByTestId('repair-option-0-choose-subtraction').click();
  await expect(page.getByTestId('repair-option-0-choose-subtraction')).toBeChecked();
  await page.getByTestId('repair-apply').click();
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
}

test('修復の差し引き: マウスだけで残す地物を選び、［適用］で読み込みが終わる', async () => {
  const path = writeOverlapping();
  const { app, page } = await launchApp();
  // 押せないときに、何に取られたかの記録を残して早く落ちるようにする。
  page.setDefaultTimeout(5_000);
  try {
    const loading = loadProject(page, path).catch((e: unknown) => String(e));
    await expect(page.getByTestId('repair-dialog')).toBeVisible();
    await openSubtraction(page);

    const rows = page.getByTestId('conflict-rows').locator('li');
    await expect(rows).toHaveCount(1);
    const keepA = rows.getByRole('radio', { name: /leaf-a/ });
    const apply = page.getByTestId('conflict-apply');
    await expect(apply).toBeDisabled();
    await keepA.click();
    await expect(keepA).toBeChecked();
    await expect(apply).toBeEnabled();
    await apply.click();

    expect(await loading).toBe('loaded');
    await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);

    // 選んだほうは元のまま、もう一方だけが重なり分（幅の 4 分の 1）を失っている。
    await jumpToYear(page, 1200);
    const report = await leafReport(page, { ids: ['a', 'b'] });
    const area = (id: string): number => report.entries.find((e) => e.id === id)?.areaKm2 ?? 0;
    expect(report.maxPairOverlapKm2).toBeCloseTo(0, 3);
    expect(area('a')).toBeGreaterThan(0);
    expect(area('b') / area('a')).toBeCloseTo(0.75, 3);
  } finally {
    await app.close();
  }
});

test('修復の差し引き: ［キャンセル］をマウスで押すと修復の画面へ戻り、選び直せる', async () => {
  const path = writeOverlapping();
  const { app, page } = await launchApp();
  page.setDefaultTimeout(5_000);
  try {
    const loading = loadProject(page, path).catch((e: unknown) => String(e));
    const repair = page.getByTestId('repair-dialog');
    const conflict = page.getByTestId('conflict-dialog');
    await expect(repair).toBeVisible();
    await openSubtraction(page);

    await page.getByTestId('conflict-cancel').click();
    await expect(conflict).toHaveCount(0);
    await expect(repair).toBeVisible();

    // 戻った画面はそのまま使える。もう一度進んでから戻り、読み込みをやめる。
    await openSubtraction(page);
    await page.getByTestId('conflict-cancel').click();
    await expect(conflict).toHaveCount(0);
    await page.getByTestId('repair-abort').click();
    expect(await loading).toBe('not-loaded');
    await expect(repair).toHaveCount(0);
  } finally {
    await app.close();
  }
});


test('B1045: 重なりを残して開いた地図で名前を保存しても、元の重なりは残る', async () => {
  const { app, page } = await launchApp();
  try {
    const loading = loadProject(page, writeOverlapping());
    await expect(page.getByTestId('repair-dialog')).toBeVisible();
    await expect(page.getByTestId('repair-option-0-keep-overlap')).toBeChecked();
    await page.getByTestId('repair-apply').click();
    expect(await loading).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page, 1200);
    const before = await leafReport(page, { ids: ['a', 'b'] });
    expect(before.maxPairOverlapKm2).toBeGreaterThan(0);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('feature-list-item-a').click();
    await page.getByTestId('sidebar-tab-properties').click();
    await page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true }).fill('改名した地物');
    await page.getByTestId('save-button').click();
    await expect.poll(async () => (await leafReport(page, { ids: ['a'] })).entries[0]?.name).toBe('改名した地物');
    await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
    const after = await leafReport(page, { ids: ['a', 'b'] });
    expect(after.maxPairOverlapKm2).toBeCloseTo(before.maxPairOverlapKm2, 5);
    expect(after.entries.map((e) => [e.id, e.areaKm2])).toEqual(before.entries.map((e) => [e.id, e.areaKm2]));
  } finally {
    await app.close();
  }
});
