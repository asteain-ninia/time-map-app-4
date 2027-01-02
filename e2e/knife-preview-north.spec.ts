// 継承先を選ぶ画面（FR-93）の分断の下見が、赤道をまたがない地物でも描かれ、北が上であることを確かめる（HB4-1）。
//
// 下見の SVG は、viewBox・`knife-smaller-box` の <rect>・片の <path> を同じ -lat 空間で書く。片だけが +lat 空間だと、
// y の区間が重なるのは `minLat ≤ 0 ≤ maxLat`（赤道をまたぐ地物）だけで、北半球に閉じた地物では片が viewBox の外に
// 落ちて 1px も描かれず、赤い点線の <rect> だけが残る（「四角だけ出る」）。面を地図の中央（緯度 0）に作る検査では
// 片が偶然 viewBox に収まるので、ここでは面を画面の中央より十分上に作り、緯度の帯が北半球に閉じていることを
// 確かめてから縦に切り、画面の DOM（viewBox / path d）を数値で照合する。
//
// 向き: -lat 空間で書いているので、<svg> に CSS `scaleY(-1)` を掛けると二重に反転して上下が逆になる。図形の検査
// だけでは上下の逆を見つけられないので、「北端の SVG y < 南端の SVG y」と「CSS の反転が無いこと」の両方を見る。

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect, type Page } from '@playwright/test';

import { addInputLayerBox, armAddAreaTool, drawFace, enterEditMode, launchApp } from './helpers';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(projectRoot, 'screenshots');
mkdirSync(shotDir, { recursive: true });

async function armKnife(page: Page): Promise<void> {
  await enterEditMode(page);
  const knifeTool = page.getByTestId('tool-edit.knife');
  await expect(knifeTool).toBeEnabled();
  if ((await knifeTool.getAttribute('aria-pressed')) !== 'true') await knifeTool.click();
  await expect(knifeTool).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('knife-input-layer')).toBeVisible();
}

/**
 * `M`/`L` の座標の組をすべて取り出す（`pathFor` が出力するのはこの 2 つだけ）。JS は絶対値が 1e-6 より
 * 小さい数を`-1e-7` のように出力するため、指数表記にも対応しないと `-1` と誤読する。
 */
const NUM = String.raw`-?[\d.]+(?:[eE][-+]?\d+)?`;

function pathYs(d: string): number[] {
  const ys: number[] = [];
  const re = new RegExp(String.raw`[ML]\s*${NUM}\s+(${NUM})`, 'g');
  let m = re.exec(d);
  while (m !== null) {
    ys.push(Number(m[1]));
    m = re.exec(d);
  }
  return ys;
}

/**
 * 計算済みの CSS の transform が、要素を上下に反転しているかを判定する。`style.transform` はインラインの
 * 指定しか取得できず、knife.css に追加された反転を見逃すため、計算済みの行列の縦の倍率を確認する
 * （`matrix(a,b,c,d,e,f)` は d、`matrix3d(...)` は index 5）。
 */
function isVerticallyFlipped(computedTransform: string): boolean {
  const t = computedTransform.trim();
  if (t === '' || t === 'none') return false;
  if (/scaleY\s*\(\s*-/.test(t)) return true;
  const m = /^matrix(3d)?\(([^)]*)\)$/.exec(t);
  if (m === null) return false; // unknown form: let the textual guard above decide
  const n = (m[2] ?? '').split(',').map((s) => Number(s.trim()));
  const yScale = m[1] === '3d' ? n[5] : n[3];
  return yScale !== undefined && Number.isFinite(yScale) && yScale < 0;
}

test.describe('HB4-1 — 継承先モーダルの分断プレビュー(北半球の地物でも描かれ、北が上)', () => {
  test('赤道をまたがない面を縦に切断 → 片の形が viewBox 内に描かれ、北が上を向く', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // --- 1. 画面中央より十分上に面を作る(既定カメラでは画面中央 = 緯度 0)。 ---
      // 形は **北を向いた三角形**。上下対称な矩形だと「北が上」かどうかが
      // スクショで判別できず、上下逆さのデグレを目視で見逃すため(診断 §6)。
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cx = b.x + b.width / 2;
      // 固定 px（cy-200 / cy-70）だと
      // 三角形の頂点が地図セルの外へ出て、切断の上端クリックがナイフのガイド帯（地図セル上端
      // +12..48）に当たって失敗する。座標は地図セルの高さから計算する。条件は 2 つ: ①面全体が赤道
      // （既定カメラでは地図セルの中央）より北 ②切断の端点（top-30 / bottom+30）がガイド帯と確定
      // ボタンの帯を避ける。
      const bottom = Math.round(b.y + b.height * 0.46); // 底辺(南) — 赤道より北
      const top = Math.round(bottom - b.height * 0.22); // 頂点(北の尖り)
      // drawFace が頂点数 3 の一致確認 → 完了 → 保存 → 選択の再解決待ちまで行う。
      await drawFace(page, [
        [cx, top],
        [cx + 100, bottom],
        [cx - 100, bottom],
      ] as const);

      // --- 2. 緯度帯が北半球に閉じている(= 旧バグの発火条件)ことを裏取りする。 ---
      const latBand = await page.evaluate(
        ([yTop, yBottom, x]) => {
          const w = window as unknown as {
            __E2E__: {
              screenToWorld: (sx: number, sy: number) => { lon: number; lat: number } | null;
            };
          };
          return {
            top: w.__E2E__.screenToWorld(x, yTop),
            bottom: w.__E2E__.screenToWorld(x, yBottom),
          };
        },
        [top, bottom, cx] as const,
      );
      console.log(`KNIFE-PREVIEW-NORTH: latBand=${JSON.stringify(latBand)}`);
      expect(latBand.bottom, 'screenToWorld(bottom) returned null').not.toBeNull();
      // 面全体が赤道より北 = viewBox の y 窓と片の y 範囲が分離しうる条件。
      expect(latBand.bottom!.lat).toBeGreaterThan(0);
      expect(latBand.top!.lat).toBeGreaterThan(latBand.bottom!.lat);

      // --- 3. ナイフで面の上下を貫く縦一直線を引く(境界を 2 回跨ぐ → 2 片)。 ---
      // x は頂点から少しずらす(頂点を通す縮退切断を避ける)。斜辺と底辺を 1 回ずつ
      // 跨ぐので 2 片になり、どちらの片も上下非対称に残る。
      const cutX = cx + 35;
      await armKnife(page);
      await page.mouse.click(cutX, top - 30);
      await page.mouse.click(cutX, bottom + 30);
      await expect(page.getByTestId('knife-cut-count')).toHaveText('2');

      await page.getByTestId('knife-confirm-cut').click();
      const rejected = page.getByTestId('knife-rejected');
      if ((await rejected.count()) > 0) {
        throw new Error(`knife cut was rejected: ${((await rejected.textContent()) ?? '').trim()}`);
      }
      await expect(page.getByTestId('knife-inheritor-modal-root')).toBeVisible();

      // --- 4. モーダルの実 DOM を数値照合する。 ---
      const geom = await page.evaluate(() => {
        const svg = document.querySelector('[data-testid="knife-preview"]');
        const rect = document.querySelector('[data-testid="knife-smaller-box"]');
        return {
          viewBox: (svg?.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number),
          // COMPUTED (not inline): catches a scaleY(-1) arriving via knife.css.
          transform: svg === null ? '' : getComputedStyle(svg).transform,
          paths: Array.from(document.querySelectorAll('[data-testid^="knife-preview-"]')).map(
            (p) => p.getAttribute('d') ?? '',
          ),
          rect: { y: Number(rect?.getAttribute('y')), h: Number(rect?.getAttribute('height')) },
        };
      });
      console.log(`KNIFE-PREVIEW-NORTH: geom=${JSON.stringify(geom).slice(0, 800)}`);

      const [, vbY, , vbH] = geom.viewBox as [number, number, number, number];
      expect(geom.paths.length).toBe(2);
      const ys = geom.paths.flatMap((d) => pathYs(d));
      expect(ys.length).toBeGreaterThan(0);

      // 実機の緯度は割り切れない値なので `vbY + vbH` は片の座標と ~1e-15 ずれる。
      // 窓の高さに比例した許容量で丸めを吸収する(旧バグのズレは「窓の高さ 1 個分
      // 以上」= 数十度 なので、この許容量でも取りこぼさない)。
      const eps = Math.abs(vbH) * 1e-9;

      // THE ASSERTION: 片の座標は viewBox の y 窓の内側 = 実際に描画される。
      for (const y of ys) {
        expect(y).toBeGreaterThanOrEqual(vbY - eps);
        expect(y).toBeLessThanOrEqual(vbY + vbH + eps);
      }
      // 小さい方ボックスも同じ空間。
      expect(geom.rect.y).toBeGreaterThanOrEqual(vbY - eps);
      expect(geom.rect.y + geom.rect.h).toBeLessThanOrEqual(vbY + vbH + eps);

      // 北が上: 面は北半球に閉じている(lat > 0)ので -lat 空間の y はすべて負。
      // SVG は y-down なので、より北 (= より小さい y) が画面上側に来る。
      expect(Math.max(...ys)).toBeLessThan(0);
      // 図形の座標がすでに北を上にしているので、CSS でも反転すると上下が逆になる。
      expect(
        isVerticallyFlipped(geom.transform),
        `preview <svg> computed transform "${geom.transform}" flips y (二重反転)`,
      ).toBe(false);

      // --- 5. 目視用スクショ(片の形が出ていること / 北が上であること)。 ---
      await page.screenshot({ path: resolve(shotDir, 'knife-preview-north-modal.png') });
      await page
        .getByTestId('knife-inheritor-dialog')
        .screenshot({ path: resolve(shotDir, 'knife-preview-north-dialog.png') });
    } finally {
      await app.close();
    }
  });
});
