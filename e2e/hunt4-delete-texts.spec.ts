// バグ狩り 2026-11-08 の 4 回目 1-3・1-8 — 消す前の板の文と、消した結果を一致させる。
//
// 1-3: 最初の錨を消すと次の錨の年まで地物が存在しなくなるのに、板は「1 つ前の記録の姿がそのまま続く」と
//      言っていた（最初の錨には 1 つ前の姿が無い）。動きは FR-54（最初の錨の開始が存在の始まり）のとおりで
//      変えず、板が「○年から始まるようになり、それより前の年には存在しなくなります」と言う。
// 1-8: 線の頂点を消して 2 点未満にすると、板は「この年からこの地物そのものが消えます」と言うが、後の年に
//      錨があると、その年からまた現れる。消すのはその年から次の錨の前までなので、板が再び現れる年を言う。
//
// 白紙に面と線を描いて試す（実データは要らない）。

import { test, expect, type Page } from '@playwright/test';

import {
  armVertexTool,
  clickClearOfStickyBars,
  commitOneFace,
  committedVertices,
  enterAddMode,
  jumpToYear,
  launchApp,
  listedFeatureCount,
  openPropertySection,
  placeVertices,
  worldToClient,
} from './helpers';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';

async function countListed(page: Page, name: string): Promise<number> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  return listedFeatureCount(page);
}

async function selectInList(page: Page, name: string, id: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  await page.getByTestId(`feature-list-item-${id}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(id);
}

/** 8 歩に分けて、1 歩ずつ待って引く。 */
async function drag8(page: Page, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) {
    await page.mouse.move(from.x + (dx * i) / 8, from.y + (dy * i) / 8);
    await page.waitForTimeout(40);
  }
  await page.mouse.up();
}

test('1-3: 最初の錨を消す板は、次の錨の年から始まると言い、そのとおりになる', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    await jumpToYear(page, 0);
    const face = await commitOneFace(page);
    await page.getByTestId('tool-edit.select').click();
    // 2000 年で名前を変えて保存する（錨は 0 年と 2000 年の 2 本）。
    await jumpToYear(page, 2000);
    await selectInList(page, '', face.faceId);
    await page.getByTestId('sidebar-tab-properties').click();
    await page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true }).fill('二千年の名');
    await page.getByTestId('save-button').click();
    await openPropertySection(page, 'anchor-section');
    await expect(page.locator('[data-testid^="anchor-row-"]')).toHaveCount(2);

    await jumpToYear(page, 100);
    await page.getByTestId('sidebar-tab-properties').click();
    await openPropertySection(page, 'anchor-section');
    await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-summary-"]').first());
    await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-delete-"]:not([data-testid*="reason"])').first());
    const gone = page.getByTestId('anchor-delete-impact-gone');
    await expect(gone).toContainText('最初の記録のため');
    await expect(gone).toContainText('2000年から始まり');
    await expect(gone).not.toContainText('1 つ前の記録の状態が継続します');
    await page.getByTestId('anchor-delete-impact-confirm').click();
    await expect(page.getByTestId('anchor-delete-impact')).toHaveCount(0);
    await expect(page.getByTestId('statusbar-result')).toContainText('歴史の錨の削除を実行しました');
    await expect(page.getByTestId('statusbar-undo')).toHaveAttribute('title', /歴史の錨の削除/);

    // 文のとおり、2000 年より前には存在せず、2000 年からは存在する。
    expect(await countListed(page, '二千年の名')).toBe(0);
    await jumpToYear(page, 1999);
    expect(await countListed(page, '二千年の名')).toBe(0);
    await jumpToYear(page, 2000);
    expect(await countListed(page, '二千年の名')).toBe(1);
  } finally {
    await app.close();
  }
});

test('1-3: 2 本目の錨を消す板は、今までどおり 1 つ前の姿が続くと言う', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    await jumpToYear(page, 0);
    const face = await commitOneFace(page);
    await page.getByTestId('tool-edit.select').click();
    await jumpToYear(page, 2000);
    await selectInList(page, '', face.faceId);
    await page.getByTestId('sidebar-tab-properties').click();
    await page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true }).fill('二千年の名');
    await page.getByTestId('save-button').click();
    await openPropertySection(page, 'anchor-section');
    await expect(page.locator('[data-testid^="anchor-row-"]')).toHaveCount(2);

    await page.getByTestId('sidebar-tab-properties').click();
    await openPropertySection(page, 'anchor-section');
    await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-summary-"]').last());
    await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-delete-"]:not([data-testid*="reason"])').last());
    const gone = page.getByTestId('anchor-delete-impact-gone');
    await expect(gone).toContainText('1 つ前の記録の状態が継続します');
    await expect(gone).not.toContainText('最初の記録のため');
    await page.getByTestId('anchor-delete-impact-cancel').click();
  } finally {
    await app.close();
  }
});

test('1-8: 線を 2 点未満にする板は、後の年の錨で再び現れることを言い、そのとおりになる', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    await jumpToYear(page, 0);
    await enterAddMode(page);
    await page.getByTestId('tool-add.line').click();
    const box = (await page.getByTestId('add-input-layer').boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await placeVertices(page, [
      [cx - 120, cy + 40],
      [cx, cy - 40],
      [cx + 120, cy + 40],
    ]);
    await expect(page.getByTestId('add-vertex-count')).toHaveText('3');
    await page.getByTestId('add-complete').click();
    await page.getByTestId('add-name').fill('後の錨の線');
    await page.getByTestId('add-save').click();
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    const lineId = ((await page.getByTestId('app-active-feature').textContent()) ?? '').trim();
    expect(lineId).not.toBe('');
    await page.getByTestId('tool-edit.select').click();

    // 2000 年で真ん中の頂点を動かす（2000 年に錨ができる）。
    await jumpToYear(page, 2000);
    await selectInList(page, '後の錨の線', lineId);
    await armVertexTool(page);
    const before2000 = await committedVertices(page, lineId);
    // 一覧で選ぶと視点が地物へ合うので、画面の位置は記録の座標から引き直す。
    const middle = [...before2000.values()][1]!;
    await drag8(page, await worldToClient(page, middle), 0, -30);
    await expect.poll(async () => committedVertices(page, lineId)).not.toEqual(before2000);

    // 1000 年で頂点を 2 つ消す。2 つ目の板が「2000年の記録で再び現れます」と言う。
    await jumpToYear(page, 1000);
    await selectInList(page, '後の錨の線', lineId);
    await armVertexTool(page);
    for (let i = 0; i < 2; i += 1) {
      const vs = [...(await committedVertices(page, lineId)).values()];
      const p = await worldToClient(page, vs[vs.length - 1]!);
      await page.mouse.click(p.x, p.y);
      await page.keyboard.press('Delete');
      const dlg = page.getByTestId('vertex-delete-impact');
      await expect(dlg).toBeVisible();
      if (i === 1) {
        await expect(dlg).toContainText('この年からこの地物は存在しなくなります');
        await expect(dlg).toContainText('2000年の記録から再び存在します');
      } else {
        await expect(dlg).toContainText('この地物は残ります');
      }
      await page.getByTestId('vertex-delete-impact-confirm').click();
      await expect(dlg).toHaveCount(0);
    }

    // 文のとおり、1000〜1999 年は存在せず、2000 年からまた現れる。0 年は元のまま。
    expect(await countListed(page, '後の錨の線')).toBe(0);
    await jumpToYear(page, 1999);
    expect(await countListed(page, '後の錨の線')).toBe(0);
    await jumpToYear(page, 2000);
    expect(await countListed(page, '後の錨の線')).toBe(1);
    await jumpToYear(page, 0);
    expect(await countListed(page, '後の錨の線')).toBe(1);
  } finally {
    await app.close();
  }
});
