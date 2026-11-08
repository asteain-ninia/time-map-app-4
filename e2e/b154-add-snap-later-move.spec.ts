// B154: 追加の道具で既存の頂点へ吸着したとき、吸着先が後の年に動いていても記録が食い違わないこと。
//
// 手順（2026-11-08 のバグ狩りの 1-1）: 0 年に甲を描く → 3000 年に「頂点」で甲の右上の角を動かす →
// 2000 年に乙を描き、甲の角へ吸着させる。直す前は、乙を確定した瞬間に 3000 年の甲の角が元の位置に
// 戻って見え、保存して開き直すと「共有頂点の座標が歴史間で食い違っている」の修復を聞かれた。
// 単体（`src/ui/consistency-binding.add-snap.test.tsx`）は記録の形を、ここは画面の操作から保存・開き直しまでを見る。
//
// 決まりは「頂点」で引いた吸着（G1）と同じで、吸着先が動く年から先は乙が自分の頂点を元の場所に持つ。
// 甲の角が乙の側へ動いたときは 3000 年に甲と乙が重なるので、追加の確定で重なりの板が出る（2 本目）。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { test, expect, type Locator, type Page } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  armVertexTool,
  committedVertices,
  drawFace,
  jumpToYear,
  launchApp,
  loadProject,
  squareCorners,
  worldToClient,
} from './helpers';

interface Pos {
  readonly id: string;
  readonly lon: number;
  readonly lat: number;
}

async function verts(page: Page, id: string): Promise<Pos[]> {
  const m = await committedVertices(page, id);
  return [...m.entries()].map(([k, v]) => ({ id: k, lon: Number(v.lon.toFixed(3)), lat: Number(v.lat.toFixed(3)) }));
}

const byId = (list: readonly Pos[], id: string): Pos | undefined => list.find((v) => v.id === id);

async function dragVertex(page: Page, at: { lon: number; lat: number }, dx: number, dy: number): Promise<void> {
  const s = await worldToClient(page, at);
  await page.mouse.move(s.x, s.y);
  await page.mouse.down();
  await page.mouse.move(s.x + dx, s.y + dy, { steps: 6 });
  await page.mouse.up();
}

/** 重なりの行で、残す面を名前で選ぶ（名前は検査が描いた面のデータで、画面の文言ではない）。 */
async function keepFace(row: Locator, name: string): Promise<void> {
  await row.getByRole('radio', { name: new RegExp(name) }).check();
}

/** 保存して同じファイルを開き直す。修復の板が出たら 'repair' を返す。 */
async function saveAndReopen(page: Page, file: string): Promise<string> {
  await page.getByTestId('statusbar').click();
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', { timeout: 30_000 });
  return Promise.race([
    loadProject(page, file).then((x) => x as string),
    page.getByTestId('repair-dialog').waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'repair'),
  ]);
}

/** 0 年に甲を描き、3000 年に右上の角を画面で (dx, dy) だけ動かす。甲の id、動かす前の角、動かした後の角を返す。 */
async function drawAndMoveCornerLater(page: Page, dx: number, dy: number) {
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const idA = await drawFace(page, squareCorners(cx - 120, cy, 80), { name: '甲' });
  const vA = await verts(page, idA);
  const corner = vA.reduce((a, c) => (c.lon + c.lat > a.lon + a.lat ? c : a), vA[0]!);
  const lowerRight = vA.reduce((a, c) => (c.lon - c.lat > a.lon - a.lat ? c : a), vA[0]!);
  await jumpToYear(page, 3000);
  await armVertexTool(page);
  await page.mouse.click(cx - 120, cy);
  await dragVertex(page, corner, dx, dy);
  await expect.poll(async () => byId(await verts(page, idA), corner.id)?.lon).not.toBe(corner.lon);
  const moved = byId(await verts(page, idA), corner.id)!;
  return { idA, corner, lowerRight, moved };
}

test.describe('B154 — 追加で吸着した角が後の年に動いても、記録が食い違わない', () => {
  test('1 点を甲の角へ吸着（角は甲の内側へ動く）: 3000 年の甲の角は動いたまま、取り消しで戻り、開き直しても修復を聞かれない', async () => {
    test.setTimeout(180_000);
    const dir = mkdtempSync(join(tmpdir(), 'tmap-e2e-b154-'));
    const file = join(dir, 'b154.gimoza');
    const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: file } });
    try {
      const { idA, corner, moved } = await drawAndMoveCornerLater(page, -20, 20);

      await jumpToYear(page, 2000);
      await armAddAreaTool(page);
      const s = await worldToClient(page, corner);
      await page.mouse.move(s.x + 2, s.y + 2);
      await page.mouse.click(s.x + 2, s.y + 2);
      await page.mouse.click(s.x + 120, s.y);
      await page.mouse.click(s.x + 120, s.y - 100);
      await page.mouse.click(s.x, s.y - 100);
      await page.getByTestId('add-complete').click();
      await page.getByTestId('add-name').fill('乙');
      await page.getByTestId('add-save').click();
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      const idB = (await page.getByTestId('app-active-feature').innerText()).trim();

      // 2000 年は甲の角を共有している（吸着が効いた）。
      expect(byId(await verts(page, idB), corner.id)).toEqual(corner);
      // 3000 年の甲の角は動いたまま。乙は元の場所に自分の頂点を持つ。
      await jumpToYear(page, 3000);
      expect(byId(await verts(page, idA), corner.id)).toEqual(moved);
      const bLater = await verts(page, idB);
      expect(byId(bLater, corner.id)).toBeUndefined();
      expect(bLater.some((v) => v.lon === corner.lon && v.lat === corner.lat)).toBe(true);

      // 取り消すと乙が消え、甲の角は動いたまま。やり直しても同じ。
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+z');
      await expect.poll(async () => (await verts(page, idB)).length).toBe(0);
      expect(byId(await verts(page, idA), corner.id)).toEqual(moved);
      await page.keyboard.press('Control+y');
      await expect.poll(async () => (await verts(page, idB)).length).toBeGreaterThan(0);
      expect(byId(await verts(page, idA), corner.id)).toEqual(moved);

      expect(await saveAndReopen(page, file)).toBe('loaded');
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('甲の右の辺の両端へ吸着（右上の角が乙の側へ動く）: 3000 年の重なりを板で聞き、開き直しても修復を聞かれない', async () => {
    test.setTimeout(180_000);
    const dir = mkdtempSync(join(tmpdir(), 'tmap-e2e-b154-'));
    const file = join(dir, 'b154-edge.gimoza');
    const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: file } });
    try {
      const { idA, corner, lowerRight, moved } = await drawAndMoveCornerLater(page, 30, -30);

      await jumpToYear(page, 2000);
      await armAddAreaTool(page);
      const s1 = await worldToClient(page, corner);
      const s2 = await worldToClient(page, lowerRight);
      await page.mouse.move(s1.x + 2, s1.y + 2);
      await page.mouse.click(s1.x + 2, s1.y + 2);
      await page.mouse.click(s1.x + 100, s1.y);
      await page.mouse.click(s2.x + 100, s2.y);
      await page.mouse.move(s2.x + 2, s2.y - 2);
      await page.mouse.click(s2.x + 2, s2.y - 2);
      await page.getByTestId('add-complete').click();
      await page.getByTestId('add-name').fill('乙');
      await page.getByTestId('add-save').click();
      // 3000 年に甲の角が乙へ食い込むので重なりの板が出る。甲を残し、乙を削る。
      await expect(page.getByTestId('conflict-dialog')).toBeVisible();
      const guide = page.getByTestId('conflict-guide');
      if (await guide.isVisible()) await page.getByTestId('conflict-guide-close').click();
      const row = page.getByTestId('conflict-rows').locator('li').first();
      await expect(row.getByTestId('conflict-row-features')).toContainText('甲');
      await expect(row.getByTestId('conflict-row-features')).toContainText('乙');
      await keepFace(row, '甲');
      await page.getByTestId('conflict-apply').click();
      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      const idB = (await page.getByTestId('app-active-feature').innerText()).trim();

      const bAt2000 = await verts(page, idB);
      expect(byId(bAt2000, corner.id)).toEqual(corner);
      expect(byId(bAt2000, lowerRight.id)).toEqual(lowerRight);
      await jumpToYear(page, 3000);
      // 3000 年の甲の角は動いたまま（元の位置に戻って見えない）。乙は甲の角の id を引かない。
      expect(byId(await verts(page, idA), corner.id)).toEqual(moved);
      expect(byId(await verts(page, idB), corner.id)).toBeUndefined();

      expect(await saveAndReopen(page, file)).toBe('loaded');
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
