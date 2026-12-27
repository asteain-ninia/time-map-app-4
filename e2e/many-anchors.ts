// より新しい年に歴史の錨が多い面 b と、それに重ねて編集する面 a の試験データと、編集の手順。効く
// 年ごとに重なりを調べるので、歴史の錨が多いほど確定の計算が長くなる。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { createCoordinate } from '../src/domain/coordinate';
import { history, leafTile, type EntrySpec } from '../src/domain/deletion/fixtures';
import { asRingId, asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence/index';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

import { enterEditMode, openPropertySection, worldToClient } from './helpers';

/** b の歴史の錨の数。計算が画面へ何度も譲る長さになる。 */
const ANCHORS = 2000;

export function writeProject(
  other?: ReturnType<typeof leafTile> & { readonly end?: number },
  anchors = ANCHORS,
): string {
  const entries = Array.from({ length: anchors }, (_, i) => {
    // 描く面と重ならない側の辺だけを、年ごとに少しずつ動かす。
    const tile = leafTile('b', -40, -20, 30 + (i % 50) * 0.1, 40);
    return { year: 1000 + i, features: [tile.feature], vertices: tile.vertices };
  });
  const histories = [history('b', entries)];
  if (other !== undefined) {
    const entry: EntrySpec = { year: 900, features: [other.feature], vertices: other.vertices };
    histories.push(history('a', [other.end === undefined ? entry : { ...entry, end: other.end }]));
  }
  const path = test.info().outputPath('many-anchors.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

/** 右の辺に切れ込み（先は (-60,0)）があり、b がその切れ込みに立っている面。切れ込みの先を消すと重なる。 */
function notched(): ReturnType<typeof leafTile> {
  const a = leafTile('a', -100, -50, 70, 100);
  if (a.feature.kind !== 'leaf') throw new Error('末端地物のはず');
  const notch = createVertex(asVertexId('v-a-notch'), createCoordinate(-60, 0));
  const ids = a.vertices.map((v) => v.id);
  ids.splice(2, 0, notch.id);
  return {
    feature: { ...a.feature, shape: createShape([createTerritoryRing(asRingId('r-a'), ids)]) },
    vertices: [...a.vertices, notch],
  };
}

async function clientOf(page: Page, lon: number, lat: number): Promise<{ readonly x: number; readonly y: number }> {
  return worldToClient(page, { lon, lat });
}

export async function drag(page: Page, from: readonly [number, number], to: readonly [number, number]): Promise<void> {
  const [start, end] = [await clientOf(page, ...from), await clientOf(page, ...to)];
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up();
}

/** a を選び、道具を構える。 */
export async function selectA(page: Page, at: readonly [number, number], tool: string): Promise<void> {
  await enterEditMode(page);
  await page.getByTestId('tool-edit.select').click();
  const p = await clientOf(page, ...at);
  await page.mouse.click(p.x, p.y);
  await expect(page.getByTestId('app-active-feature')).toHaveText('a');
  await page.getByTestId(tool).click();
}

/**
 * これから始まる計算を、最初に画面へ譲った所で止める。戻り値を呼ぶと続きが進む。
 * 止めないと、計算の途中に届けたい操作が全部済む前に計算が終わることがある（速さに依る）。
 * 計算全体が最初の譲り（120ms）より短くなると止まる所が無く、進みの表示が出ないまま落ちて知らせる。
 * そのときは歴史の錨を増やす。
 *
 * 計算の続きは、描画の合図と 100ms の時間切れの両方に同じ関数を渡して頼まれる（`useDeferredCommit.ts`）。
 */
export async function pauseCalculation(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const [timeout, frame] = [window.setTimeout, window.requestAnimationFrame];
    const held = new Set<() => void>();
    let lastFrame: unknown; // 最後に描画の合図へ渡された関数
    window.requestAnimationFrame = (run) => {
      lastFrame = run;
      return frame.call(window, (time) => {
        if (!held.has(run as () => void)) run(time);
      });
    };
    window.setTimeout = ((run: () => void, ms?: number) => {
      if (ms !== 100 || run !== lastFrame) return timeout.call(window, run, ms);
      held.add(run);
      return 0;
    }) as typeof window.setTimeout;
    window.addEventListener('e2e-resume-calculation', () => {
      [window.setTimeout, window.requestAnimationFrame] = [timeout, frame];
      for (const run of held) run();
      held.clear();
    }, { once: true });
  });
  return () => page.evaluate(() => { window.dispatchEvent(new Event('e2e-resume-calculation')); });
}

/** 描きかけを持たない操作ごとの、重なりの解決の画面が出るまでの手順。 */
export const EDITS: readonly {
  readonly name: string;
  readonly year: number;
  readonly other: () => Parameters<typeof writeProject>[0];
  /** `beforeCommit` は、確定の計算を始める操作（引いて離す・確認のボタンを押す）の直前に呼ぶ。 */
  readonly run: (page: Page, beforeCommit?: () => Promise<void>) => Promise<void>;
}[] = [
  {
    name: '面の移動', year: 1000, other: () => leafTile('a', -100, -10, 40, 20),
    run: async (page, beforeCommit) => {
      await selectA(page, [-90, 0], 'tool-edit.move');
      await beforeCommit?.();
      await drag(page, [-90, 0], [-60, 0]);
    },
  },
  {
    name: '頂点の移動', year: 1000, other: () => leafTile('a', -100, 0, 40, 30),
    run: async (page, beforeCommit) => {
      await selectA(page, [-90, 10], 'tool-edit.vertex');
      await beforeCommit?.();
      await drag(page, [-60, 30], [-25, 30]);
    },
  },
  {
    name: '頂点の削除', year: 1000, other: notched,
    run: async (page, beforeCommit) => {
      await selectA(page, [-90, 0], 'tool-edit.vertex');
      const p = await clientOf(page, -60, 0);
      await page.mouse.click(p.x, p.y);
      await page.keyboard.press('Delete');
      await beforeCommit?.();
      await page.getByTestId('vertex-delete-impact-confirm').click();
    },
  },
  {
    name: '存続期間の編集', year: 950, other: () => ({ ...leafTile('a', -100, -10, 70, 20), end: 990 }),
    run: async (page, beforeCommit) => {
      await selectA(page, [-90, 0], 'tool-edit.select');
      await page.getByTestId('sidebar-tab-properties').click();
      await openPropertySection(page, 'anchor-section');
      const clear = page.getByTestId('anchor-interval-end-anchor-a-0-clear');
      if (!(await clear.isVisible())) await page.getByTestId('sidebar-panel-properties').locator('details.anchor-interval > summary').first().click();
      // 取りやめた後は「継続中」の入力が残っているので、もう一度［保存］を押すだけでよい（B29）。
      if (await clear.isEnabled()) await clear.click();
      await beforeCommit?.();
      await page.getByTestId('save-button').click();
    },
  },
];
