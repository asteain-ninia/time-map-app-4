// 不具合を探す探索。深い入れ子の下位領域の分割、所属変更・結合とその取り消し・やり直し、所属の循環、密な場面での時刻の
// 移動、保存の印を、画面の操作だけで通す。
//
// console.error・React の警告・未処理の拒否・NaN/Infinity などの異常は `record` で書き留めて続け、最後に
// BUGHUNT_SUMMARY の 1 行にまとめる。

import { resolve } from 'node:path';

import { MSG_AFFILIATION_CYCLE } from '../../src/domain/affiliation/messages';
import { test, expect, type Page } from '@playwright/test';

import {
  confirmReparentDialogIfOpen,
  launchApp,
  returnToViewMode,
  armAddAreaTool,
  squareCorners,
  placeVertices,
  listedFeatureCount,
  tryCommitSquareFace,
  textOf,
} from '../helpers';
import { SCENE_MARGIN, fitHalf, placeSquareScene, placeSquareGrid, readSceneBox, worldBand } from './scene-layout';
import { commitExplorationFace } from './explore-add-flow';
import { createExploration, showSidebarTab, shotDir } from './explore-probes';

import { setExplorationDepth } from './explore-depth';
import { commitExplorationReparent, stepExplorationHistory, COMMAND_LABEL_TEXT } from './explore-history';

const {
  anomalies,
  record,
  armEditTool,
  clearStuckModals,
  shot,
  attachListeners,
  clickMenuCommand,
  diagFeatureCount,
  diagUnsaved,
  diagCurrentTime,
  checkParity,
  checkAnchorOrdering,
  knifeSplitVertical,
  checkCameraAndVertex: checkCamera,
  checkFileMenu,
} = createExploration('t2-1');

async function activeFeature(page: Page): Promise<string> {
  const t = ((await page.getByTestId('app-active-feature').textContent().catch(() => '')) ?? '').trim();
  if (/NaN|undefined|null|Infinity/.test(t)) record('selection-malformed', `active-feature="${t}"`);
  return t;
}

// 結合のボタンは、上位領域と属性を選ぶダイアログを開く。初期値のまま確定する。確定しないと背面の覆いが残り、
// 以降のクリックを全部受け取ってしまう。
async function confirmMergeOptions(page: Page): Promise<boolean> {
  const dialog = page.getByTestId('merge-options-dialog');
  await expect(dialog).toBeVisible();
  const confirm = page.getByTestId('merge-options-confirm');
  await expect(confirm).toBeEnabled({ timeout: 30_000 });
  await confirm.click();
  await confirmReparentDialogIfOpen(page);
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });
  return true;
}

test.describe('BUGHUNT T2-R1 — nested-child knife + undo/redo / reparent op∘逆op / reparent cycle probe / merge op∘逆op / time-scrub coherence / save dirty-flag', () => {
  test('explore-t2-r1: split a nested middle child (undo/redo), reparent undo/redo, reparent-cycle rejection, merge undo/redo, dense time-scrub NaN gate, save dirty-flag round-trip', async () => {
    test.setTimeout(600_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await shot(page, 'boot');
      await checkCamera(page, 'boot');

      const inputLayer = page.getByTestId('map-input-layer');
      const unsaved0 = await diagUnsaved(page);
      if (unsaved0 !== 'なし') record('boot-dirty', `boot unsaved=${unsaved0} (expected なし)`);

      // A. 5 段の入れ子を作り、途中の段を分割する。
      const c0 = await checkParity(page, 'before-nest');
      const b = await readSceneBox(inputLayer);
      const cx = b.x + b.width / 2;
      const DEPTH = 5;
      // 固定の大きさでは角が地図の外へ出てクリックが外れるため、地図に収まる最大まで縮める。入れ子の深さと 0.74 倍の
      // 縮み方は変えない。
      const nestHalf = fitHalf(b, 230, { avoidTopChrome: false, min: 100, name: 't2-nest' });
      const nest = placeSquareScene(b, {
        fx: 0.5,
        fy: 0.5,
        half: nestHalf,
        avoidTopChrome: false, // 入れ子を積むのは追加だけ
        name: 't2-nest',
      });
      // 入れ子の図形の左右に残る幅。ここに収まる half なら入れ子と重ならず、日付変更線もまたがない（またぐと反対の端の
      // 図形と世界座標で重なる）。
      const laneRoom = Math.floor(
        (nest.cx - nestHalf - 20 - (worldBand(b).left + SCENE_MARGIN)) / 2,
      );
      let half = nestHalf;
      let level = 0;
      const halves: number[] = [];
      const nestIds: string[] = [];
      for (; level < DEPTH; level += 1) {
        halves.push(half);
        const res = await commitExplorationFace(page, record, nest.cx, nest.cy, half, { parentId: nestIds.at(-1) ?? '', name: `t2-L${level}` });
        if (res !== 'committed') {
          record('nest-stop', `level ${level} (half=${half}) outcome=${res}`);
          break;
        }
        nestIds.push(await activeFeature(page));
        await checkCamera(page, `nest-L${level}`);
        const list = await checkParity(page, `nest-L${level}`);
        expect(list, 'nest-count including direct domains').toBe(c0 + 2 * level + 1);
        half = Math.round(half * 0.74);
      }
      const reached = level;
      expect(reached, 't2 nesting must commit every level').toBe(DEPTH);
      record('nest-depth-reached', `nested chain depth ${reached}`);
      await shot(page, 'deep-nest');
      await returnToViewMode(page);
      await showSidebarTab(page, 'properties');
      await checkAnchorOrdering(page, 'after-nest');

      // 上位領域と下位領域の両方を持つ段を選ぶ。
      if (reached >= 4) {
        const midHalf = halves[2] ?? 120;
        const reach = midHalf + 40;
        const beforeSplit = await checkParity(page, 'before-nested-split');
        if (await armEditTool(page, 'knife')) {
          await setExplorationDepth(page, DEPTH - 1);
          await page.getByTestId('knife-tool').waitFor({ state: 'attached', timeout: 4000 }).catch(() => {
            record('knife-chrome-missing', 'knife-tool chrome did not mount (nested split)');
          });
          // 途中の段の内側で、さらに下の段の外側をクリックすると、途中の段が対象になる。
          const px = nest.cx + Math.round((midHalf + (halves[3] ?? midHalf * 0.74)) / 2);
          const r = await knifeSplitVertical(page, px, nest.cy, reach, 'nested-split');
          await shot(page, 'nested-split');
          record('nested-knife', `nested middle-child split outcome=${r}`);
          await checkCamera(page, 'after-nested-split');
          await clearStuckModals(page, 'after-nested-split');
          const afterSplit = await checkParity(page, 'after-nested-split');
          expect(r, 'nested middle-child split must commit').toBe('split');
          if (r === 'split') {
            expect(afterSplit, 'nested-split-count').toBe(beforeSplit + 1);
            await stepExplorationHistory(page, 'undo', COMMAND_LABEL_TEXT.split);
            expect(await checkParity(page, 'after-nested-split-undo'), 'nested-split-undo').toBe(beforeSplit);
            await stepExplorationHistory(page, 'redo', COMMAND_LABEL_TEXT.split);
            expect(await checkParity(page, 'after-nested-split-redo'), 'nested-split-redo').toBe(afterSplit);
          }
        }
      } else {
        record('nest-too-shallow', `reached depth ${reached} (<4); skipping nested-child knife`);
      }

      // B. 入れ子とは離れた所に別の親子を作り、下位領域を入れ子の側へ移して、取り消しとやり直しをする。入れ子の左に
      // 残る幅へ置く。
      const rpHalf = Math.min(
        fitHalf(b, 150, { avoidTopChrome: false, min: 50, name: 't2-rp-parent' }),
        laneRoom,
      );
      const rpScene = placeSquareScene(b, {
        fx: 0,
        fy: 0.6,
        half: rpHalf,
        avoidTopChrome: false,
        name: 't2-rp-parent',
      });
      const rpCx = rpScene.cx;
      const rpCy = rpScene.cy;
      const rpChildHalf = Math.max(12, Math.round((36 * rpHalf) / 150));
      const rpParent = await commitExplorationFace(page, record, rpCx, rpCy, rpHalf, { parentId: '', name: 't2-rp-parent' });
      const rpParentId = rpParent === 'committed' ? await activeFeature(page) : '';
      if (rpParent === 'conflict') await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      const rpChildPt: readonly [number, number] = [rpCx, rpCy];
      let rpChild: 'committed' | 'rejected' | 'conflict' = 'rejected';
      if (rpParent === 'committed') {
        rpChild = await commitExplorationFace(page, record, rpChildPt[0], rpChildPt[1], rpChildHalf, { parentId: rpParentId, name: 't2-rp-child' });
        if (rpChild === 'conflict') await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      }
      expect(rpParent, 'reparent source must commit').toBe('committed');
      expect(rpChild, 'reparent child must commit').toBe('committed');
      const rpChildId = await activeFeature(page);
      await shot(page, 'reparent-built');
      const beforeReparent = await checkParity(page, 'before-reparent');

      if (rpChild === 'committed' && (await armEditTool(page, 'reparent'))) {
        await setExplorationDepth(page, DEPTH - 1);
        await page.mouse.click(rpChildPt[0], rpChildPt[1]); // 対象 = 下位領域
        await page.waitForTimeout(90);
        const tgt = ((await page.getByTestId('reparent-target').textContent().catch(() => '')) ?? '').trim();
        if (tgt === '') record('reparent-no-target', 'reparent-target empty after clicking child');
        else if (/NaN|Infinity|undefined|null/.test(tgt)) record('reparent-target-malformed', `target="${tgt}"`);
        // 新しい上位領域 = 入れ子の真ん中
        await page.mouse.click(nest.cx, nest.cy);
        await page.waitForTimeout(120);
        const par = ((await page.getByTestId('reparent-parent').textContent().catch(() => '')) ?? '').trim();
        if (/NaN|Infinity/.test(par)) record('reparent-parent-malformed', `parent="${par}"`);
        const confirm = page.getByTestId('reparent-confirm');
        const enabled = (await confirm.isVisible().catch(() => false)) && (await confirm.isEnabled().catch(() => false));
        record('reparent-confirm-state', `enabled=${enabled} target="${tgt}" parent="${par}"`);
        expect(tgt, 'reparent target must be the created child').toBe(rpChildId);
        expect(par, 'reparent receiver must be the innermost ordinary face').toBe(nestIds.at(-1));
        expect(enabled, 'legal reparent must be confirmable').toBe(true);
        if (enabled) {
          const committed = await commitExplorationReparent(page, record);
          expect(committed, 'reparent must actually commit before undo').toBe(true);
          const afterReparent = await checkParity(page, 'after-reparent');
          expect(afterReparent, 'reparent-count: receiver gains a direct domain, source becomes one face').toBe(beforeReparent);
          await shot(page, 'reparented');
          await stepExplorationHistory(page, 'undo', COMMAND_LABEL_TEXT.affiliation);
          expect(await checkParity(page, 'after-reparent-undo'), 'reparent-undo-count').toBe(beforeReparent);
          await stepExplorationHistory(page, 'redo', COMMAND_LABEL_TEXT.affiliation);
          expect(await checkParity(page, 'after-reparent-redo'), 'reparent-redo-count').toBe(afterReparent);
        }
      }

      // C. 自分の下位領域を新しい上位領域に選ぶと、拒否される。
      const beforeCycle = await checkParity(page, 'before-cycle');
      if (reached >= 3 && (await armEditTool(page, 'reparent'))) {
        await setExplorationDepth(page, 0);
        const outerHalf = halves[0] ?? nestHalf;
        const outerEdgeX = nest.cx + Math.round((outerHalf + (halves[1] ?? outerHalf * 0.74)) / 2);
        await page.mouse.click(outerEdgeX, nest.cy);
        await expect(page.getByTestId('reparent-target')).toHaveText(nestIds[0]!);
        await setExplorationDepth(page, DEPTH - 1);
        await page.mouse.click(nest.cx, nest.cy);
        await expect(page.getByTestId('reparent-parent')).toHaveText(nestIds.at(-1)!);
        await setExplorationDepth(page, 0);
        await page.getByTestId('reparent-confirm').click();
        const options = page.getByTestId('reparent-options-dialog');
        await expect(options).toBeVisible();
        await expect(page.getByTestId('reparent-options-ineligible')).toContainText(MSG_AFFILIATION_CYCLE);
        await expect(page.getByTestId('reparent-options-confirm')).toBeDisabled();
        await shot(page, 'cycle-probe');
        await page.getByTestId('reparent-options-cancel').click();
        await expect(options).toHaveCount(0);
        await page.getByTestId('reparent-cancel').click();
        expect(await checkParity(page, 'after-cycle-attempt')).toBe(beforeCycle);
      }

      // D. 1 つの面を 2 つに切り、結合して戻し、取り消しとやり直しをする。入れ子の右に残る幅へ置き、縦に貫く切り線の
      // 両端も地図に収める。
      const mHalf = Math.min(
        fitHalf(b, 95, { avoidTopChrome: true, pierceExtra: 45, min: 40, name: 't2-merge-base' }),
        laneRoom,
      );
      const mReach = mHalf + 45;
      const mScene = placeSquareScene(b, {
        fx: 1,
        fy: 0.6,
        half: mHalf,
        pierce: mReach,
        avoidTopChrome: true,
        name: 't2-merge-base',
      });
      const mx = mScene.cx;
      const my = mScene.cy;
      // 切った線の左右で、half の半分ほど入った点をクリックする。
      const mPick = Math.max(6, Math.round(mHalf * 0.42));
      const mBase = await tryCommitSquareFace(page, record, mx, my, mHalf, { name: 't2-merge-base' });
      if (mBase === 'conflict') await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      expect(mBase, 'merge base must commit').toBe('committed');
      await shot(page, 'merge-base');
      if (mBase === 'committed') {
        let splitOk = false;
        if (await armEditTool(page, 'knife')) {
          const r = await knifeSplitVertical(page, mx, my, mReach, 't2-merge-half');
          splitOk = r === 'split';
          if (!splitOk) record('merge-prep-split', `split-for-merge outcome=${r}`);
          await clearStuckModals(page, 'after-merge-prep-split');
        }
        expect(splitOk, 'split-for-merge must commit').toBe(true);
        const beforeMerge = await checkParity(page, 'before-merge');
        if (splitOk && (await armEditTool(page, 'merge'))) {
          await shot(page, 'merge-armed');
          await page.mouse.click(mx - mPick, my);
          await page.waitForTimeout(70);
          await page.mouse.click(mx + mPick, my);
          await page.waitForTimeout(120);
          const tc = ((await page.getByTestId('merge-target-count').textContent().catch(() => '')) ?? '').trim();
          record('merge-target-count', `merge target-count="${tc}"`);
          const mc = page.getByTestId('merge-confirm');
          if ((await mc.isVisible().catch(() => false)) && (await mc.isEnabled().catch(() => false))) {
            await mc.click().catch(() => undefined);
            await page.waitForTimeout(220);
            expect(await confirmMergeOptions(page), 'merge options must be submitted').toBe(true);
            await expect(page.getByTestId('conflict-modal-root')).toHaveCount(0);
            const afterMerge = await checkParity(page, 'after-merge');
            await shot(page, 'merged');
            expect(afterMerge, 'merge-reduced').toBe(beforeMerge - 1);
            await stepExplorationHistory(page, 'undo', COMMAND_LABEL_TEXT.merge);
            expect(await checkParity(page, 'after-merge-undo'), 'merge-undo-count').toBe(beforeMerge);
            await stepExplorationHistory(page, 'redo', COMMAND_LABEL_TEXT.merge);
            expect(await checkParity(page, 'after-merge-redo'), 'merge-redo-count').toBe(afterMerge);
          } else {
            const msg = await textOf(page, 'merge-message');
            record('merge-not-confirmable', `merge-confirm not enabled; message="${msg}"`);
          }
        }
      }
      await checkCamera(page, 'after-merge-phase');

      // E. 小さな格子を並べて、時刻を何度も動かす。
      const HALF = 14;
      const STEP = 46;
      const COLS = 6;
      const ROWS = 3;
      const gridBox = await readSceneBox(inputLayer);
      const { x: gx0, y: gy0 } = placeSquareGrid(gridBox, {
        half: HALF, step: STEP, cols: COLS, rows: ROWS, name: 't2-grid',
        preferredOrigin: { x: cx - ((COLS - 1) * STEP) / 2, y: b.y + 60 },
      });
      let placed = 0;
      for (let r = 0; r < ROWS; r += 1) {
        for (let c = 0; c < COLS; c += 1) {
          const res = await tryCommitSquareFace(page, record, gx0 + c * STEP, gy0 + r * STEP, HALF, { name: `t2-grid-${r}-${c}` });
          if (res === 'committed') placed += 1;
          else if (res === 'conflict') await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        }
      }
      record('grid-placed', `placed ${placed}/${COLS * ROWS} grid faces`);
      await shot(page, 'grid-placed');

      await returnToViewMode(page);
      const stepFwd = page.getByRole('button', { name: /後へ進む/ }).first();
      const stepBack = page.getByRole('button', { name: /前へ戻る/ }).first();
      const cur = page.getByTestId('timeline-current');
      const fwdVisible = await stepFwd.isVisible().catch(() => false);
      if (fwdVisible) {
        const diagSeen: number[] = [];
        const timeSeen: number[] = [];
        const parseYear = (t: string): number => {
          const m = t.match(/-?\d+/);
          return m ? Number(m[0]) : Number.NaN;
        };
        for (let i = 0; i < 14; i += 1) {
          await stepFwd.click().catch(() => undefined);
          await page.waitForTimeout(80);
          const t = ((await cur.textContent().catch(() => '')) ?? '').trim();
          if (/NaN|Infinity|undefined/.test(t)) record('timeline-step-malformed', `fwd ${i} current="${t}"`);
          const y = parseYear(t);
          if (Number.isFinite(y)) timeSeen.push(y);
          await checkCamera(page, `scrub-fwd-${i}`);
          // 診断のパネルを開け閉めするので、4 回に 1 回だけ見る。
          if (i % 4 === 0) {
            const dc = await diagFeatureCount(page);
            if (!Number.isFinite(dc) || dc < 0) record('scrub-diag-bad', `fwd ${i}: diag-count=${dc}`);
            else diagSeen.push(dc);
            await activeFeature(page);
          }
        }
        for (let i = 0; i < 14; i += 1) {
          await stepBack.click().catch(() => undefined);
          await page.waitForTimeout(80);
          const t = ((await cur.textContent().catch(() => '')) ?? '').trim();
          if (/NaN|Infinity|undefined/.test(t)) record('timeline-step-malformed', `back ${i} current="${t}"`);
          if (i % 6 === 0) await checkCamera(page, `scrub-back-${i}`);
        }
        // 進めているあいだ、年は減らない（端で止まるのは可）。
        let regressions = 0;
        for (let i = 1; i < timeSeen.length; i += 1) {
          const prev = timeSeen[i - 1];
          const c2 = timeSeen[i];
          if (prev !== undefined && c2 !== undefined && c2 < prev) regressions += 1;
        }
        if (regressions > 0) record('scrub-non-monotone', `fwd time regressed ${regressions}×: ${JSON.stringify(timeSeen)}`);
        record('scrub-diag-samples', `diag counts during scrub: ${JSON.stringify(diagSeen)}`);
        await shot(page, 'time-scrubbed');
      } else {
        record('timeline-step-missing', 'step-forward button not visible');
      }
      await returnToViewMode(page);
      await showSidebarTab(page, 'properties');
      await checkAnchorOrdering(page, 'after-scrub');

      // F. 保存の印（ネイティブのダイアログは開かない）。
      const unsavedNow = await diagUnsaved(page);
      if (unsavedNow !== 'あり') record('expected-dirty', `after edits unsaved="${unsavedNow}" (expected あり)`);
      await returnToViewMode(page);
      await checkFileMenu(page);

      const finalList = await checkParity(page, 'final');
      await checkCamera(page, 'final');
      await activeFeature(page);
      const finalTime = await diagCurrentTime(page);
      record('final', `final list=${finalList} current-time="${finalTime}"`);
      await shot(page, 'final');

      console.log(`BUGHUNT_SUMMARY: ${JSON.stringify(anomalies)}`);
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });

  // 結合と所属変更の取り消し・やり直しを、途中でメニューや診断のパネルを開かずに確かめる。
  test('explore-t2-r1-iso: merge op∘逆op and reparent op∘逆op using only live history hooks (no menu nav between ops)', async () => {
    test.setTimeout(600_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    const { anomalies: isoAnoms, record: rec } = createExploration('t2-1');
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const inputLayer = page.getByTestId('map-input-layer');
      const box = await inputLayer.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;

      const listCount = async (): Promise<number> => {
        await returnToViewMode(page);
        await showSidebarTab(page, 'features');
        return listedFeatureCount(page);
      };
      const canRedo = page.getByTestId('app-can-redo');
      const r = async (): Promise<string> => ((await canRedo.textContent()) ?? '').trim();

      // 結合。縦に貫く切り線の下端まで地図に収まるように、大きさを縮める。
      const mHalf = fitHalf(b, 100, {
        avoidTopChrome: true,
        pierceExtra: 45,
        min: 45,
        name: 'iso-merge-base',
      });
      const mReach = mHalf + 45;
      const mScene = placeSquareScene(b, {
        fx: 0.5,
        fy: 0.5,
        half: mHalf,
        pierce: mReach,
        avoidTopChrome: true,
        name: 'iso-merge-base',
      });
      const mx = mScene.cx;
      const my = mScene.cy;
      const mPick = Math.max(6, Math.round(mHalf * 0.45));
      const base = await tryCommitSquareFace(page, record, mx, my, mHalf, { name: 'iso-merge-base' });
      expect(base).toBe('committed');
      let splitOk = false;
      if (await armEditTool(page, 'knife')) {
        const sr = await knifeSplitVertical(page, mx, my, mReach, 'iso-half');
        splitOk = sr === 'split';
        await clearStuckModals(page, 'iso-after-split');
      }
      expect(splitOk, 'iso merge prep must commit').toBe(true);
      if (!splitOk) {
        rec('iso-merge-prep-failed', 'could not split base for merge probe');
      } else {
        const afterSplit = await listCount();
        rec('iso-after-split-count', `count after split = ${afterSplit}`);
        if (await armEditTool(page, 'merge')) {
          await page.mouse.click(mx - mPick, my);
          await page.waitForTimeout(70);
          await page.mouse.click(mx + mPick, my);
          await page.waitForTimeout(120);
          const mc = page.getByTestId('merge-confirm');
          if ((await mc.isVisible().catch(() => false)) && (await mc.isEnabled().catch(() => false))) {
            await mc.click().catch(() => undefined);
            await page.waitForTimeout(220);
            await confirmMergeOptions(page);
            await clearStuckModals(page, 'iso-after-merge');
            const afterMerge = await listCount();
            rec('iso-after-merge-count', `count after merge = ${afterMerge}`);
            expect(afterMerge, 'iso merge count').toBe(afterSplit - 1);
            await stepExplorationHistory(page, 'undo', COMMAND_LABEL_TEXT.merge);
            const afterUndo = await listedFeatureCount(page);
            expect(afterUndo, 'iso-merge-undo-count').toBe(afterSplit);
            expect(await r(), 'iso-merge-redo-unavailable').toBe('1');
            await stepExplorationHistory(page, 'redo', COMMAND_LABEL_TEXT.merge);
            expect(await listedFeatureCount(page), 'iso-merge-redo-count').toBe(afterMerge);
          } else {
            rec('iso-merge-not-confirmable', 'merge-confirm not enabled in iso probe');
          }
        }
      }

      // 所属変更。左右の面が日付変更線をまたぐと、反対の端の面と世界座標で重なって確定が止まる。そのため、真ん中の
      // 面の左右に残る幅に、世界の範囲内に収まるよう配置する。
      const laneRoom = Math.floor(
        (mx - mHalf - 20 - (worldBand(b).left + SCENE_MARGIN)) / 2,
      );
      const pHalf = Math.min(
        fitHalf(b, 130, { avoidTopChrome: false, min: 45, name: 'iso-rp-parent' }),
        laneRoom,
      );
      const pScene = placeSquareScene(b, {
        fx: 0,
        fy: 0.35,
        half: pHalf,
        avoidTopChrome: false,
        name: 'iso-rp-parent',
      });
      const pcx = pScene.cx;
      const pcy = pScene.cy;
      const pChildHalf = Math.max(12, Math.round((34 * pHalf) / 130));
      const par = await commitExplorationFace(page, rec, pcx, pcy, pHalf, { name: 'iso-rp-parent' });
      // 右の面を作ると選択が移るので、左の面の id を先に控える。
      const leftParentId = par === 'committed' ? await activeFeature(page) : '';
      if (par === 'committed') expect(leftParentId).not.toBe('');
      // 下位領域を受け取る、もう 1 つの独立した面。
      const qScene = placeSquareScene(b, {
        fx: 1,
        fy: 0.35,
        half: pHalf,
        avoidTopChrome: false,
        name: 'iso-rp-parent2',
      });
      const qcx = qScene.cx;
      const qcy = qScene.cy;
      if (par === 'conflict') await page.getByTestId('conflict-cancel').click();
      const par2 = await commitExplorationFace(page, rec, qcx, qcy, pHalf, { name: 'iso-rp-parent2' });
      const rightParentId = par2 === 'committed' ? await activeFeature(page) : '';
      if (par2 === 'committed') {
        expect(rightParentId).not.toBe('');
        expect(rightParentId).not.toBe(leftParentId);
      }
      if (par2 === 'conflict') await page.getByTestId('conflict-cancel').click();
      let child: 'committed' | 'rejected' | 'conflict' = 'rejected';
      if (par === 'committed' && par2 === 'committed') {
        child = await commitExplorationFace(page, rec, pcx, pcy, pChildHalf, { parentId: leftParentId, name: 'iso-rp-child' });
        if (child === 'conflict') await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      }
      expect(par, 'iso source parent must commit').toBe('committed');
      expect(par2, 'iso receiver must commit').toBe('committed');
      expect(child, 'iso child must commit').toBe('committed');
      if (child !== 'committed' || par2 !== 'committed') {
        rec('iso-reparent-prep', `prep incomplete: parent=${par} parent2=${par2} child=${child}`);
      } else {
        const childId = await activeFeature(page);
        expect(childId).not.toBe(leftParentId);
        expect(childId).not.toBe(rightParentId);
        const beforeRp = await listCount();
        if (await armEditTool(page, 'reparent')) {
          await setExplorationDepth(page, 1);
          await page.mouse.click(pcx, pcy); // 対象 = 下位領域
          await page.waitForTimeout(90);
          const tgt = ((await page.getByTestId('reparent-target').textContent().catch(() => '')) ?? '').trim();
          await page.mouse.click(qcx, qcy); // 新しい上位領域 = もう 1 つの面
          await page.waitForTimeout(120);
          const np = ((await page.getByTestId('reparent-parent').textContent().catch(() => '')) ?? '').trim();
          const confirm = page.getByTestId('reparent-confirm');
          const enabled = (await confirm.isVisible().catch(() => false)) && (await confirm.isEnabled().catch(() => false));
          rec('iso-reparent-state', `target="${tgt}" newParent="${np}" enabled=${enabled}`);
          expect(tgt, 'iso child selected').toBe(childId);
          expect(np, 'iso receiver selected').toBe(rightParentId);
          expect(enabled, 'iso reparent confirmable').toBe(true);
          if (enabled) {
            expect(await commitExplorationReparent(page, rec), 'iso reparent committed').toBe(true);
            const afterRp = await listCount();
            expect(afterRp, 'iso reparent: receiver gains a direct domain, source becomes one face').toBe(beforeRp);
            await stepExplorationHistory(page, 'undo', COMMAND_LABEL_TEXT.affiliation);
            expect(await listedFeatureCount(page), 'iso-reparent-undo').toBe(beforeRp);
            expect(await r()).toBe('1');
            await stepExplorationHistory(page, 'redo', COMMAND_LABEL_TEXT.affiliation);
            expect(await listedFeatureCount(page), 'iso-reparent-redo').toBe(afterRp);
          } else {
            rec('iso-reparent-not-enabled', `confirm not enabled target="${tgt}" newParent="${np}"`);
            await page.getByTestId('reparent-cancel').click().catch(() => undefined);
          }
        }
      }

      console.log(`BUGHUNT_ISO_SUMMARY: ${JSON.stringify(isoAnoms)}`);
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });

  // 取り消しとやり直しのあいだに、見るだけの診断のパネルを開いて閉じても、やり直しが残る。
  test('explore-t2-r1-modal-redo: a read-only diagnostics modal between undo and redo must NOT clear the redo stack', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    const { anomalies: out, record: rec } = createExploration('t2-1');
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const inputLayer = page.getByTestId('map-input-layer');
      const box = await inputLayer.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const canRedo = page.getByTestId('app-can-redo');
      const r = async (): Promise<string> => ((await canRedo.textContent()) ?? '').trim();
      const count = async (): Promise<number> => {
        await returnToViewMode(page);
        await showSidebarTab(page, 'features');
        return listedFeatureCount(page);
      };

      await tryCommitSquareFace(page, record, cx - 120, cy, 60, { name: 'mr-a' });
      await tryCommitSquareFace(page, record, cx + 120, cy, 60, { name: 'mr-b' });
      const afterCommits = await count();
      rec('mr-after-commits', `count=${afterCommits}`);

      await armEditTool(page, 'select');
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(200);
      const afterUndo = await listedFeatureCount(page);
      const redoBeforeModal = await r();
      rec('mr-after-undo', `count=${afterUndo} canRedo=${redoBeforeModal}`);
      expect(redoBeforeModal).toBe('1');

      if (await clickMenuCommand(page, 'help', 'help.diagnostics')) {
        await expect(page.getByTestId('diagnostics-panel')).toBeVisible();
        await page.getByTestId('diagnostics-panel-close').click().catch(() => undefined);
        await page.keyboard.press('Escape').catch(() => undefined);
      }
      const redoAfterModal = await r();
      rec('mr-after-modal', `canRedo after open/close diagnostics=${redoAfterModal}`);
      expect(redoAfterModal, 'mr-modal-cleared-redo').toBe('1');

      await armEditTool(page, 'select');
      await page.keyboard.press('Control+y');
      await page.waitForTimeout(200);
      const afterRedo = await listedFeatureCount(page);
      rec('mr-after-redo', `count=${afterRedo} (expected ${afterCommits})`);
      expect(afterRedo, 'mr-redo-failed-after-modal').toBe(afterCommits);

      console.log(`BUGHUNT_MODAL_REDO_SUMMARY: ${JSON.stringify(out)}`);
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });

  // 上位領域の内側に収まる下位領域を足しても、重なりの解決のダイアログは出ない。
  test('explore-t2-r1-nested-add: a strictly-inset child face inside its chosen parent should commit without a conflict modal', async () => {
    test.setTimeout(300_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    const { anomalies: out, record: rec } = createExploration('t2-1');
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const inputLayer = page.getByTestId('map-input-layer');
      const box = await inputLayer.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;

      // 大きさは地図に収まる値まで縮め、内側の面も同じ比で縮める。
      const naHalf = fitHalf(b, 180, { avoidTopChrome: false, min: 80, name: 'na-parent' });
      const naScene = placeSquareScene(b, {
        fx: 0.5,
        fy: 0.5,
        half: naHalf,
        avoidTopChrome: false,
        name: 'na-parent',
      });
      const naChildHalf = Math.max(12, Math.round((50 * naHalf) / 180));
      const parent = await tryCommitSquareFace(page, record, naScene.cx, naScene.cy, naHalf, { name: 'na-parent' });
      rec('na-parent', `parent outcome=${parent}`);

      await armAddAreaTool(page);
      await placeVertices(page, squareCorners(naScene.cx, naScene.cy, naChildHalf));
      const complete = page.getByTestId('add-complete');
      await complete.click();
      if ((await page.getByTestId('add-rejected').count()) > 0) {
        const m = ((await page.getByTestId('add-rejected').textContent()) ?? '').trim();
        rec('na-child-rejected', `inset child rejected before save: ${m}`);
        await page.getByTestId('add-rejected-dismiss').click().catch(() => undefined);
      } else {
        // 最後の候補を選ぶ。
        const sel = page.getByTestId('add-parent');
        if ((await sel.count()) > 0) {
          const vals = await sel.locator('option').evaluateAll((els) =>
            (els as HTMLOptionElement[]).map((o) => o.value).filter((v) => v !== ''),
          );
          const last = vals[vals.length - 1];
          rec('na-parent-options', `parent options=${JSON.stringify(vals)}`);
          if (last !== undefined) await sel.selectOption(last).catch(() => undefined);
        } else {
          rec('na-parent-select-missing', 'add-parent select not present');
        }
        await page.getByTestId('add-name').fill('na-child').catch(() => undefined);
        await page.getByTestId('add-save').click();
        await page.waitForTimeout(220);
        const conflict = (await page.getByTestId('conflict-modal-root').count()) > 0;
        if (conflict) {
          const txt = ((await page.getByTestId('conflict-modal-root').textContent().catch(() => '')) ?? '').trim();
          rec('na-child-conflict', `strictly-inset child add surfaced conflict modal: "${txt.slice(0, 240)}"`);
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        } else {
          const active = ((await page.getByTestId('app-active-feature').textContent().catch(() => '')) ?? '').trim();
          rec('na-child-committed', `inset child committed cleanly; active="${active}"`);
        }
      }
      await page.screenshot({ path: resolve(shotDir, 't2-1-14-nested-add-probe.png') }).catch(() => undefined);

      console.log(`BUGHUNT_NESTED_ADD_SUMMARY: ${JSON.stringify(out)}`);
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});
