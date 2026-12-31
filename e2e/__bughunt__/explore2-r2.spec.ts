// 不具合を探す探索。分割（貫かない切り口が断られることも見る）、上位領域を選んで下位領域を足す、一覧の絞り込み、
// 時間軸を両端まで動かす、削除と取り消しを通す。異常は失敗にせず、記録して続ける（explore-probes.ts）。


import { test, expect, type Page, type Locator } from '@playwright/test';

import {
  launchApp,
  leaveViewMode,
  returnToViewMode,
  squareCorners,
  confirmDeleteIfAsked,
  listedFeatureCount,
  textOf,
} from '../helpers';
import { assertClickable, fitHalf, placeSquareScene } from './scene-layout';
import { createExploration, showSidebarTab } from './explore-probes';

import { commitExplorationFace } from './explore-add-flow';
import { SPLIT_REJECT_TEXT } from '../../src/domain/knife/messages';
import { RAIL_STRINGS } from '../../src/ui/timeline/rail-strings';
import { saveExplorationSplit } from './explore-history';

const {
  armEditTool,
  anomalies,
  record,
  activeFeature,
  attachListeners,
  checkCamera,
  checkAnchorOrdering,
  clickMenuCommand,
  diagFeatureCount,
  shot,
  checkParity,
} = createExploration('r2-2');

async function armKnife(page: Page): Promise<boolean> {
  if (!(await armEditTool(page, 'knife'))) return false;
  // The knife chrome (guide layer) should appear.
  await page.getByTestId('knife-tool').waitFor({ state: 'attached', timeout: 4000 }).catch(() => {
    record('knife-chrome-missing', 'knife-tool chrome did not mount after arming');
  });
  return true;
}

test.describe('BUGHUNT R2 — knife split / forest parent / search / time extremes / delete-undo', () => {
  test('explore2-r2: split, parent-child, search, time-edges, delete∘undo identity', async () => {
    test.setTimeout(240_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await shot(page, 'boot');
      await checkCamera(page, 'boot');

      const inputLayer = page.getByTestId('map-input-layer');
      const box = await inputLayer.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;

      // =====================================================================
      // A. KNIFE / SPLIT FLOW — commit a face, split it cleanly, gate forest.
      // =====================================================================
      // 中心から固定の px（half=150、切り線 ±220/±230）で決めると、下の 2 隅と切り線の下端が道具の帯に乗って
      // クリックが落ちる。大きさを地図に収まる最大まで縮め、中心も placeSquareScene で決める（下限を割ったら fitHalf が
      // 落ちる）。
      //
      // 位置の関係は変えない: 「貫かない切り線」は面の下辺より下、「貫く切り線」は上下の辺の外、子の面は base と
      // 離れている（重ならない）。どれも half から導く。
      const baseHalf = fitHalf(b, 150, {
        avoidTopChrome: true, // ナイフを構えると上部にガイドが出る
        pierceExtra: 40,
        min: 60,
        name: 'r2-knife-base',
      });
      const baseReach = baseHalf + 40; // 切り線の端点は面の辺より外
      const baseScene = placeSquareScene(b, {
        fx: 0.5,
        fy: 0.5,
        half: baseHalf,
        pierce: baseReach,
        avoidTopChrome: true,
        name: 'r2-knife-base',
      });
      const bcx = baseScene.cx;
      const bcy = baseScene.cy;
      // 子の面は base の左上へ、重ならない距離だけ離す（base と同じ比で縮める）。
      const childScale = baseHalf / 150;
      const childHalf = Math.round(60 * childScale);
      const childCx = bcx - Math.round(260 * childScale);
      const childCy = bcy - Math.round(160 * childScale);
      assertClickable(b, squareCorners(bcx, bcy, baseHalf), {
        avoidTopChrome: false,
        name: 'r2-knife-base-corners',
      });
      assertClickable(b, squareCorners(childCx, childCy, childHalf), {
        avoidTopChrome: false,
        name: 'r2-child-corners',
      });
      assertClickable(
        b,
        [
          [bcx, bcy],
          [bcx - baseReach, bcy + baseReach],
          [bcx + baseReach, bcy + baseReach],
          [bcx, baseScene.cutTopY],
          [bcx, baseScene.cutBottomY],
        ],
        { avoidTopChrome: true, name: 'r2-knife-cuts' },
      );

      const c0 = await commitExplorationFace(page, record, bcx, bcy, baseHalf, { parentId: '', name: 'base-face' });
      expect(c0, 'knife base must commit').toBe('committed');
      const baseId = await activeFeature(page);
      await shot(page, 'base-face');
      await checkCamera(page, 'after-base-face');

      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeSplit = await listedFeatureCount(page);

      if (await armKnife(page)) {
        await shot(page, 'knife-armed');
        const kLayer = page.getByTestId('knife-input-layer');
        const kbox = await kLayer.boundingBox();
        if (kbox) {
          // 入力層の中心ではなく **配置した面の中心** を使う（面の中心は枠から計算した位置にあり、
          // 地図セルの中心とは一致しない）。
          const kx = bcx;
          const ky = bcy;

          // --- Non-piercing cut first: gate the 日本語 rejection ("貫く"). -----
          // Select the target.
          await page.mouse.click(kx, ky);
          await page.waitForTimeout(80);
          // Two points both BELOW the face — does not pierce it.
          await page.mouse.click(kx - baseReach, ky + baseReach);
          await page.mouse.click(kx + baseReach, ky + baseReach);
          const confirmCut = page.getByTestId('knife-confirm-cut');
          if (await confirmCut.isVisible().catch(() => false)) {
            await confirmCut.click();
            await expect(page.getByTestId('knife-message')).toHaveText(SPLIT_REJECT_TEXT.doesNotPierce);
            await expect(page.getByTestId('knife-inheritor-modal-root')).toHaveCount(0);
            await shot(page, 'knife-nonpiercing-reject');
          } else {
            record('knife-no-confirm', 'confirm-cut control not shown after drawing a cut');
          }
          await checkCamera(page, 'after-nonpiercing-cut');

          // 断られた切り線は残る。新しい切り線を描く前に明示的に取り消す。
          await expect(page.getByTestId('knife-point-count')).toHaveText('2');
          await page.getByTestId('knife-cancel').click();
          await expect(page.getByTestId('knife-tool')).toHaveCount(0);
          expect(await armKnife(page)).toBe(true);
          await expect(page.getByTestId('knife-tool')).toHaveAttribute('data-flow', 'selecting-target');
          await expect(page.getByTestId('knife-point-count')).toHaveText('0');

          // --- Piercing cut: select again, draw a vertical cut through the face.
          await page.mouse.click(kx, ky);
          await page.waitForTimeout(80);
          await page.mouse.click(kx, baseScene.cutTopY); // above the face
          await page.mouse.click(kx, baseScene.cutBottomY); // below the face -> pierces
          const cc = page.getByTestId('knife-confirm-cut');
          if (await cc.isVisible().catch(() => false)) {
            await cc.click();
            await page.waitForTimeout(150);
            const modal = page.getByTestId('knife-inheritor-modal-root');
            if ((await modal.count()) > 0) {
              await shot(page, 'knife-inheritor-modal');
              // Toggle piece 0 then 1 then 0 — gate aria-pressed exclusivity. A vertical 2-point cut yields
              // 2 pieces (knife-choose-0 / knife-choose-1). Assert both are present first.
              const a = page.getByTestId('knife-choose-0');
              const bSel = page.getByTestId('knife-choose-1');
              await expect(a).toBeVisible();
              await expect(bSel).toBeVisible();
              await a.click();
              const aPressed1 = await a.getAttribute('aria-pressed');
              const bPressed1 = await bSel.getAttribute('aria-pressed');
              if (aPressed1 === 'true' && bPressed1 === 'true') {
                record('knife-choice-both-pressed', 'both inheritor choices aria-pressed=true');
              }
              await bSel.click();
              const aPressed2 = await a.getAttribute('aria-pressed');
              const bPressed2 = await bSel.getAttribute('aria-pressed');
              if (aPressed2 === 'true' && bPressed2 === 'true') {
                record('knife-choice-both-pressed', 'both inheritor choices aria-pressed=true after toggle');
              }
              await a.click();
              await shot(page, 'knife-choice-toggled');

              await page.getByTestId('knife-confirm-inheritor').click();
              await page.waitForTimeout(120);
              // Non-inherited property form (re-uses U23 add form).
              const form = page.getByTestId('add-property-form');
              if (await form.isVisible().catch(() => false)) {
                await shot(page, 'knife-noninherit-form');
                expect(await saveExplorationSplit(page, 'split-half', record), 'piercing cut must commit').toBe(true);
              } else {
                record('knife-no-form', 'non-inherited property form not shown after confirm inheritor');
              }
              await shot(page, 'knife-split-saved');
            } else {
              const msg = await textOf(page, 'knife-message');
              record('knife-piercing-rejected', `piercing cut did NOT open inheritor modal; message="${msg}"`);
            }
          } else {
            record('knife-no-confirm-2', 'confirm-cut not shown for piercing cut');
          }
          await checkCamera(page, 'after-knife-split');
          await activeFeature(page);
        }

        // The split should leave the count at countBeforeSplit + 1 (1 -> 2).
        await returnToViewMode(page);
        const countAfterSplit = await checkParity(page, 'split');
        expect(countAfterSplit, 'knife-split-count').toBe(countBeforeSplit + 1);
      }

      // =====================================================================
      // B. PARENT/CHILD FOREST — add a child face with a parent from the select.
      // =====================================================================
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeChild = await listedFeatureCount(page);
      // 重ならない位置に小さい面を足し、分割で元の地物を継いだ側の末端地物を上位に指定する。初めて子を持つので
      // 直轄領も増える。
      const child = await commitExplorationFace(page, record, childCx, childCy, childHalf, { parentId: baseId, name: 'child-face' });
      await shot(page, 'child-face');
      if (child === 'conflict') {
        record('child-conflict', 'child face add paused on conflict modal (unexpected, offset placement)');
        await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      }
      await checkCamera(page, 'after-child-face');
      await returnToViewMode(page);
      const countAfterChild = await checkParity(page, 'child');
      expect(child, 'child-face must commit').toBe('committed');
      expect(countAfterChild, 'child-count including new direct domain').toBe(countBeforeChild + 2);

      // =====================================================================
      // C. SEARCH PANEL — open ツール→検索, run queries, gate hits/no-results.
      // =====================================================================
      if (await clickMenuCommand(page, 'tools', 'tools.search')) {
        const input = page.getByTestId('unified-list-filter');
        await expect(input).toBeVisible();
        await shot(page, 'search-open');
        await input.fill('face');
        await page.waitForTimeout(150);
        const rows = page.locator('[data-testid^="feature-list-item-"]');
        const nRows = await rows.count();
        for (let i = 0; i < nRows; i += 1) {
          const t = ((await rows.nth(i).textContent()) ?? '').trim();
          if (/NaN|Infinity|undefined|null/.test(t)) {
            record('search-hit-malformed', `row ${i} text="${t}"`);
          }
        }
        if (nRows > 0) {
          await rows.first().click().catch(() => undefined);
          await page.waitForTimeout(120);
          await activeFeature(page);
        } else if ((await page.getByTestId('unified-list-no-match').count()) === 0) {
          record('search-no-result-state', 'filter ran but neither rows nor no-match shown');
        }
        await shot(page, 'search-results');
        // 空白だけの語は「絞らない」であって誤りではない。
        await input.fill('   ');
        await page.waitForTimeout(120);
        const countText = (await page.getByTestId('unified-list-count').textContent()) ?? '';
        if (/NaN|undefined|Infinity/.test(countText)) {
          record('search-blank-no-error', `blank query count text="${countText}"`);
        }
        await shot(page, 'search-blank');
        await input.fill('');
      }

      // =====================================================================
      // D. TIME EXTREMES + step round-trip (metamorphic fwd∘back=identity).
      // =====================================================================
      await returnToViewMode(page);
      const cur = page.getByTestId('timeline-current');
      const t0 = ((await cur.textContent()) ?? '').trim();
      if (/NaN|Infinity|undefined/.test(t0)) record('timeline-current-malformed', `t0="${t0}"`);

      // Drag the timeline slider to both edges; gate current never goes non-finite.
      const slider: Locator = page.getByRole('slider', { name: '時間軸スライダー' });
      if (await slider.isVisible().catch(() => false)) {
        const sbox = await slider.boundingBox();
        if (sbox) {
          // To the far right edge.
          await page.mouse.move(sbox.x + sbox.width / 2, sbox.y + sbox.height / 2);
          await page.mouse.down();
          await page.mouse.move(sbox.x + sbox.width + 200, sbox.y + sbox.height / 2, { steps: 6 });
          await page.mouse.up();
          await page.waitForTimeout(80);
          const tRight = ((await cur.textContent()) ?? '').trim();
          if (/NaN|Infinity|undefined/.test(tRight)) record('timeline-edge-malformed', `right edge="${tRight}"`);
          await shot(page, 'time-right-edge');
          // To the far left edge.
          await page.mouse.move(sbox.x + sbox.width / 2, sbox.y + sbox.height / 2);
          await page.mouse.down();
          await page.mouse.move(sbox.x - 200, sbox.y + sbox.height / 2, { steps: 6 });
          await page.mouse.up();
          await page.waitForTimeout(80);
          const tLeft = ((await cur.textContent()) ?? '').trim();
          if (/NaN|Infinity|undefined/.test(tLeft)) record('timeline-edge-malformed', `left edge="${tLeft}"`);
          await shot(page, 'time-left-edge');
        }
      }
      await checkCamera(page, 'after-time-edges');

      // Step unit forward∘back = identity using the live ◀/▶ controls.
      const fwd = page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, RAIL_STRINGS.unitYear) });
      const back = page.getByRole('button', { name: RAIL_STRINGS.stepBackLabel(1, RAIL_STRINGS.unitYear) });
      const tA = ((await cur.textContent()) ?? '').trim();
      for (let i = 0; i < 5; i += 1) await fwd.click();
      await expect(cur, '5 回進めると年が動く').not.toHaveText(tA);
      for (let i = 0; i < 5; i += 1) await back.click();
      await expect(cur, '同じ回数だけ戻すと元の年').toHaveText(tA);
      await shot(page, 'time-step-roundtrip');

      // =====================================================================
      // E. DELETE ∘ UNDO = identity (op∘逆op): delete a face then undo.
      // =====================================================================
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeDel = await listedFeatureCount(page);
      const flist = page.locator('[data-testid^="feature-list-item-"]');
      if ((await flist.count()) > 0) {
        await flist.first().click();
        await page.waitForTimeout(100);
        await activeFeature(page);
        await leaveViewMode(page);
        // Delete via keyboard (the live Delete accelerator).
        await page.keyboard.press('Delete');
        // 地物の削除は確認を通る。
        await confirmDeleteIfAsked(page);
        await page.waitForTimeout(150);
        await returnToViewMode(page);
        await showSidebarTab(page, 'features');
        const countAfterDel = await listedFeatureCount(page);
        if (countBeforeDel > 0 && countAfterDel !== countBeforeDel - 1) {
          record('delete-count', `expected delete ${countBeforeDel}->${countBeforeDel - 1}, got ${countAfterDel}`);
        }
        await shot(page, 'after-delete');
        // Undo the delete.
        await leaveViewMode(page);
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(180);
        if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        }
        await returnToViewMode(page);
        await showSidebarTab(page, 'features');
        const countAfterUndo = await listedFeatureCount(page);
        if (countBeforeDel > 0 && countAfterUndo !== countBeforeDel) {
          record('delete-undo-identity', `delete∘undo not identity: ${countBeforeDel} -> ${countAfterDel} -> ${countAfterUndo}`);
        }
        const diagAfterUndo = await diagFeatureCount(page);
        if (Number.isFinite(diagAfterUndo) && diagAfterUndo !== countAfterUndo) {
          record('view-count-mismatch-undo', `feature-list=${countAfterUndo} diagnostics=${diagAfterUndo}`);
        }
        await shot(page, 'after-undo-delete');
      }

      // Anchor ordering on the surviving selection.
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const fl2 = page.locator('[data-testid^="feature-list-item-"]');
      if ((await fl2.count()) > 0) {
        await fl2.first().click();
        await page.waitForTimeout(100);
        await showSidebarTab(page, 'properties');
        await checkAnchorOrdering(page, 'final-selection');
        await shot(page, 'anchor-final');
      }

      await checkCamera(page, 'final');
      await activeFeature(page);
      await shot(page, 'final');

      console.log(`BUGHUNT_SUMMARY: ${JSON.stringify(anomalies)}`);
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});
