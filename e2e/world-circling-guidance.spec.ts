// 世界を一周する輪郭（FR-07）を持つ国を編集しているときの、上位領域の既定と、案内・断りの文を、画面の操作で確かめる。

import { expect, test, type Page } from '@playwright/test';

import { SPLIT_REJECT_TEXT } from '../src/domain/knife/messages';
import { POLE_SIDE } from '../src/domain/ring';
import { ADD_STRINGS } from '../src/ui/add/strings';
import { KNIFE_STRINGS } from '../src/ui/knife/strings';
import { RING_EDIT_STRINGS } from '../src/ui/ring-edit/strings';
import { enterEditMode, worldToClient, type LonLat, clickWorld } from './helpers';
import { COAST, withCountry } from './world-circling-steps';

/** 国 A の中を通って世界を一周する 3 点。 */
const LOOP: readonly LonLat[] = [[-120, 60], [0, 60], [120, 60]];

async function clickAt(page: Page, ...points: readonly LonLat[]): Promise<void> {
  for (const point of points) await clickWorld(page, point);
}

/** オプションバーの案内が `text` で、途中で切れていない。 */
async function expectWholeGuide(page: Page, text: string): Promise<void> {
  const guide = page.locator('.option-bar__next-text');
  await expect(guide).toHaveText(text);
  const [needed, given] = await guide.evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(needed).toBeLessThanOrEqual(given!);
}

test('一周の国の中に描いた面は、その国が上位領域の既定になる。一周の分断線は北側と南側に分ける案内をし、一周の範囲の穴あけは、代わりの方法を言って断る', async () => {
  test.setTimeout(120_000);
  await withCountry(COAST, POLE_SIDE.North, async (page) => {
    await enterEditMode(page);
    const guide = page.getByTestId('option-bar-next-step');
    /** 作成中の形を破棄する。選んだ国はそのまま残る。 */
    const discard = async (): Promise<void> => {
      await page.keyboard.press('Escape');
      const yes = page.locator('[data-testid$="draft-discard-yes"]');
      await yes.click();
      await expect(yes).toHaveCount(0);
    };

    // 分割: 1 点の円、一周する閉じた線、面の外まで届かない線。
    await page.getByTestId('tool-edit.knife').click();
    await clickAt(page, [60, 60], [20, 60]);
    await page.getByTestId('knife-circle-world').click();
    await expect(guide).toContainText(KNIFE_STRINGS.nextStepCircled);
    await expect(page.getByTestId('knife-confirm-cut')).toBeEnabled();
    await discard();
    await clickAt(page, ...LOOP, LOOP[0]!);
    await expect(guide).toContainText(KNIFE_STRINGS.nextStepCircled);
    await page.screenshot({ path: test.info().outputPath('1-knife-loop.png') });
    await discard();
    await clickAt(page, [20, -20], [20, 60]);
    await page.getByTestId('knife-confirm-cut').click();
    await expect(guide).toContainText(SPLIT_REJECT_TEXT.doesNotPierce);
    await page.screenshot({ path: test.info().outputPath('2-knife-inland.png') });
    await discard();

    // 穴あけ: 名前の入力へ進まない。
    await page.getByTestId('tool-edit.drill').click();
    await clickAt(page, [60, 60], ...LOOP);
    await page.getByTestId('drill-confirm').click();
    await expect(guide).toContainText('世界を一周しているため');
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('3-drill-loop.png') });
    await discard();

    // 穴・飛び地と面の追加: 1 点の案内が 1 行に収まる。
    await page.getByTestId('tool-edit.ring').click();
    await clickAt(page, [60, 60], [20, 60]);
    await expectWholeGuide(page, RING_EDIT_STRINGS.guideDrawRingMore(2));
    await page.screenshot({ path: test.info().outputPath('4-ring-one.png') });
    // 制約に反しているあいだの知らせも、2 点と 3 点のどちらでも 1 行に収まる（B894）。
    await clickAt(page, [20, -20]);
    await expectWholeGuide(page, RING_EDIT_STRINGS.breaks['hole-leaves-outer']);
    await page.getByTestId('ring-edit-undo').click();
    await page.getByTestId('ring-edit-undo').click();
    // 外周は (0, 30) で北へ張り出しているので、東西の端をつなぐ閉じる線だけが外へ出る。
    await clickAt(page, [-60, 27], [0, 60], [60, 27]);
    await expectWholeGuide(page, RING_EDIT_STRINGS.breaksOnClosing['hole-leaves-outer']);
    await page.screenshot({ path: test.info().outputPath('4-ring-closing.png') });
    await page.getByTestId('ring-edit-undo').click();
    await page.getByTestId('ring-edit-undo').click();
    await page.getByTestId('ring-edit-undo').click();
    await page.getByTestId('tool-add.area').click();
    await clickAt(page, [20, -20]);
    await expectWholeGuide(page, ADD_STRINGS.nextStepFaceMore(2));
    await page.screenshot({ path: test.info().outputPath('5-add-one.png') });
    await page.getByTestId('add-undo').click();

    // 国 A の中に州を描く。
    const inside: readonly LonLat[] = [[-40, 45], [20, 45], [20, 65], [-40, 65]];
    const at = await worldToClient(page, { lon: 0, lat: 55 });
    await page.mouse.move(at.x, at.y);
    await expect(guide).toContainText('国 A');
    await page.screenshot({ path: test.info().outputPath('6-add-hover.png') });
    await clickAt(page, ...inside);
    await page.getByTestId('add-complete').click();
    await expect(page.getByTestId('add-parent')).toHaveValue('A');
    await page.getByTestId('add-name').fill('州 1');
    await page.getByTestId('add-save').click();
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
    // 国 A・州 1・直轄領。
    await expect(page.locator('[data-testid^="feature-list-item-"]')).toHaveCount(3);
    await page.screenshot({ path: test.info().outputPath('7-province.png') });
  });
});
