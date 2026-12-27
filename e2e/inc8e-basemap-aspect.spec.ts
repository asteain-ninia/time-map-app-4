// 増分 8E — G-10（FR-04）: 2:1 でない画像を背景地図に差し替えようとすると、補正の提案が出る。
//
// 地図は正距円筒（横が縦の 2 倍＝2:1）で描くので、2:1 でない画像をそのまま使うと引き伸ばされて
// 歪む。これまでは黙って採用していた（現状分析 §6.2 の G-10）。完了の定義:
// 「3:2 の画像を背景に差し替えようとすると補正の提案が出る」。
//
// 画像の選択はネイティブのダイアログなので、main 側の `dialog.showOpenDialog` をこの
// テストの間だけ差し替えて、書き出した PNG を選ばせる（アプリのコードは変えない）。

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { test, expect } from '@playwright/test';
import { unzipSync } from 'fflate';

import { openSettingsAndReplace, samplePng, stubImagePicker, writePng } from './basemap-image-helpers';
import { loadProject, launchApp } from './helpers';
import { BASEMAP_ASPECT_STRINGS } from '../src/ui/file-ops/strings';
import { FRESH_LAUNCH } from './shared-launch';

/** 保存したファイルの中の、背景地図の参照（`baseMap`）を JSON の中から探す。 */
function baseMapOf(entries: Record<string, Uint8Array>): unknown {
  for (const [name, bytes] of Object.entries(entries)) {
    if (!name.endsWith('.json')) continue;
    const found = findKey(JSON.parse(new TextDecoder().decode(bytes)) as unknown, 'baseMap');
    if (found !== undefined) return found;
  }
  return undefined;
}

function findKey(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  if (key in value) return (value as Record<string, unknown>)[key];
  for (const v of Object.values(value)) {
    const found = findKey(v, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

test.describe('増分 8E — G-10: 背景地図の縦横比', () => {
  test('3:2 の画像に差し替えようとすると補正の提案が出て、補正すると 2:1 の画像で保存される', async () => {
    test.setTimeout(120_000);
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-basemap-aspect-'));
    const target = join(workDir, 'aspect.gimoza');
    const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
    try {
      await stubImagePicker(app, await writePng(page, workDir, 300, 200));
      await openSettingsAndReplace(page);

      // 補正の提案（設計書 §F の G-10 の文）。設定の板の上に出て、押せる。
      const dialog = page.getByTestId('basemap-aspect-dialog');
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId('basemap-aspect-question')).toHaveText(
        'この画像の縦横比は 3:2 です。2:1 に補正しますか、このまま使用しますか。',
      );
      await expect(page.getByTestId('basemap-aspect-keep')).toBeVisible();
      // 補正すると地図の上で絵がずれることを言う（増分 8E の手直し。反証 2-4）。
      await expect(page.getByTestId('basemap-aspect-shift')).toHaveText(
        '余白を追加するため、画像は横方向に縮んで見え、地図の端の地物と位置が合わなくなることがあります。',
      );
      await page.getByTestId('basemap-aspect-correct').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText('2:1 に補正済み');

      // 保存したファイルの背景地図は 400×200（縦はそのまま、横に余白を足して 2:1）。
      // 選んだ画像は設定の［保存］で差し替わる（バグ狩り 2026-11-08-4 の 1-4）。
      await page.getByTestId('settings-save').click();
      await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
      await page.keyboard.press('Control+s');
      await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
      const first = unzipSync(new Uint8Array(readFileSync(target)));
      const image = first['assets/basemap.img'];
      expect(image).toBeDefined();

      // **画像の中身** を見る（増分 8E の手直し。GPT 重 2）: 元の絵は横の真ん中（左右 50px ずつ
      // ずらした位置）にそのまま載り、左上の赤い印も向きも保たれ、足した余白は透明。
      const RED = [255, 0, 0, 255];
      const BLUE = [0x33, 0x66, 0xaa, 255];
      const sample = await samplePng(page, image!, [
        [60, 10], // 元の (10,10)＝左上の赤い印
        [95, 45], // 元の (45,45)＝印の内側の右下の角あたり
        [250, 100], // 元の (200,100)＝地
        [340, 190], // 元の (290,190)＝右下の地
        [10, 100], // 左の余白
        [45, 10], // 印のすぐ左（余白）
        [390, 100], // 右の余白
      ]);
      expect({ width: sample.width, height: sample.height }).toEqual({ width: 400, height: 200 });
      expect(sample.pixels[0]).toEqual(RED);
      expect(sample.pixels[1]).toEqual(RED);
      expect(sample.pixels[2]).toEqual(BLUE);
      expect(sample.pixels[3]).toEqual(BLUE);
      for (const i of [4, 5, 6]) expect(sample.pixels[i]![3], `余白 ${String(i)} は透明`).toBe(0);

      // **開き直し**: 保存したファイルを開き、もう一度保存しても、背景の画像と範囲は同じ。
      const baseMapFirst = baseMapOf(first);
      expect(baseMapFirst).toBeDefined();
      expect(await loadProject(page, target)).toBe('loaded');
      rmSync(target);
      // 開き直した直後は変更が無いので、上書き保存は書き込まない（バグ狩り 2026-11-08-3 の 1-5）。
      // 名前を付けて保存で同じ保存先へ書き直す。
      await page.keyboard.press('Control+Shift+s');
      await expect.poll(() => existsSync(target), { timeout: 15_000 }).toBe(true);
      await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
      const second = unzipSync(new Uint8Array(readFileSync(target)));
      expect(Buffer.from(second['assets/basemap.img']!).equals(Buffer.from(image!))).toBe(true);
      expect(baseMapOf(second)).toEqual(baseMapFirst);
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('［キャンセル］なら地図は変わらず、やめたことが状態行に出る', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-basemap-aspect-'));
    const { app, page } = await launchApp();
    try {
      await stubImagePicker(app, await writePng(page, workDir, 300, 200));
      const identity = page.getByTestId('app-identity');
      const before = await identity.textContent();
      await openSettingsAndReplace(page);
      await expect(page.getByTestId('basemap-aspect-dialog')).toBeVisible();
      await page.getByTestId('basemap-aspect-cancel').click();
      await expect(page.getByTestId('basemap-aspect-dialog')).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText(
        'ベースマップの差し替えを中止しました',
      );
      // 未保存の印は立っていない（何も変えていない）。
      await expect(identity).toHaveText(before ?? '');
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('答える前に窓を閉じようとすると、閉じない理由がこの画面の中に出て、画面はそのまま残る（B473）', { annotation: FRESH_LAUNCH }, async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-basemap-aspect-'));
    const { app, page } = await launchApp();
    try {
      await stubImagePicker(app, await writePng(page, workDir, 300, 200));
      await openSettingsAndReplace(page);
      await expect(page.getByTestId('basemap-aspect-dialog')).toBeVisible();
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.close();
      });
      await expect(page.getByTestId('basemap-aspect-close-refused')).toHaveText(BASEMAP_ASPECT_STRINGS.closeRefused);
      await expect(page.getByTestId('basemap-aspect-dialog')).toBeVisible();
      await page.getByTestId('basemap-aspect-cancel').click();
      await expect(page.getByTestId('basemap-aspect-dialog')).toHaveCount(0);
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('2:1 の画像なら聞かずに選べて、設定の［保存］で差し替わり、Ctrl+Z で元の画像へ戻る（1-4）', async () => {
    test.setTimeout(120_000);
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-basemap-aspect-'));
    const target = join(workDir, 'undo.gimoza');
    const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
    try {
      await stubImagePicker(app, await writePng(page, workDir, 400, 200));
      await openSettingsAndReplace(page);
      await expect(page.getByTestId('statusbar-result')).toHaveText(/ベースマップの画像を選択しました。/);
      await expect(page.getByTestId('basemap-aspect-dialog')).toHaveCount(0);
      await page.getByTestId('settings-save').click();
      await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText('ベースマップの差し替え');

      await page.keyboard.press('Control+s');
      await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
      const replaced = unzipSync(new Uint8Array(readFileSync(target)))['assets/basemap.img']!;
      expect((await samplePng(page, replaced, [[0, 0]])).width).toBe(400);

      // Ctrl+Z で差し替え前（新規の既定の地図）へ戻り、保存し直すと画像が変わる。
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('statusbar-result')).toContainText('元に戻しました');
      await page.keyboard.press('Control+s');
      await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
      const restored = unzipSync(new Uint8Array(readFileSync(target)))['assets/basemap.img'];
      expect(restored === undefined || !Buffer.from(restored).equals(Buffer.from(replaced))).toBe(true);
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('画像を選んでも設定の［キャンセル］で閉じれば、地図も未保存の印も変わらない（1-4）', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-basemap-aspect-'));
    const { app, page } = await launchApp();
    try {
      await stubImagePicker(app, await writePng(page, workDir, 400, 200));
      const identity = page.getByTestId('app-identity');
      const before = await identity.textContent();
      await openSettingsAndReplace(page);
      await expect(page.getByTestId('statusbar-result')).toHaveText(/ベースマップの画像を選択しました。/);
      await page.getByTestId('settings-cancel').click();
      await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
      await expect(identity).toHaveText(before ?? '');
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
