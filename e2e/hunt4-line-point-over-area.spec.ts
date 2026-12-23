// バグ狩り 2026-11-08 の 4 回目 1-1 — 国や地方の面の上にある線・点は、「頂点」の道具で頂点を動かせず、
// 線の辺の中点から頂点も足せなかった（頂点を引いても 0px、辺から足すと「隣と共有している辺は…」と断る）。
//
// 原因: 面どうしの重なりを止める滑りの判定（FR-28）が、線・点の頂点にも効いていた。押した点がもう面の
// 内側にあるので、押した位置に止められていた。要件 FR-29「線情報・点情報は面情報と重なってよい」。
//
// 見ること: 面の内側に描いた線の端・辺の中点・点を「頂点」の道具で 40px 上へ引くと、引いたぶん動き、
// 辺の中点からは頂点が 1 つ足される。外洋で全部動く引き方（8 歩に分けて 1 歩ずつ待つ。報告 §5 の L9）で引く。
// 合成の白紙で面を 1 つ描いて試す（実データは要らない）。

import { test, expect, type Page } from '@playwright/test';

import { APP_STRINGS } from '../src/ui/shell/strings';

import {
  addInputLayerBox,
  armVertexTool,
  commitOneFace,
  committedVertices,
  enterAddMode,
  launchApp,
  placeVertices,
  worldToClient,
  type WorldPos,
} from './helpers';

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

/** 線か点を描いて保存し、その id を返す。 */
async function addShape(page: Page, tool: 'tool-add.line' | 'tool-add.point', points: readonly (readonly [number, number])[]): Promise<string> {
  await enterAddMode(page);
  const button = page.getByTestId(tool);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await placeVertices(page, points);
  await expect(page.getByTestId('add-vertex-count')).toHaveText(String(points.length));
  await page.getByTestId('add-complete').click();
  await page.getByTestId('add-save').click();
  await expect(page.getByTestId('add-property-form')).toHaveCount(0);
  const id = ((await page.getByTestId('app-active-feature').textContent()) ?? '').trim();
  expect(id).not.toBe('');
  return id;
}

/** 画面の上での縦の移動量（px。上が正）。 */
async function movedUpPx(page: Page, before: WorldPos, after: WorldPos): Promise<number> {
  const a = await worldToClient(page, before);
  const b = await worldToClient(page, after);
  return a.y - b.y;
}

test('1-1: 面の内側にある線・点を「頂点」の道具で引くと動き、線の辺の中点から頂点を足せる', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    const face = await commitOneFace(page);
    const b = await addInputLayerBox(page);
    expect(face.cx).toBeGreaterThan(b.x);

    // 面（半径 120px）の内側に、横 120px の線と点を描く。面の頂点（四隅）からは十分離す。
    const left: [number, number] = [face.cx - 60, face.cy];
    const right: [number, number] = [face.cx + 60, face.cy];
    const lineId = await addShape(page, 'tool-add.line', [left, right]);
    const pointAt: [number, number] = [face.cx, face.cy + 60];
    const pointId = await addShape(page, 'tool-add.point', [pointAt]);

    // 線の端の頂点を引く。
    await page.getByTestId('tool-edit.select').click();
    await page.mouse.click(right[0], right[1]);
    await expect(page.getByTestId('app-active-feature')).toHaveText(lineId);
    await armVertexTool(page);
    const lineBefore = await committedVertices(page, lineId);
    expect(lineBefore.size).toBe(2);
    // 動かした頂点には新しい番号が発行されるので、番号ではなく座標（右端）で追う。
    const rightBefore = [...lineBefore.values()].sort((p, q) => q.lon - p.lon)[0]!;
    const rightAfter = async (): Promise<WorldPos> =>
      [...(await committedVertices(page, lineId)).values()].sort((p, q) => q.lon - p.lon)[0]!;
    await drag8(page, { x: right[0], y: right[1] }, 0, -40);
    await expect.poll(async () => (await rightAfter()).lat).toBeGreaterThan(rightBefore.lat);
    const lineAfter = await committedVertices(page, lineId);
    expect(await movedUpPx(page, rightBefore, await rightAfter())).toBeGreaterThan(30);

    // 線の辺の中点を引くと、頂点が 1 つ足される。中点は動かした後の線の真ん中。
    const [l, r] = [...lineAfter.values()].sort((p, q) => p.lon - q.lon) as [WorldPos, WorldPos];
    const mid = await worldToClient(page, { lon: (l.lon + r.lon) / 2, lat: (l.lat + r.lat) / 2 });
    await drag8(page, mid, 0, -40);
    await expect.poll(async () => (await committedVertices(page, lineId)).size).toBe(3);
    await expect(page.getByTestId('statusbar-result')).not.toContainText(APP_STRINGS.edgeAddNotPlacedLine);

    // 点を「頂点」の道具で引く。
    await page.getByTestId('tool-edit.select').click();
    await page.mouse.click(pointAt[0], pointAt[1]);
    await expect(page.getByTestId('app-active-feature')).toHaveText(pointId);
    await armVertexTool(page);
    const pointBefore = [...(await committedVertices(page, pointId)).values()][0]!;
    await drag8(page, { x: pointAt[0], y: pointAt[1] }, 0, -40);
    await expect
      .poll(async () => [...(await committedVertices(page, pointId)).values()][0]!.lat)
      .toBeGreaterThan(pointBefore.lat);
    const pointAfter = [...(await committedVertices(page, pointId)).values()][0]!;
    expect(await movedUpPx(page, pointBefore, pointAfter)).toBeGreaterThan(30);
  } finally {
    await app.close();
  }
});
