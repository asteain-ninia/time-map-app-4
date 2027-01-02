// マウスを動かさない Ctrl 操作、確定拒否後の配置、格子へ寄せた座標を実際の Electron で検査する。
import { expect, test, type Page } from '@playwright/test';
import { ADD_STRINGS } from '../src/ui/add/strings';
import { addInputLayerBox, armAddAreaTool, drawFace, launchApp, squareCorners, type ScreenPoint } from './helpers';

async function createSquare(page: Page) {
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const corners = squareCorners(b.x + b.width / 2, b.y + b.height / 2, 55);
  await drawFace(page, corners, { name: 'A国' });
  await armAddAreaTool(page);
  return corners[0]!;
}

test('Ctrlの上げ下げだけで同じ角の拒否が消え、戻る', async () => {
  const { app, page } = await launchApp();
  try {
    const [left, top] = await createSquare(page);
    const next = page.getByTestId('option-bar-next-step');
    const count = page.getByTestId('add-vertex-count');
    await page.mouse.click(left, top);
    await expect(count).toHaveText('1');
    await page.mouse.move(left - 4, top - 4);
    await expect(next).toHaveText(ADD_STRINGS.snapAlreadyUsed);
    await page.keyboard.down('Control');
    try {
      // ここでmouse.moveを呼ばない。キーだけで予告が更新される。
      await expect(next).not.toHaveText(ADD_STRINGS.snapAlreadyUsed);
      await expect(next).not.toHaveText(ADD_STRINGS.snapPreview('A国'));
    } finally {
      await page.keyboard.up('Control');
    }
    await expect(next).toHaveText(ADD_STRINGS.snapAlreadyUsed);
    await page.mouse.down(); await page.mouse.up();
    await expect(count).toHaveText('1');
    await page.keyboard.down('Control');
    try {
      await expect(next).not.toHaveText(ADD_STRINGS.snapAlreadyUsed);
      await page.mouse.down(); await page.mouse.up();
      await expect(count).toHaveText('2');
    } finally {
      await page.keyboard.up('Control');
    }
  } finally {
    await app.close();
  }
});

test('確定を断った案内は点を置けた後、次の拒否予告を妨げない', async () => {
  const { app, page } = await launchApp();
  try {
    const [left, top] = await createSquare(page);
    const next = page.getByTestId('option-bar-next-step');
    const count = page.getByTestId('add-vertex-count');
    for (const x of [left, left - 30, left - 60]) await page.mouse.click(x, top);
    await expect(count).toHaveText('3');
    await page.getByTestId('add-complete').click();
    await expect(next).toContainText('面積がありません');
    await page.mouse.move(left - 65, top - 35);
    await expect(next).toContainText('面積がありません');
    await page.mouse.click(left - 65, top - 35);
    await expect(count).toHaveText('4');
    await page.mouse.move(left - 4, top - 4);
    await expect(next).toHaveText(ADD_STRINGS.snapAlreadyUsed);
    await page.mouse.down(); await page.mouse.up();
    await expect(count).toHaveText('4');
    await expect(next).toHaveText(ADD_STRINGS.snapAlreadyUsed);
  } finally {
    await app.close();
  }
});

/** 画面の実際の座標変換を 2 点読み取り、世界座標を画面座標へ変換する（描画は差し替えない）。 */
async function worldToScreen(page: Page) {
  const b = await addInputLayerBox(page);
  const [a,d] = await page.evaluate(([x,y]) => {
    const h = (window as unknown as { __E2E__: { screenToWorld(x: number,y: number): {lon:number;lat:number} } }).__E2E__;
    return [h.screenToWorld(x!,y!),h.screenToWorld(x!+100,y!+100)];
  }, [b.x,b.y]);
  if (!a || !d || a.lon === d.lon || a.lat === d.lat) throw new Error('地図の変換が使えない');
  return (lon:number,lat:number):ScreenPoint => [
    b.x + (lon-a.lon)*100/(d.lon-a.lon), b.y + (lat-a.lat)*100/(d.lat-a.lat),
  ];
}
async function ensureGrid(page: Page, on: boolean) {
  const button = page.getByTestId('option-snap-button');
  await button.click();
  const grid = page.getByTestId('add-grid-snap');
  await expect(grid).toBeVisible();
  if ((await grid.isChecked()) !== on) await grid.click();
  if (on) await expect(grid).toBeChecked();
  else await expect(grid).not.toBeChecked();
  await button.click();
}

test('グリッドONの内側クリックが境界へ寄るとき、予告も拒否しない', async () => {
  const { app, page } = await launchApp();
  try {
    await armAddAreaTool(page);
    const toScreen = await worldToScreen(page);
    const count = page.getByTestId('add-vertex-count');
    const next = page.getByTestId('option-bar-next-step');
    // 最初の点で作図を始めてからグリッドをONにし、点を戻す。
    await page.mouse.click(...toScreen(0,0));
    await expect(count).toHaveText('1');
    await ensureGrid(page,true);
    await page.getByTestId('add-undo').click();
    await expect(count).toHaveText('0');
    await drawFace(page, [toScreen(0,0),toScreen(20,0),toScreen(20,20),toScreen(0,20)],{name:'A国'});
    await armAddAreaTool(page);
    const projected = await worldToScreen(page);
    await page.mouse.click(...projected(-20,10));
    await expect(count).toHaveText('1');
    await ensureGrid(page,false);
    await page.mouse.move(...projected(2,10));
    await expect(next).toContainText('内側');
    await ensureGrid(page,true);
    await page.mouse.move(...projected(2,10));
    await expect(next).not.toContainText('内側');
    await page.mouse.down(); await page.mouse.up();
    await expect(count).toHaveText('2');
  } finally {
    await app.close();
  }
});
