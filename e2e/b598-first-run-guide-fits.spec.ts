// B598: 800×600 のウィンドウでも、最初の案内がウィンドウの中（右サイドバーの列の中）に収まり、編集ロックを
// 隠さないことを実際のサイズで確かめる。収まらない手順は案内の中でスクロールでき、題名と［閉じる］は見えたまま残る。
// CSS の宣言は `src/ui/shell/shell-layout.test.ts` が固定し、ここは実際のウィンドウで測る（jsdom は寸法を測れない）。
import { expect, test, type Locator } from '@playwright/test';

import { launchApp, resizeWindow } from './helpers';

interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

const boxOf = (locator: Locator): Promise<Box> =>
  locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  });

/** 要素の中央で、いちばん手前にあるのがその要素（かその中身）か。 */
const frontAtCenter = (locator: Locator): Promise<boolean> =>
  locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && (hit === el || el.contains(hit));
  });

const overlaps = (a: Box, b: Box): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

for (const size of [
  { width: 800, height: 600 },
  { width: 1366, height: 768 },
  { width: 1280, height: 800 },
]) {
  const label = `${String(size.width)}×${String(size.height)}`;

  test(`B598: ${label} で、最初の案内は右サイドバーの列の中に収まり、編集ロックを隠さない`, async () => {
    const { app, page } = await launchApp({ keepFirstRunGuide: true });
    try {
      await resizeWindow(app, page, size.width, size.height);
      const guide = page.getByTestId('first-run-guide');
      await expect(guide).toBeVisible();

      const box = await boxOf(guide);
      const column = await boxOf(page.locator('.app-shell__sidebar'));
      const lock = await boxOf(page.getByTestId('app-shell-lock'));

      // 案内は窓の中にあり、右サイドバーの列（オプションバーの下から時間軸の上まで）からはみ出さない。
      expect(box.top, `${label}: 案内の上端`).toBeGreaterThanOrEqual(0);
      expect(box.top, `${label}: 案内の上端が列の上端より上`).toBeGreaterThanOrEqual(column.top - 0.5);
      expect(box.bottom, `${label}: 案内の下端が列の下端より下`).toBeLessThanOrEqual(column.bottom + 0.5);
      expect(box.left, `${label}: 案内の左端が列の左端より左`).toBeGreaterThanOrEqual(column.left - 0.5);
      expect(box.right, `${label}: 案内の右端が窓の外`).toBeLessThanOrEqual(size.width + 1.5);

      // 題名は窓の中に見えている。
      const heading = guide.locator('h3');
      expect((await boxOf(heading)).top, `${label}: 題名の上端`).toBeGreaterThanOrEqual(0);
      expect(await frontAtCenter(heading), `${label}: 題名が手前に見えていない`).toBe(true);

      // 編集ロックに重ならず、編集ロックは手前にあって押せる。
      expect(overlaps(box, lock), `${label}: 案内が編集ロックに重なっている`).toBe(false);
      expect(await frontAtCenter(page.getByTestId('mode-view')), `${label}: 編集ロックが覆われている`).toBe(true);

      // 手順は案内の中で最後まで読める（入り切らないときは、手順だけを巻き取る）。
      const steps = guide.locator('ol');
      if (size.height === 600) {
        // いちばん低いウィンドウでは手順が収まらない。収まっていると、下のスクロールの確認は何も
        // 確かめない。
        expect(
          await steps.evaluate((el) => el.scrollHeight - el.clientHeight),
          `${label}: 手順が入り切っている`,
        ).toBeGreaterThan(0);
      }
      await steps.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const lastStep = await boxOf(steps.locator('li').last());
      const stepsBox = await boxOf(steps);
      expect(lastStep.bottom, `${label}: 最後の手順が巻き取りの外`).toBeLessThanOrEqual(stepsBox.bottom + 0.5);
      // 巻き取っても題名とボタンの列は動かず、案内の高さも変わらない。
      expect(await boxOf(guide)).toEqual(box);
      expect(await frontAtCenter(heading)).toBe(true);

      // ［閉じる］は見えていて、押すと案内が閉じる。
      const close = page.getByTestId('first-run-guide-close');
      expect(await frontAtCenter(close), `${label}: ［閉じる］が手前に見えていない`).toBe(true);
      expect(await frontAtCenter(page.getByTestId('first-run-guide-dismiss'))).toBe(true);
      await close.click();
      await expect(guide).toHaveCount(0);
      // 閉じた後、編集ロックを解除できる。
      await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'true');
      await page.getByTestId('mode-view').click();
      await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'false');
    } finally {
      await app.close();
    }
  });
}
