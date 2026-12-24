// r3/r4 は失敗した面の次も試す。描きかけが残ること自体はアプリの仕様
// （B491）。新しい面を始めるという台本の意図を、実際の確認に答えて通す。
import { expect, type Page } from '@playwright/test';

import { answerDraftDiscardIfAsked, leaveViewMode, placeVertices, squareCorners } from '../helpers';

type RecordFinding = (kind: string, detail: string) => void;
type FaceOutcome = 'committed' | 'rejected' | 'conflict';

export interface ExplorationFaceOptions {
  readonly chooseLastParent?: boolean;
  readonly name?: string;
}

/** 面の道具の押し直しに対する確認を、押した結果を見てから答える。 */
export async function armExplorationArea(page: Page, record: RecordFinding): Promise<void> {
  const discard = page.locator('[data-testid$="-draft-discard-confirm"]');
  // ここへ来る前から板があれば、今回の持ち替えと混同して承認しない。
  await expect(discard, '面を構える前から別の操作の確認が開いている').toHaveCount(0);
  await leaveViewMode(page);
  const area = page.getByTestId('tool-add.area');
  await expect(area).toBeVisible();

  const toggle = async (pressed: boolean) => {
    const addTool = page.getByTestId('add-tool');
    const phase = (await addTool.count()) > 0 ? await addTool.getAttribute('data-phase') : null;
    await area.click();
    const selected = page.locator(`[data-testid="tool-add.area"][aria-pressed="${pressed}"]`);
    // 固定の待ち時間ではなく、押した結果か確認の出現を待つ。
    await expect(selected.or(discard).first()).toBeVisible();
    if (await discard.count() > 0) {
      record('add-rearm-discard', `rearm phase=${phase ?? 'none'}: ${(await discard.textContent())?.trim() ?? ''}`);
      await answerDraftDiscardIfAsked(page, 'yes');
    }
    await expect(area).toHaveAttribute('aria-pressed', String(pressed));
    await expect(discard).toHaveCount(0);
  };
  if ((await area.getAttribute('aria-pressed')) === 'true') await toggle(false);
  await toggle(true);
  await expect(page.getByTestId('add-input-layer')).toBeVisible();
  await expect(page.getByTestId('add-vertex-count')).toHaveText('0');
}

/** 実際の保存の終わりを見てから次の面へ進む。前の選択は成功の証拠にしない。 */
export async function commitExplorationFace(
  page: Page,
  record: RecordFinding,
  cx: number,
  cy: number,
  half: number,
  opts?: ExplorationFaceOptions,
): Promise<FaceOutcome> {
  await armExplorationArea(page, record);
  const activeFeature = page.getByTestId('app-active-feature');
  const previous = ((await activeFeature.textContent()) ?? '').trim();
  const addTool = page.getByTestId('add-tool');
  await placeVertices(page, squareCorners(cx, cy, half));
  const vcText = ((await page.getByTestId('add-vertex-count').textContent()) ?? '').trim();
  const complete = page.getByTestId('add-complete');
  if (vcText !== '4') {
    record('add-vertex-drop', `expected 4 vertices, got ${vcText}`);
    await page.getByTestId('add-cancel').click();
    await expect(addTool).toHaveAttribute('data-phase', 'idle');
    return 'rejected';
  }
  if (!(await complete.isEnabled())) {
    record('add-complete-disabled', `complete disabled (vertices=${vcText}) at (${Math.round(cx)},${Math.round(cy)}); aborting this add`);
    await page.getByTestId('add-cancel').click();
    await expect(addTool).toHaveAttribute('data-phase', 'idle');
    return 'rejected';
  }
  await complete.click();
  const form = page.getByTestId('add-property-form');
  const message = page.getByTestId('add-message');
  await expect(form.or(message).first()).toBeAttached();
  if ((await addTool.getAttribute('data-phase')) === 'drawing') {
    record('add-rejected', `shape rejected before save: ${((await message.textContent()) ?? '').trim()}`);
    await page.getByTestId('add-cancel').click();
    await expect(addTool).toHaveAttribute('data-phase', 'idle');
    return 'rejected';
  }
  await expect(form).toBeVisible();
  if (opts?.chooseLastParent) {
    const parent = page.getByTestId('add-parent');
    const options = await parent.locator('option').evaluateAll((els) =>
      (els as HTMLOptionElement[]).filter((o) => !o.disabled && o.value !== '').map((o) => o.value));
    const last = options.at(-1);
    if (last === undefined) {
      record('add-parent-no-option', 'requested a parent, but no selectable parent exists');
      await page.getByTestId('add-form-cancel').click();
      return 'rejected';
    }
    await parent.selectOption(last);
    await expect(parent).toHaveValue(last);
  }
  if (opts?.name !== undefined) await page.getByTestId('add-name').fill(opts.name);
  await page.getByTestId('add-save').click();
  // U13 may yield many times; a 180ms sleep is not proof the save committed.
  await expect(addTool).toHaveAttribute('data-phase', /^(idle|conflictPaused|rejected)$/, { timeout: 60_000 });
  const phase = await addTool.getAttribute('data-phase');
  if (phase === 'conflictPaused') {
    await expect(page.getByTestId('conflict-dialog')).toBeVisible();
    return 'conflict';
  }
  if (phase === 'rejected') {
    record('add-save-rejected', `save rejected: ${((await page.getByTestId('add-rejected').textContent()) ?? '').trim()}`);
    await page.getByTestId('add-rejected-dismiss').click();
    await expect(addTool).toHaveAttribute('data-phase', 'idle');
    return 'rejected';
  }
  await expect(form).toHaveCount(0);
  await expect(activeFeature).toHaveText(/\S/);
  await expect(activeFeature).not.toHaveText(previous);
  return 'committed';
}
