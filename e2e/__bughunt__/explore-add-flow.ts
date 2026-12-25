// r3/r4 は失敗した面の次も試す。描きかけが残ること自体はアプリの仕様
// （B491）。新しい面を始めるという台本の意図を、実際の確認に答えて通す。
import { expect, type Page } from '@playwright/test';

import { answerDraftDiscardIfAsked, leaveViewMode, liveCamera, squareCorners } from '../helpers';
import { projectGridCell, type GridCell } from './explore-grid-plan';

type RecordFinding = (kind: string, detail: string) => void;
type FaceOutcome = 'committed' | 'rejected' | 'conflict';

export interface ExplorationFaceOptions {
  readonly chooseLastParent?: boolean;
  /** 期待する上位領域のID（空文字は上位領域なし）。 */
  readonly parentId?: string;
  /** 格子だけは構え直した後にも、その時点のカメラで世界座標を写す。 */
  readonly fixedCell?: GridCell;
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
  const vertexCount = page.getByTestId('add-vertex-count');
  const initialBox = (await page.getByTestId('map-input-layer').boundingBox())!;
  const screen = opts?.fixedCell === undefined
    ? { cx, cy, half }
    : projectGridCell(opts.fixedCell, await liveCamera(page), initialBox);
  if (opts?.fixedCell !== undefined) {
    expect(screen.cx - screen.half).toBeGreaterThanOrEqual(initialBox.x + 20);
    expect(screen.cx + screen.half).toBeLessThanOrEqual(initialBox.x + initialBox.width - 20);
    expect(screen.cy - screen.half).toBeGreaterThanOrEqual(initialBox.y + 20);
    expect(screen.cy + screen.half).toBeLessThanOrEqual(initialBox.y + initialBox.height - 70);
  }
  for (const [x, y] of squareCorners(screen.cx, screen.cy, screen.half)) {
    const before = Number((await vertexCount.textContent())?.trim());
    const camera = await liveCamera(page);
    const box = (await page.getByTestId('map-input-layer').boundingBox())!;
    const lon = camera.centerLon + (x - box.x - box.width / 2) / camera.zoom;
    const lat = camera.centerLat - (y - box.y - box.height / 2) / camera.zoom;
    const target = await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('[data-testid]')?.getAttribute('data-testid') ?? null, { x, y });
    await page.mouse.click(x, y);
    // 次のポインタ移動の前に読む。拒否文は移動で消える（第66）。
    const after = Number((await vertexCount.textContent())?.trim());
    if (after !== before + 1) {
      const notice = (await page.getByTestId('option-bar-next-step').textContent())?.trim();
      record('add-vertex-drop-detail', JSON.stringify({ face: opts?.name, x, y, lon, lat, target, before, after, notice }));
    }
  }
  const vcText = ((await page.getByTestId('add-vertex-count').textContent()) ?? '').trim();
  const complete = page.getByTestId('add-complete');
  if (vcText !== '4') {
    record('add-vertex-drop', `expected 4 vertices, got ${vcText}`);
    await page.getByTestId('add-cancel').click();
    await expect(addTool).toHaveAttribute('data-phase', 'idle');
    return 'rejected';
  }
  if (!(await complete.isEnabled())) {
    record('add-complete-disabled', `complete disabled (vertices=${vcText}) at (${Math.round(screen.cx)},${Math.round(screen.cy)}); aborting this add`);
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
  if (opts?.chooseLastParent || opts?.parentId !== undefined) {
    const parent = page.getByTestId('add-parent');
    const options = await parent.locator('option').evaluateAll((els) =>
      (els as HTMLOptionElement[]).filter((o) => !o.disabled).map((o) => o.value));
    const chosen = opts.parentId ?? options.filter((id) => id !== '').at(-1);
    if (chosen === '' && (await parent.count()) === 0) {
      // 候補欄自体がないときも根として作れる。
    } else if (chosen === undefined || !options.includes(chosen)) {
      record('add-parent-no-option', `requested parent ${chosen ?? 'last'} is not selectable`);
      await page.getByTestId('add-form-cancel').click();
      return 'rejected';
    } else {
      await parent.selectOption(chosen);
      await expect(parent).toHaveValue(chosen);
    }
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
