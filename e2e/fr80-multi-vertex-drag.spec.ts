// 複数の頂点をまとめて動かす（FR-80）。矩形で選んだ頂点の 1 つを掴んで引くと、選んだ頂点が全部動くことを、本物の
// ポインタの操作と、描かれた頂点の印の世界座標（`__E2E__`）で確かめる。選択を App が編集のドラッグへ渡していない、
// 頂点の印がドラッグ中の形を見ていない、といった結線の欠けは、単体テストでは見つからない（教訓 5.7）。
//
// 固定する契約:
//   1. 矩形選択した 2 頂点のうち 1 つを掴むと、ドラッグ中プレビューで **両方** が動く。
//   2. 解放後のコミット結果でも両方が **同一ベクトル** で動いている (形がひしゃげない)。
//   3. 選択していない頂点は 1mm も動かない。
//   4. Ctrl+Z 一回で **両方まとめて** 元に戻る (FR-80「単一の編集操作として扱う」)。

import { test, expect, type Page } from '@playwright/test';

import {
  armVertexTool,
  commitOneFace,
  enterEditMode,
  launchApp,
  type WorldPos,
  vertexHandlePositions,
} from './helpers';

const EPS = 1e-9;

function samePoint(a: WorldPos, b: WorldPos, eps = EPS): boolean {
  return Math.abs(a.lon - b.lon) <= eps && Math.abs(a.lat - b.lat) <= eps;
}

/** The handles of `list` that are NOT (within eps) any of `reference`. */
function notIn(list: readonly WorldPos[], reference: readonly WorldPos[], eps = EPS): WorldPos[] {
  return list.filter((h) => !reference.some((r) => samePoint(h, r, eps)));
}

/** Sorted by longitude — a rigid translation preserves this order, so it pairs up. */
function byLon(list: readonly WorldPos[]): WorldPos[] {
  return [...list].sort((a, b) => a.lon - b.lon);
}

/** A real multi-sample pointer drag (never one synthetic jump — the bug needs frames). */
async function dragBy(
  page: Page,
  from: readonly [number, number],
  to: readonly [number, number],
  onFrame?: () => Promise<void>,
): Promise<void> {
  const [sx, sy] = from;
  const [tx, ty] = to;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  const steps = 6;
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(sx + ((tx - sx) * i) / steps, sy + ((ty - sy) * i) / steps);
    if (onFrame !== undefined) await onFrame();
  }
  await page.mouse.up();
}

test.describe('FR-80 — 矩形選択した複数頂点を掴むと選択セット全体が同時に動く', () => {
  test('矩形で 2 頂点選択 → 片方を実ドラッグ → 両方が同一ベクトルで動き、Ctrl+Z で一括復帰', async () => {
    const { app, page } = await launchApp();
    try {
      await expect
        .poll(async () =>
          page.evaluate(() => typeof (window as unknown as { __E2E__?: unknown }).__E2E__),
        )
        .toBe('object');

      // 1) 実クリック 4 回で正方形の面を作成・保存 (入力層の中央に 240×240 px。
      //    corners[0] が左上 (screen) = 北西、corners[1] が右上 = 北東)。
      const { faceId, cx, cy } = await commitOneFace(page);
      const activeFeature = page.getByTestId('app-active-feature');

      // 2) 編集モードで面を実クリック選択 → ハンドルが描かれる。
      await enterEditMode(page);
      // 編集モードに入っても選択は残るので、Escape で外す。
      await page.keyboard.press('Escape');
      await expect(activeFeature).toHaveText('');
      // 頂点を選ぶのは「頂点」の道具（B114）。
      await armVertexTool(page);
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);
      await expect
        .poll(async () => (await vertexHandlePositions(page)).length)
        .toBeGreaterThanOrEqual(4);

      const before = await vertexHandlePositions(page);
      // 画面の上 2 隅 = 緯度が大きい 2 頂点。これを矩形で選ぶ。
      const north = [...before].sort((p, q) => q.lat - p.lat).slice(0, 2);
      const south = notIn(before, north);
      expect(north).toHaveLength(2);
      expect(south).toHaveLength(2);

      // 3) 空白からドラッグで範囲矩形を描いて北の 2 頂点を選択する（FR-80 範囲選択）。押し始めは
      // 地物の外（空白）にする。そうでないと範囲選択ではなく編集操作になる。
      await dragBy(page, [cx - 170, cy - 170], [cx + 170, cy - 100]);
      // 選択矩形は面の本体に触れないので、アクティブ地物は保持されたまま。
      await expect(activeFeature).toHaveText(faceId);

      // 4) 選択された北西の頂点を掴んで実際にドラッグする。ドラッグ中、北の 2 頂点が **両方**
      // 確定位置から離れている必要がある（単一頂点のみの実装だと 1 つ残る）。
      const grab: readonly [number, number] = [cx - 120, cy - 120];
      const target: readonly [number, number] = [cx - 50, cy - 60];
      let bothMovedDuringDrag = false;
      await dragBy(page, grab, target, async () => {
        const during = await vertexHandlePositions(page);
        const stillAtCommitted = north.filter((n) => during.some((h) => samePoint(h, n)));
        if (stillAtCommitted.length === 0) bothMovedDuringDrag = true;
      });
      expect(
        bothMovedDuringDrag,
        'ドラッグ中プレビューで選択頂点が全て動いていなければならない (FR-80 ライブ同時移動)',
      ).toBe(true);

      // 5) 解放後のコミット結果: 北の 2 頂点だけが、同一ベクトルで動いている。
      const after = await vertexHandlePositions(page);
      expect(after).toHaveLength(before.length);

      // 南の 2 頂点は不動。
      for (const s of south) {
        expect(
          after.some((h) => samePoint(h, s)),
          '選択していない頂点は動いてはならない',
        ).toBe(true);
      }
      const moved = notIn(after, south);
      expect(moved, '動いたのは選択した 2 頂点だけであるべき').toHaveLength(2);

      const from = byLon(north);
      const to = byLon(moved);
      const d0 = { lon: to[0]!.lon - from[0]!.lon, lat: to[0]!.lat - from[0]!.lat };
      const d1 = { lon: to[1]!.lon - from[1]!.lon, lat: to[1]!.lat - from[1]!.lat };
      // 実際に動いたこと (ゼロ移動なら契約を満たさない)。
      expect(Math.hypot(d0.lon, d0.lat)).toBeGreaterThan(1e-6);
      // 同一ベクトル = 形がひしゃげない (掴みオフセットぶんのズレも許さない相対許容)。
      const tol = Math.hypot(d0.lon, d0.lat) * 1e-6;
      expect(Math.abs(d1.lon - d0.lon)).toBeLessThanOrEqual(tol);
      expect(Math.abs(d1.lat - d0.lat)).toBeLessThanOrEqual(tol);

      // 6) FR-80「単一の編集操作」: Ctrl+Z 一回で 2 頂点まとめて元の位置へ戻す（地物追加の履歴も
      // 残っているので undo 可能フラグは 1 のまま。ここで確かめたいのは「移動が 1 単位の操作か」
      // なので、**1 回**の Ctrl+Z で **両方の頂点が** 元の位置に戻ることを直接確認する。頂点ごとに
      // 別コマンドなら 1 回では片方しか戻らない）。
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      await page.keyboard.press('Control+z');
      await expect
        .poll(async () => {
          const restored = await vertexHandlePositions(page);
          return before.every((b) => restored.some((h) => samePoint(h, b, 1e-9)));
        }, { message: 'undo 一回で選択頂点が全て元位置に戻らなければならない' })
        .toBe(true);
    } finally {
      await app.close();
    }
  });
});
