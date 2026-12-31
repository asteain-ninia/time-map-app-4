// 描画の観測。本体が `window.__E2E__` に出す口（`src/ui/e2e/`）を読む。

import { expect, type Page } from '@playwright/test';

import type { WorldPos } from './helpers';

/** 描画の側の `window.__E2E__` ができる（地図が載る）まで待つ。 */
export async function waitForE2EHook(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as { __E2E__?: unknown }).__E2E__))
    .toBe('object');
}

export interface PrimitiveCounts {
  readonly handle: number;
  readonly line: number;
  /** 点線の輪郭（FR-82。頂点を選ぶ場面の地物）。 */
  readonly dashedLine: number;
  readonly preview: number;
  readonly point: number;
}

/**
 * 最後に描いたフレームの、種類ごとの数。口がまだ無ければ -1 を返す（0 を返すと「0 本になる」の期待が
 * 空振りで通る）。
 */
export async function primitiveCounts(page: Page): Promise<PrimitiveCounts> {
  return page.evaluate(() => {
    const e2e = (window as unknown as { __E2E__?: { getPrimitiveCounts: () => PrimitiveCounts } }).__E2E__;
    return e2e === undefined
      ? { handle: -1, line: -1, dashedLine: -1, preview: -1, point: -1 }
      : e2e.getPrimitiveCounts();
  });
}

/** 最後に描いたフレームの頂点の印（吸着の予告の輪などを含む）の数。 */
export async function handleCount(page: Page): Promise<number> {
  return (await primitiveCounts(page)).handle;
}

/**
 * 選択地物の頂点だけの印の数。描画の口が無ければ -1（0 件の検査を空振りで通さない）。
 * 表示条件の検査では読み取り関数がまだ無いときも -1、それ以外は関数が無いことを例外とする。
 */
export async function vertexPositionCount(page: Page, allowMissingMethod = false): Promise<number> {
  return page.evaluate((optionalMethod) => {
    const e2e = (window as unknown as {
      __E2E__?: { getVertexHandlePositions?: () => readonly unknown[] };
    }).__E2E__;
    if (!e2e || (optionalMethod && !e2e.getVertexHandlePositions)) return -1;
    return e2e.getVertexHandlePositions!().length;
  }, allowMissingMethod);
}

/** id → 片 → 環 → [経度, 緯度]。 */
export type DrawnShapes = Record<string, number[][][][]>;

/** いま地図に描いている面の形（描画と同じ解決を通る）。 */
export async function drawnShapes(page: Page): Promise<DrawnShapes> {
  return page.evaluate(() =>
    (window as unknown as { __E2E__: { getDrawnFeatureShapes: () => DrawnShapes } }).__E2E__
      .getDrawnFeatureShapes());
}

/** いま地図に描いている地物の数（描画と同じ解決を通る）。 */
export async function drawnFeatureCount(page: Page): Promise<number> {
  return page.evaluate(() =>
    (window as unknown as { __E2E__: { getDrawnFeatureCount: () => number } }).__E2E__.getDrawnFeatureCount());
}

/**
 * いま描いている地物の id → 実際に塗った色。選択中は選択の色になる。`style.fill` ではないので、同じ選択の
 * 状態で取った値と比べれば、ほかが淡くなることも、強調した地物を選択の色で塗り直す後退も見える。
 */
export async function drawnFeatureFills(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() =>
    (window as unknown as { __E2E__: { getDrawnFeatureFills: () => Record<string, string> } }).__E2E__
      .getDrawnFeatureFills());
}

/** 画面の点を、いまの描画の逆変換で世界の座標へ直す。地図の外なら落ちる。 */
export async function screenToWorld(page: Page, x: number, y: number): Promise<WorldPos> {
  const world = await page.evaluate(
    ([cx, cy]) =>
      (window as unknown as { __E2E__?: { screenToWorld: (a: number, b: number) => WorldPos | null } })
        .__E2E__?.screenToWorld(cx, cy) ?? null,
    [x, y] as const,
  );
  expect(world).not.toBeNull();
  return world!;
}
