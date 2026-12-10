// マニュアルの録画の区間（`act`）で使う、よく出る操作。**どれも実入力だけ**（`ctx` の押す・打つ・回す）で、
// 押した後に画面が想定どおりになったかを読むだけの確かめで止める（想定と違えば、すり替えずにそこで落ちる）。
// `options.label` は最初の入力に付き、動画の記録（`<名前>.json`）に残る。
//
// 次の見本の班へ: 年を動かすのは、隣の年なら `stepYear`（時間軸の［次へ ▶］［◀ 前へ］）、離れた年なら
// `jumpYear`（年の欄に打って［ジャンプ］）。直す操作の前に `unlockEditing`（鍵を「直せる」へ）。最後の保存は
// `saveAsFromMenu`（ファイル → 名前を付けて保存。行き先は `recordScenario` が一時の置き場へ向けてある）。

import { expect, type Locator, type Page } from '@playwright/test';

import { OVERWRITE_STRINGS } from '../../src/ui/file-ops/strings';
import { LOCK_LABELS } from '../../src/ui/shell/strings';
import { RAIL_STRINGS } from '../../src/ui/timeline/rail-strings';
import { jumpControls, liveCamera, type WorldPos } from '../helpers';

import type { ScenarioContext, StepOptions } from './recorder';

/** 時間軸の年の読み（`timeline-current`。紀元前は「紀元前N年」）。 */
export function yearText(year: number): string {
  return year < 0 ? `紀元前${String(-year)}年` : `${String(year)}年`;
}

/** 時間軸の［次へ ▶］（`delta = 1`）か［◀ 前へ］（`delta = -1`）。ステップ単位は年のまま使う。 */
export function stepButton(page: Page, delta: 1 | -1): Locator {
  const unit = RAIL_STRINGS.unitYear;
  const label = delta > 0 ? RAIL_STRINGS.stepForwardLabel(1, unit) : RAIL_STRINGS.stepBackLabel(1, unit);
  return page.getByTestId('timeline-step').getByRole('button', { name: label, exact: true });
}

/** 時間軸の［次へ ▶］か［◀ 前へ］を押して、隣の年へ動かす。動いた先が `expected` 年であることを確かめる。 */
export async function stepYear(
  ctx: ScenarioContext,
  delta: 1 | -1,
  expected: number,
  options?: StepOptions,
): Promise<void> {
  await ctx.click(stepButton(ctx.page, delta), options);
  await expect(ctx.page.getByTestId('timeline-current')).toHaveText(yearText(expected));
}

/** 時間軸の年の欄に打って［ジャンプ］を押す。離れた年へ動かすとき。 */
export async function jumpYear(ctx: ScenarioContext, year: number, options?: StepOptions): Promise<void> {
  const jump = jumpControls(ctx.page);
  await ctx.type(jump.year, String(year), options);
  await ctx.click(jump.go);
  await expect(ctx.page.getByTestId('timeline-current')).toHaveText(yearText(year));
}

/** 右上の鍵（［🔒 読むだけ］）を押して「直せる」にする。 */
export async function unlockEditing(ctx: ScenarioContext, options?: StepOptions): Promise<void> {
  const lock = ctx.page.getByTestId('mode-view');
  await expect(lock).toHaveText(LOCK_LABELS.locked);
  await ctx.click(lock, options);
  await expect(lock).toHaveText(LOCK_LABELS.unlocked);
}

/** メニューの［ファイル］→［名前を付けて保存］。状態行に保存したファイルの名前が出るまで確かめる。 */
export async function saveAsFromMenu(ctx: ScenarioContext, savedFileName: string, options?: StepOptions): Promise<void> {
  await ctx.click(ctx.page.getByTestId('menu-file'), options);
  await ctx.click(ctx.page.getByTestId('menu-items-file').locator('[data-command="file.saveAs"]'));
  await expect(ctx.page.getByTestId('statusbar-result')).toContainText(OVERWRITE_STRINGS.saved(savedFileName));
  await expect(ctx.page.getByTestId('app-identity-file')).toHaveText(savedFileName);
}

/**
 * 地図を `center` へ寄せ、1 度あたり `pxPerDeg` 画素ほどにする（区間の中。ホイールと引く操作だけ）。
 * 寄せる所が地図の外なら地図の真ん中で離れて入れ、寄せる所を真ん中へ引き、真ん中でホイールを回す。
 * 「選択」の道具で行う（面の上を引いても地図が動く）。準備（録画の外）で寄せるのは `sample.ts` の `frameMapAt`。
 */
export async function moveMapTo(ctx: ScenarioContext, center: WorldPos, pxPerDeg: number, label: string): Promise<void> {
  const { page } = ctx;
  const map = await page.getByTestId('map-input-layer').boundingBox();
  if (map === null) throw new Error('地図が無い');
  const middle = { x: map.x + map.width / 2, y: map.y + map.height / 2 };
  const margin = 60;
  const onMap = (p: { x: number; y: number }) =>
    p.x > map.x + margin && p.x < map.x + map.width - margin && p.y > map.y + margin && p.y < map.y + map.height - margin;
  await ctx.glide(middle, { label });
  for (let turn = 0; !onMap(await ctx.mapPoint(center)); turn += 1) {
    if (turn >= 30) throw new Error('離れても寄せる所が地図に入らない');
    await page.mouse.wheel(0, 120);
    await ctx.pause(250);
  }
  await ctx.drag(await ctx.mapPoint(center), middle, { ms: 1000 });
  let lastDirection = 0;
  for (let turn = 0; turn < 40; turn += 1) {
    const zoom = (await liveCamera(page)).zoom;
    if (zoom <= pxPerDeg * 1.2 && zoom >= pxPerDeg / 1.2) break;
    const direction = zoom < pxPerDeg ? -1 : 1;
    if (lastDirection !== 0 && direction !== lastDirection) break;
    lastDirection = direction;
    await page.mouse.wheel(0, direction * 120);
    await ctx.pause(250);
  }
  await ctx.pause(600);
}
