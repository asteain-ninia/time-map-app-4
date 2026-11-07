// B123・B124（2026-11-03 の所有者の裁定）: 画面下の時間軸に、表示範囲の右端の年と、
// 錨の名前を出す。
//
// **jsdom では測れないものだけをここで測る**（教訓 5.49）。右端の年が軸の右端の真上に
// 並ぶか（実寸）と、帯に入る名前だけが描かれるか（canvas の中身は観測口で読む）。

import { expect, test, type Page } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { formatYear } from '../src/ui/timeline/time-display';

import {
  enterEditMode,
  jumpToYear,
  launchApp,
  loadSyntheticNested,
  loadSyntheticProject,
  railLaneLabels,
  railMarkPositions,
  railView,
} from './helpers';

const PARENT_ID = 'syn-nest-parent';
const PARENT_NAME = '合成の連邦';
const CHILD_ID = 'syn-nest-child-0';
const CHILD_NAME = '合成州 01';

async function selectRow(page: Page, name: string, featureId: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  await page.getByTestId(`feature-list-item-${featureId}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(featureId);
}

async function labelTexts(page: Page): Promise<string[]> {
  return (await railLaneLabels(page)).map((l) => l.text);
}

/** 窓の大きさを変えて、レイアウトが落ち着くまで待つ。 */
async function resizeWindow(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(150);
}

test.describe('B123 — 表示範囲の右端の年', () => {
  test('左端と対になって右端の年が出て、拡大・横送りで動き、軸の右端の真上に並ぶ', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(page, 1280, 800);
      const min = page.getByTestId('rail-view-min');
      const max = page.getByTestId('rail-view-max');
      // 全体表示では時間軸の両端。
      let view = await railView(page);
      await expect(min).toHaveText(formatYear(view.minYear));
      await expect(max).toHaveText(formatYear(view.maxYear));
      const fullMax = view.maxYear;

      // 拡大すると右端が手前へ来る（観測の右端と同じ値）。
      await jumpToYear(page, 1200);
      for (let i = 0; i < 3; i += 1) await page.getByTestId('rail-zoom-in').click();
      await expect.poll(async () => (await railView(page)).maxYear).toBeLessThan(fullMax);
      view = await railView(page);
      await expect(max).toHaveText(formatYear(view.maxYear));
      await expect(min).toHaveText(formatYear(view.minYear));

      // Shift＋ホイールで横へ送ると、両端が一緒に動く。
      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      await page.mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2);
      await page.keyboard.down('Shift');
      for (let i = 0; i < 2; i += 1) await page.mouse.wheel(0, 120);
      await page.keyboard.up('Shift');
      await expect.poll(async () => (await railView(page)).maxYear).toBeGreaterThan(view.maxYear);
      const moved = await railView(page);
      await expect(max).toHaveText(formatYear(moved.maxYear));
      await expect(min).toHaveText(formatYear(moved.minYear));
      // 半端な日の誤差が文字に出ない（左端と同じ）。
      expect(await max.textContent()).not.toMatch(/\.\d{3}/);

      // 置き場所: 左端の年は軸の左端に、右端の年は軸の右端に揃う（±2px）。
      const laneBox = (await page.getByTestId('rail-lane').boundingBox())!;
      const minBox = (await min.boundingBox())!;
      const maxBox = (await max.boundingBox())!;
      expect(Math.abs(minBox.x - laneBox.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(maxBox.x + maxBox.width - (laneBox.x + laneBox.width))).toBeLessThanOrEqual(2);
      // 文字が器の中に収まっている（切れていない）。
      const clipped = await max.evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(clipped, '右端の年が枠に入りきらない').toBe(false);
    } finally {
      await app.close();
    }
  });

  test('いちばん狭い窓（800px）でも右端の年が読み取りの段からはみ出さない', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(page, 800, 800);
      const max = page.getByTestId('rail-view-max');
      await expect(max).toBeVisible();
      const readout = (await page.getByTestId('rail-readout').boundingBox())!;
      const box = (await max.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(readout.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(readout.x + readout.width + 1);
      const clipped = await max.evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(clipped).toBe(false);
    } finally {
      await app.close();
    }
  });
});

test.describe('B124 — 時間軸のレーンに錨の名前を出す（帯に入るときだけ）', () => {
  test('錨ごとにその時点の名前を、印の右から帯の中に書く。帯が狭くなると出さない', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(page, 1280, 800);
      await loadSyntheticNested(page, 2, [1000, 1200]);
      await enterEditMode(page);
      // 1200 年の錨の名前だけを変える（錨そのものは名前を持たず、スナップショットの名前を出す）。
      await jumpToYear(page, 1200);
      await selectRow(page, PARENT_NAME, PARENT_ID);
      await page.getByTestId('sidebar-tab-properties').click();
      await page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel).fill('のちの連邦');
      await page.getByTestId('save-button').click();
      await expect(page.getByTestId('save-message')).toHaveCount(0);

      // 全体表示（1 万年）: 1000〜1200 年の帯は 20px ほどで名前が入らない。1200 年から先は入る。
      await expect.poll(() => labelTexts(page)).toEqual(['のちの連邦']);

      // 拡大すると、1000 年の帯にも入るようになる。
      await jumpToYear(page, 1100);
      for (let i = 0; i < 3; i += 1) await page.getByTestId('rail-zoom-in').click();
      await expect.poll(() => labelTexts(page)).toEqual([PARENT_NAME, 'のちの連邦']);
      // 札はそれぞれ自分の印の右から始まり、次の印の手前で終わる。
      const marks = await railMarkPositions(page);
      const labels = await railLaneLabels(page);
      expect(marks).toHaveLength(2);
      const [m0, m1] = marks as [number, number];
      const [l0, l1] = labels as [(typeof labels)[number], (typeof labels)[number]];
      expect(l0.x).toBeGreaterThan(m0);
      expect(l0.x + l0.width).toBeLessThan(m1);
      expect(l1.x).toBeGreaterThan(m1);

      // 全体表示へ戻すと、入らない札はまた消える。
      await page.getByTestId('rail-zoom-fit').click();
      await expect.poll(() => labelTexts(page)).toEqual(['のちの連邦']);
    } finally {
      await app.close();
    }
  });

  test('集約地物の下位領域: 右の断り書きの下へ札を潜らせない', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(page, 1280, 800);
      await loadSyntheticNested(page, 2, [1000, 1200]);
      await jumpToYear(page, 1500);
      await selectRow(page, CHILD_NAME, CHILD_ID);
      await expect(page.getByTestId('anchor-lane-owner')).toBeVisible();
      await expect.poll(() => labelTexts(page)).toContain(CHILD_NAME);
      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      const owner = (await page.getByTestId('anchor-lane-owner').locator('span').boundingBox())!;
      for (const l of await railLaneLabels(page)) {
        expect(lane.x + l.x + l.width).toBeLessThanOrEqual(owner.x);
      }
    } finally {
      await app.close();
    }
  });

  test('「0 年にしか節目が無い」の案内が出ているあいだは、名前を書かない（案内の下に潜る）', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 3);
      await selectRow(page, '合成地物0000', 'syn-0000');
      await expect(page.getByTestId('anchor-lane-empty')).toHaveAttribute('data-kind', 'only-origin');
      await page.waitForTimeout(200);
      expect(await railLaneLabels(page)).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
