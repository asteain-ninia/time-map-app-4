// 本物のマウスとキーで年を動かした後の Alt+← と、年送りのボタンの押し方（B604・B618・B620・B621）。

import { expect, test, type Page } from '@playwright/test';

import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import { jumpToYear, launchApp, railView } from './helpers';

async function currentYear(page: Page): Promise<number> {
  return (await railView(page)).currentYear;
}

const forward = (page: Page) =>
  page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, '年'), exact: true });

/** Alt+← を押すたびに、`years` の年へ順に戻る。 */
async function expectBack(page: Page, years: readonly number[]): Promise<void> {
  for (const year of years) {
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(() => currentYear(page)).toBe(year);
  }
}

test.describe('年を動かした後の Alt+←', () => {
  test('つまみを引いて離すと、引く前の年へ 1 回で戻る', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1000);
      await jumpToYear(page, 1500);
      const axis = (await page.getByTestId('rail-axis').boundingBox())!;
      const y = axis.y + axis.height / 2;
      await page.mouse.move(axis.x + axis.width * 0.2, y);
      await page.mouse.down();
      await page.mouse.move(axis.x + axis.width * 0.7, y, { steps: 60 });
      await page.mouse.up();
      await expect.poll(() => currentYear(page)).toBeGreaterThan(6000);
      await expectBack(page, [1500, 1000]);
    } finally {
      await app.close();
    }
  });

  test('軸の外で離した引きも終わる。続けて引いた分は別に数える', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1000);
      const axis = (await page.getByTestId('rail-axis').boundingBox())!;
      const y = axis.y + axis.height / 2;
      const drag = async (from: number, to: number): Promise<number> => {
        await page.mouse.move(axis.x + axis.width * from, y);
        await page.mouse.down();
        await page.mouse.move(axis.x + axis.width * to, y - 200, { steps: 20 });
        await page.mouse.up();
        return currentYear(page);
      };
      const first = await drag(0.2, 0.4);
      const second = await drag(0.5, 0.8);
      expect(first).toBeGreaterThan(3000);
      expect(second).toBeGreaterThan(first);
      await expectBack(page, [first, 1000]);
    } finally {
      await app.close();
    }
  });

  test('［次へ］を長押しすると、押す前の年へ 1 回で戻る', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1000);
      await jumpToYear(page, 1500);
      await forward(page).hover();
      await page.mouse.down();
      await expect.poll(() => currentYear(page)).toBeGreaterThan(1504);
      await page.mouse.up();
      await expectBack(page, [1500, 1000]);
    } finally {
      await app.close();
    }
  });

  test('「.」を押し続けると、押す前の年へ 1 回で戻る', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1000);
      await jumpToYear(page, 1500);
      // 同じキーの down を重ねると、2 回目からは押し続けの繰り返し（repeat）として届く。
      for (let i = 0; i < 6; i += 1) await page.keyboard.down('.');
      await page.keyboard.up('.');
      await expect.poll(() => currentYear(page)).toBe(1506);
      await expectBack(page, [1500, 1000]);
    } finally {
      await app.close();
    }
  });
});

test.describe('年送りのボタンの押し方', () => {
  test('Enter と Space で 1 年ずつ動き、再生は始まらない。Enter を押し続けると続けて動く', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1500);
      await forward(page).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => currentYear(page)).toBe(1501);
      await page.keyboard.press('Space');
      await expect.poll(() => currentYear(page)).toBe(1502);
      await expect(page.getByRole('button', { name: RAIL_STRINGS.playLabel, exact: true })).toBeVisible();
      for (let i = 0; i < 4; i += 1) await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await expect.poll(() => currentYear(page)).toBe(1506);
      await expectBack(page, [1502, 1501, 1500]);
    } finally {
      await app.close();
    }
  });

  test('マウスでは 1 回に 1 年だけ動く。右クリックと中ボタンでは動かない', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1500);
      await forward(page).click();
      await expect.poll(() => currentYear(page)).toBe(1501);
      await forward(page).click({ button: 'right' });
      await forward(page).click({ button: 'middle' });
      // 右・中の後に左で 1 回押し、合わせて 1 年だけ進んだことを見る。
      await forward(page).click();
      await expect.poll(() => currentYear(page)).toBe(1502);
    } finally {
      await app.close();
    }
  });
});
