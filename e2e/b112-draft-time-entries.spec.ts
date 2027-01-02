// B112 の検査の補い。
//
// 年を動かす入口は、続きを `setCurrentTime` の第 3 引数で渡す（教訓 5.71）。続きを外へ書き戻しても
// b112-draft-time の検査が緑のままになる入口を、ここで 1 つずつ押さえる。どの検査も、下書きの板で
// ［続ける］と答えたら続きが走らないこと、［破棄する］で走ることを見る。
//
//   goBack        ［続ける］で履歴が減ると、行き先が 1700→1600→1500 でなく 1700→1500→0 になる。
//   jumpAnchor    ［続ける］でレールの見える範囲が動く。
//   開始年を変える ［続ける］で存続期間の欄が開く。
//   ここに錨を作る ［続ける］で錨が作られる／［破棄する］で作られない。
//   端の送り       板のあいだ状態行が「動いた」と言う／捨てたことだけ残って端が読めない。
//   打っていた場所 ［続ける］で選択だけ動く。

import { copyFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { DRAFT_DISCARD_STRINGS, APP_STRINGS } from '../src/ui/shell/strings';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import {
  commitOneFace,
  jumpToYear,
  launchApp,
  leaveViewMode,
  loadProject,
  confirmDraftProjectSwitch,
  projectStats,
  railMarkPositions,
  railView,
  requestYear,
  targetSelectedFace,
  yearToLanePx,
} from './helpers';
import { createScratchDirs } from './scratch-dirs';

const scratch = createScratchDirs('gimoza-b112-');
test.afterEach(scratch.removeAll);

const RING = 'edit.ring';
const ASK = 'ring-edit-draft-discard-confirm';
const KEEP = 'ring-edit-draft-discard-no';
const DROP = 'ring-edit-draft-discard-yes';
const COUNT = 'ring-edit-vertex-count';
const YEAR = 'timeline-current';
const STATUS = 'statusbar-result';
const FULL = [[-40, -40], [40, -40], [0, 40]] as const;
const FILE_STATUS_SAVED = '保存しました';

/** 輪郭の道具で (cx, cy) の面を掴み、`points` を打つ。 */
async function ringDraft(
  page: Page,
  cx: number,
  cy: number,
  points: readonly (readonly [number, number])[] = FULL,
): Promise<void> {
  await page.getByTestId(`tool-${RING}`).click();
  if ((await page.getByTestId('ring-edit-tool').getAttribute('data-flow')) === 'selecting-target') {
    await page.mouse.click(cx, cy);
  }
  await expect(page.getByTestId('ring-edit-tool')).not.toHaveAttribute('data-flow', 'selecting-target');
  for (const [dx, dy] of points) await page.mouse.click(cx + dx, cy + dy);
  await expect(page.getByTestId(COUNT)).toHaveText(String(points.length));
}

/** 表示メニューの時間のコマンドを選ぶ（キーボード操作はツール側で使われるため、メニューから実行する）。 */
async function viewMenu(page: Page, command: string): Promise<void> {
  await page.getByTestId('menu-view').click();
  await page.getByTestId('menu-items-view').locator(`[data-command="${command}"]`).click();
}

async function laneY(page: Page): Promise<{ x: number; y: number }> {
  const box = (await page.getByTestId('anchor-lane').boundingBox())!;
  return { x: box.x, y: box.y + box.height / 2 };
}

test.describe('B112 の入口 — 続きは年と一緒に走る', () => {
  test('直前の年へ戻る: ［続ける］で履歴は減らず、行き先は 1700→1600→1500 のまま', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1500);
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.select').click();
      await jumpToYear(page, 1600);
      await jumpToYear(page, 1700);
      await ringDraft(page, cx, cy);

      await viewMenu(page, 'time.back');
      await expect(page.getByTestId(ASK)).toBeVisible();
      await expect(page.getByTestId(YEAR)).toHaveText('1700年');
      await page.getByTestId(KEEP).click();
      await expect(page.getByTestId(ASK)).toBeHidden();
      await expect(page.getByTestId(YEAR)).toHaveText('1700年');

      await viewMenu(page, 'time.back');
      await page.getByTestId(DROP).click();
      await expect(page.getByTestId(YEAR)).toHaveText('1600年');
      await viewMenu(page, 'time.back');
      await expect(page.getByTestId(YEAR)).toHaveText('1500年');
    } finally {
      await app.close();
    }
  });

  test('前の錨へ: ［続ける］でレールの見える範囲は動かず、［破棄する］で年と一緒に動く', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1500);
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.select').click();
      await jumpToYear(page, 9000);
      await page.keyboard.press('Control+k');
      await expect.poll(async () => (await projectStats(page)).anchorCount).toBe(2);
      // レールを 9000 年のあたりへ拡大して、1500 年を見える範囲の外へ出す。
      const axis = (await page.getByTestId('rail-axis').boundingBox())!;
      const px = await yearToLanePx(page, 9000);
      await page.mouse.move(axis.x + px, axis.y + axis.height / 2);
      for (let i = 0; i < 25; i += 1) await page.mouse.wheel(0, -100);
      await expect.poll(async () => (await railView(page)).minYear).toBeGreaterThan(1500);
      const view = await railView(page);
      await page.mouse.move(cx, cy);
      await ringDraft(page, cx, cy);

      await viewMenu(page, 'time.prevAnchor');
      await expect(page.getByTestId(ASK)).toBeVisible();
      expect((await railView(page)).minYear).toBe(view.minYear);
      await page.getByTestId(KEEP).click();
      await expect(page.getByTestId(ASK)).toBeHidden();
      await page.waitForTimeout(200);
      expect((await railView(page)).minYear).toBe(view.minYear);
      expect((await railView(page)).maxYear).toBe(view.maxYear);
      await expect(page.getByTestId(YEAR)).toHaveText('9000年');

      await viewMenu(page, 'time.prevAnchor');
      await page.getByTestId(DROP).click();
      await expect(page.getByTestId(YEAR)).toHaveText('1500年');
      await expect.poll(async () => (await railView(page)).minYear).toBeLessThanOrEqual(1500);
    } finally {
      await app.close();
    }
  });

  test('右クリックの「開始年を変える」: ［続ける］で欄は開かず、［破棄する］で年と一緒に開く', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1500);
      const { faceId, cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.select').click();
      await jumpToYear(page, 1600);
      await page.keyboard.press('Control+k');
      await expect.poll(async () => (await projectStats(page)).anchorCount).toBe(2);
      await ringDraft(page, cx, cy);
      const lane = await laneY(page);
      const [mark1500] = await railMarkPositions(page);
      const menu = page.getByTestId('context-menu');
      const startFields = page.locator('[data-testid^="anchor-interval-start-"][data-testid$="-year"]');
      // 右のパネルは一覧タブを表示しておく。後続の欄を開く処理で素性のタブへ切り替わるため、先に
      // 一覧を表示しておくと切り替わったことが分かる。
      const listTab = page.getByTestId('sidebar-tab-list');
      await listTab.click();
      await expect(listTab).toHaveAttribute('aria-pressed', 'true');

      await page.mouse.click(lane.x + (mark1500 ?? 0), lane.y, { button: 'right' });
      await menu.locator('[data-rail-item="changeAnchorStart"]').click();
      await expect(page.getByTestId(ASK)).toBeVisible();
      await page.getByTestId(KEEP).click();
      await expect(page.getByTestId(ASK)).toBeHidden();
      await page.waitForTimeout(200);
      await expect(page.getByTestId(YEAR)).toHaveText('1600年');
      await expect(page.getByTestId(COUNT)).toHaveText('3');
      await expect(listTab).toHaveAttribute('aria-pressed', 'true');

      await page.mouse.click(lane.x + (mark1500 ?? 0), lane.y, { button: 'right' });
      await menu.locator('[data-rail-item="changeAnchorStart"]').click();
      await page.getByTestId(DROP).click();
      await expect(page.getByTestId(YEAR)).toHaveText('1500年');
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await expect(startFields.first()).toBeFocused();
    } finally {
      await app.close();
    }
  });

  test('右クリックの「ここに錨を作る」: ［続ける］で作らず、［破棄する］で作り、文が句点で区切られる', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1500);
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.select').click();
      await ringDraft(page, cx, cy);
      const stats = await projectStats(page);
      const lane = await laneY(page);
      const px = await yearToLanePx(page, 5000);
      const menu = page.getByTestId('context-menu');

      await page.mouse.click(lane.x + px, lane.y, { button: 'right' });
      await menu.locator('[data-rail-item="createAnchorHere"]').click();
      await expect(page.getByTestId(ASK)).toBeVisible();
      await page.getByTestId(KEEP).click();
      await expect(page.getByTestId(ASK)).toBeHidden();
      await page.waitForTimeout(200);
      await expect(page.getByTestId(YEAR)).toHaveText('1500年');
      expect((await projectStats(page)).anchorCount).toBe(stats.anchorCount);

      await page.mouse.click(lane.x + px, lane.y, { button: 'right' });
      await menu.locator('[data-rail-item="createAnchorHere"]').click();
      await page.getByTestId(DROP).click();
      await expect(page.getByTestId(YEAR)).not.toHaveText('1500年');
      await expect.poll(async () => (await projectStats(page)).anchorCount).toBe(stats.anchorCount + 1);
      // 文がつながらない: 「…記録を行いました。描きかけの頂点 3 個を捨てました。」
      const text = (await page.getByTestId(STATUS).textContent()) ?? '';
      expect(text).toContain(RAIL_STRINGS.movedTo(''));
      expect(text).toContain(`。${DRAFT_DISCARD_STRINGS.trailer(DRAFT_DISCARD_STRINGS.discarded(3))}`);
      expect(text).not.toMatch(/ました[^。]/);
    } finally {
      await app.close();
    }
  });
});

test.describe('B112 の入口 — 端の送り（指摘 4）', () => {
  /** 9995 年に面を作って輪郭を打つ。 */
  async function atEdge(
    page: Page,
    points: readonly (readonly [number, number])[],
  ): Promise<void> {
    await jumpToYear(page, 9995);
    const { cx, cy } = await commitOneFace(page);
    await page.getByTestId('tool-edit.select').click();
    await ringDraft(page, cx, cy, points);
  }

  test('聞く点数: 板のあいだ「動いた」と言わず、［続ける］で動かず、［破棄する］で端へ動いたことも捨てたことも読める', async () => {
    const { app, page } = await launchApp();
    try {
      await atEdge(page, FULL);
      const clamped = RAIL_STRINGS.stepClampedTo('10000年');
      await viewMenu(page, 'time.stepForward10');
      await expect(page.getByTestId(ASK)).toBeVisible();
      await expect(page.getByTestId(YEAR)).toHaveText('9995年');
      await expect(page.getByTestId(STATUS)).not.toContainText(clamped);
      await page.getByTestId(KEEP).click();
      await expect(page.getByTestId(ASK)).toBeHidden();
      await page.waitForTimeout(200);
      await expect(page.getByTestId(YEAR)).toHaveText('9995年');
      await expect(page.getByTestId(STATUS)).not.toContainText(clamped);

      await viewMenu(page, 'time.stepForward10');
      await page.getByTestId(DROP).click();
      await expect(page.getByTestId(YEAR)).toHaveText('10000年');
      await expect(page.getByTestId(STATUS)).toContainText(clamped);
      await expect(page.getByTestId(STATUS)).toContainText(DRAFT_DISCARD_STRINGS.discarded(3));
    } finally {
      await app.close();
    }
  });

  test('聞かない点数: そのまま端へ動き、端へ動いたことも捨てたことも読める', async () => {
    const { app, page } = await launchApp();
    try {
      await atEdge(page, [[-40, -40]]);
      await viewMenu(page, 'time.stepForward10');
      await expect(page.getByTestId(YEAR)).toHaveText('10000年');
      await expect(page.getByTestId(STATUS)).toContainText(RAIL_STRINGS.stepClampedTo('10000年'));
      await expect(page.getByTestId(STATUS)).toContainText(DRAFT_DISCARD_STRINGS.discarded(1));
    } finally {
      await app.close();
    }
  });
});

test.describe('B112 の入口 — レールを引き戻して離す（指摘 3）', () => {
  test('板のあと押した位置へ引き戻して離し、［破棄する］を押すと、途中の年へ行かない', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1500);
      const { cx, cy } = await commitOneFace(page);
      await page.getByTestId('tool-edit.select').click();
      const axis = (await page.getByTestId('rail-axis').boundingBox())!;
      const y = axis.y + axis.height / 2;
      // レールの 30% の年へ送り、そこで面を掴む。
      await page.mouse.click(axis.x + axis.width * 0.3, y);
      const start = await page.getByTestId(YEAR).textContent();
      expect(start).not.toBe('1500年');
      await requestYear(page, Number((start ?? '').replace(/\D/g, '')));
      // 面はいまの年でも居る（1500 年から続いている）。
      await ringDraft(page, cx, cy);

      await page.mouse.move(axis.x + axis.width * 0.3, y);
      await page.mouse.down();
      for (const f of [0.4, 0.5, 0.6]) await page.mouse.move(axis.x + axis.width * f, y);
      await expect(page.getByTestId(ASK)).toBeVisible();
      await page.mouse.move(axis.x + axis.width * 0.3, y);
      await page.mouse.up();
      await page.getByTestId(DROP).click();
      await expect(page.getByTestId(ASK)).toBeHidden();
      await expect(page.getByTestId(STATUS)).toContainText(DRAFT_DISCARD_STRINGS.discarded(3));
      await expect(page.getByTestId(COUNT)).toHaveText('0');
      await expect(page.getByTestId(YEAR)).toHaveText(start ?? '');
    } finally {
      await app.close();
    }
  });
});

test.describe('B385 — 右サイドバーの確認を待つ時間軸の引き', () => {
  for (const back of [false, true]) {
    for (const discard of [false, true]) {
      test(`最後の引き先だけへ移る（引き戻す=${String(back)}・破棄=${String(discard)}）`, async () => {
        const { app, page } = await launchApp();
        try {
          await jumpToYear(page, 1500);
          await commitOneFace(page);
          await page.getByTestId('tool-edit.select').click();
          const axis = (await page.getByTestId('rail-axis').boundingBox())!;
          const y = axis.y + axis.height / 2;
          const x = (fraction: number): number => axis.x + axis.width * fraction;
          // 同じ実機の座標で、確認が無ければ着く年を先に確かめる。
          await page.mouse.click(x(0.6), y);
          const far = await page.getByTestId(YEAR).textContent();
          await page.mouse.click(x(0.3), y);
          const start = await page.getByTestId(YEAR).textContent();
          expect(start).not.toBe(far);
          await page.getByTestId('sidebar-tab-properties').click();
          const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
          const originalName = await name.inputValue();
          await name.fill('編集中の名');

          await page.mouse.move(x(0.3), y);
          await page.mouse.down();
          try {
            for (const f of [0.4, 0.5, 0.6]) await page.mouse.move(x(f), y);
            await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
            await expect(page.getByTestId(YEAR)).toHaveText(start ?? '');
            if (back) await page.mouse.move(x(0.3), y);
          } finally {
            await page.mouse.up();
          }
          await expect(page.getByTestId(YEAR)).toHaveText(start ?? '');
          await expect(name).toHaveValue('編集中の名');
          await page.getByTestId(`draft-discard-confirm-${discard ? 'confirm' : 'cancel'}`).click();
          if (discard && !back) {
            // 確認で止まっている間は、つまみが年の位置へ寄らないので、押したときの年と 1 年ほど違う。
            const yearOf = (text: string | null): number => Number((text ?? '').replace(/\D/g, ''));
            await expect.poll(async () => Math.abs(yearOf(await page.getByTestId(YEAR).textContent()) - yearOf(far)))
              .toBeLessThanOrEqual(2);
          } else await expect(page.getByTestId(YEAR)).toHaveText(start ?? '');
          await expect(name).toHaveValue(discard ? originalName : '編集中の名');
          await expect(page.getByTestId('draft-discard-confirm')).toHaveCount(0);
        } finally {
          await app.close();
        }
      });
    }
  }
});

test.describe('B112 の入口 — 新規作成で手放したとは言わない（「構えている」条件）', () => {
  const TOOLS = [
    { tool: 'edit.ring', count: 'ring-edit-vertex-count', root: 'ring-edit-tool', points: 3 },
    { tool: 'edit.drill', count: 'drill-vertex-count', root: 'drill-tool', points: 3 },
    { tool: 'edit.knife', count: 'knife-point-count', root: 'knife-tool', points: 2 },
  ] as const;

  /** 面の無い書類へ切り替わったあと、破棄したことだけを表示し、手放したとは表示しない（控えにも残らない）。 */
  async function expectOnlyDiscardSaid(page: Page, points: number): Promise<void> {
    await expect(page.getByTestId('app-mode')).toHaveText('view');
    await expect(page.getByTestId(STATUS)).toContainText(
      DRAFT_DISCARD_STRINGS.projectSwitchedDiscarded(DRAFT_DISCARD_STRINGS.discarded(points)),
    );
    await page.waitForTimeout(300);
    await expect(page.getByTestId(STATUS)).not.toContainText(APP_STRINGS.toolTargetGoneByTime);
    // 手放した旨の文言は、すぐ上書きされても移動の通知へ引き継ぐ控えに残る。同じ年へ移動して
    // 確認する。
    const here = (await page.getByTestId(YEAR).textContent()) ?? '';
    await requestYear(page, Number(here.replace(/\D/g, '')));
    await expect(page.getByTestId(STATUS)).toContainText(RAIL_STRINGS.movedTo(here));
    await expect(page.getByTestId(STATUS)).not.toContainText(APP_STRINGS.toolTargetGoneByTime);
  }

  /** 1500 年に面を作って保存し（未保存の確認を出さない）、ツールを使って点を打つ。 */
  async function draftOnNewFace(page: Page, c: (typeof TOOLS)[number]): Promise<void> {
    await jumpToYear(page, 1500);
    const { cx, cy } = await commitOneFace(page);
    await page.getByTestId('tool-edit.select').click();
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId(STATUS)).toContainText(FILE_STATUS_SAVED);
    await page.getByTestId(`tool-${c.tool}`).click();
    await targetSelectedFace(page, c.tool, cx, cy);
    await expect(page.getByTestId(c.root)).not.toHaveAttribute('data-flow', 'selecting-target');
    const pts = c.points === 2 ? ([[-200, 0], [200, 0]] as const) : FULL;
    for (const [dx, dy] of pts) await page.mouse.click(cx + dx, cy + dy);
    await expect(page.getByTestId(c.count)).toHaveText(String(c.points));
  }

  for (const c of TOOLS) {
    test(`${c.tool}: 新規にすると面は消えるが、捨てたことだけを言う`, async () => {
      const target = join(scratch.make(), 'a.gimoza');
      const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
      try {
        await draftOnNewFace(page, c);
        await confirmDraftProjectSwitch(page, async () => {
          await page.getByTestId('menu-file').click();
          await page.getByTestId('menu-items-file').locator('[data-command="file.new"]').click();
        }, c.count, c.points);
        await expectOnlyDiscardSaid(page, c.points);
      } finally {
        await app.close();
      }
    });

    test(`${c.tool}: 面の無い書類を開いても、捨てたことだけを言う`, async () => {
      const dir = scratch.make();
      const target = join(dir, 'a.gimoza');
      const empty = join(dir, 'empty.gimoza');
      const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
      try {
        await leaveViewMode(page);
        await page.keyboard.press('Control+s');
        await expect(page.getByTestId(STATUS)).toContainText(FILE_STATUS_SAVED);
        copyFileSync(target, empty);
        await draftOnNewFace(page, c);
        expect(await confirmDraftProjectSwitch(page, () => loadProject(page, empty), c.count, c.points)).toBe('loaded');
        await expectOnlyDiscardSaid(page, c.points);
      } finally {
        await app.close();
      }
    });
  }
});
