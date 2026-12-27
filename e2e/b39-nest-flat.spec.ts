// B39（面の下に子を作ると、開き直しのたびに修復を聞かれる）— 2026-11-03 の所有者の裁定
// 「直轄領を 1 つに保つ。2 つ目以降は既存の直轄領から削って作る」を実アプリで固定する。
//
//   - 面の中に 1 人目の子を描いて確定すると、親はその年から集約地物になり［子1, 親 直轄領］になる。
//   - 2 人目以降の既定の上位領域は親（直轄領は候補に出ない）で、直轄領から削って作る。直轄領は 1 つのまま
//     （「直轄領 直轄領」の鎖を作らない）。
//   - 保存して開き直しても修復の板は出ない。親を描いた年と違う年に子を描いても同じ（2 回目の直しを戻させた形）。
//
// 単体（`src/ui/consistency-binding.b39-settle.test.tsx`）は確定の試し当てと読み込みの検査を、ここは実アプリの
// 描く → 保存 → 開き直すの経路を見る。古いファイル（親が形を持ったまま子を持つ形）の修復は
// `src/domain/persistence/repair-leaf-with-children-later.test.ts` が固定する。

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

import {
  addInputLayerBox,
  armAddAreaTool,
  drawFace,
  jumpToYear,
  launchApp,
  leafReport,
  loadProject,
  placeVertices,
  squareCorners,
  type LoadProjectOutcome,
} from './helpers';

interface SavedFeature {
  readonly id: string;
  readonly kind: string;
  readonly parentId?: string;
  readonly directDomain?: true;
  readonly attributes?: { readonly name?: string };
}

/** 書き出したファイルの地物を全部（同じ id は最後に見たもの）拾う。 */
function savedFeatures(path: string): Map<string, SavedFeature> {
  const manifest = JSON.parse(
    strFromU8(unzipSync(new Uint8Array(readFileSync(path)))['manifest.json']!),
  ) as unknown;
  const out = new Map<string, SavedFeature>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const x of node) walk(x);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (
      typeof o['id'] === 'string' &&
      (o['kind'] === 'leaf' || o['kind'] === 'aggregate') &&
      typeof o['attributes'] === 'object'
    ) {
      out.set(o['id'], o as unknown as SavedFeature);
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(manifest);
  return out;
}

/** 開き直す。修復の板が出たら失敗にする（板が出ないことを見る）。 */
async function reopenWithoutRepair(page: Page, path: string): Promise<LoadProjectOutcome> {
  const outcome = await loadProject(page, path);
  await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
  return outcome;
}

/** 親の内側に子を描いて保存する（上位領域の欄の既定のまま）。上位領域の既定を返す。 */
async function drawChild(
  page: Page,
  at: { readonly x: number; readonly y: number; readonly half: number },
  name: string,
): Promise<string> {
  await armAddAreaTool(page);
  await placeVertices(page, squareCorners(at.x, at.y, at.half));
  await page.getByTestId('add-complete').click();
  const select = page.getByTestId('add-parent');
  await expect(select).toBeVisible();
  const defaultParent = await select.inputValue();
  await page.getByTestId('add-name').fill(name);
  await page.getByTestId('add-save').click();
  // 保存は 1 コマ遅れて走る。素性欄が閉じる（＝保存が走り終えた）のを待つ。
  await expect(page.getByTestId('add-property-form')).toHaveCount(0);
  return defaultParent;
}

/** 平らな形（親 →［子…, 直轄領］）で保存されているか。 */
function expectFlat(saved: Map<string, SavedFeature>, parentId: string, childNames: string[]): void {
  expect(saved.get(parentId)?.kind).toBe('aggregate');
  const under = [...saved.values()].filter((f) => f.parentId === parentId);
  expect(under.map((f) => f.attributes?.name ?? '').sort()).toEqual([...childNames, '親 直轄領'].sort());
  expect([...saved.values()].filter((f) => f.directDomain === true)).toHaveLength(1);
}

test.describe('B116 — 面の保存で「描きかけを捨てますか」の板を出さない', () => {
  // 保存は選択を新しい面へ移す。その 1 回の描画だけ「選択は新しい面、下書きはまだある」状態に見えてダイアログが
  // 開き、次の描画で閉じられていた（保存のたびに 40〜50ms。その間キーボード操作の対象がダイアログになり、直後の
  // Ctrl+S を受け付けなかった）。単体テストの環境では 2 つの更新が 1 回にまとまって再現しないので（教訓
  // 5.41）、実アプリでダイアログの出現を数える。
  test('保存を 3 回しても板は 1 度も DOM に現れず、持ち主は modal にならない', async () => {
    const { app, page } = await launchApp();
    try {
      await page.evaluate(() => {
        const seen = { boards: 0, modalOwner: 0 };
        (window as unknown as { __b116: typeof seen }).__b116 = seen;
        const owner = document.querySelector('[data-testid="app-focus-owner"]');
        new MutationObserver(() => {
          if (document.querySelector('[data-testid="add-draft-discard-confirm"]') !== null) seen.boards += 1;
          if (owner?.textContent === 'modal') seen.modalOwner += 1;
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const parentId = await drawFace(page, squareCorners(cx + 60, cy, 150), { name: '親' });
      expect(parentId).not.toBe('');
      await drawChild(page, { x: cx + 10, y: cy - 70, half: 30 }, '子1');
      await drawChild(page, { x: cx + 110, y: cy - 70, half: 30 }, '子2');
      // 板は畳まれたあとの描画より遅れて報せるので、落ち着くまで見張りを動かしておく。
      await page.waitForTimeout(200);
      const seen = await page.evaluate(() => (window as unknown as { __b116: { boards: number; modalOwner: number } }).__b116);
      expect(seen).toEqual({ boards: 0, modalOwner: 0 });
    } finally {
      await app.close();
    }
  });
});

test.describe('B39 — 面の中に子を描くと、確定でその場で平らな形になり、開き直しても修復を聞かれない', () => {
  test('同じ年に子 3 人 → 確定のたびに 親 →［子…, 親 直轄領］。保存 → 開き直しで板は出ない', async () => {
    test.setTimeout(240_000);
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-b39-'));
    const target = join(workDir, 'b39.gimoza');
    const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
    try {
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const parentId = await drawFace(page, squareCorners(cx + 60, cy, 150), { name: '親' });
      expect(parentId).not.toBe('');
      // 既定は 3 人とも親（1 人目で生まれた直轄領は候補に出ない）。
      expect(await drawChild(page, { x: cx + 10, y: cy - 70, half: 30 }, '子1')).toBe(parentId);
      // B589: 深さ 0 のまま子を追加すると、選択を外した後の表示を知らせる。
      await expect(page.getByTestId('statusbar-result')).toContainText('選択を外すと下位領域は見えなくなります。地図の上にある「深さ」を 1 にすると常に表示されます。');
      // 1 人目の確定で、親は形を持つ末端ではなくなる（直轄領が残りの土地を持つ）。
      expect((await leafReport(page, { names: ['親'] })).entries).toHaveLength(0);
      expect((await leafReport(page, { names: ['親 直轄領'] })).entries).toHaveLength(1);
      expect(await drawChild(page, { x: cx + 110, y: cy - 70, half: 30 }, '子2')).toBe(parentId);
      expect(await drawChild(page, { x: cx + 60, y: cy + 70, half: 30 }, '子3')).toBe(parentId);
      const report = await leafReport(page, { names: ['子1', '子2', '子3', '親 直轄領'] });
      expect(report.entries).toHaveLength(4);
      expect(report.maxPairOverlapKm2).toBe(0);

      await page.keyboard.press('Control+s');
      await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
      expect(existsSync(target)).toBe(true);
      expectFlat(savedFeatures(target), parentId, ['子1', '子2', '子3']);

      expect(await reopenWithoutRepair(page, target)).toBe('loaded');
      const reopened = await leafReport(page, { names: ['子1', '子2', '子3', '親 直轄領'] });
      expect(reopened.entries).toHaveLength(4);
      expect(reopened.maxPairOverlapKm2).toBe(0);
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('1000 年に親・1100 年に子1・1200 年に子2 → 保存 → 開き直しで板は出ず、1050 年は親が末端、1100 年から 親 →［子…, 直轄領］', async () => {
    test.setTimeout(240_000);
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-b39y-'));
    const target = join(workDir, 'b39y.gimoza');
    const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
    try {
      await jumpToYear(page, 1000);
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const parentId = await drawFace(page, squareCorners(cx + 60, cy, 150), { name: '親' });
      await jumpToYear(page, 1100);
      expect(await drawChild(page, { x: cx + 10, y: cy - 70, half: 30 }, '子1')).toBe(parentId);
      await jumpToYear(page, 1200);
      expect(await drawChild(page, { x: cx + 110, y: cy - 70, half: 30 }, '子2')).toBe(parentId);

      await page.keyboard.press('Control+s');
      await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
      expect([...savedFeatures(target).values()].filter((f) => f.directDomain === true)).toHaveLength(1);

      // 2 回目の直しでは、この形で開き直しの修復が解けず、読み込みが止まった（再検証 3-1）。
      expect(await reopenWithoutRepair(page, target)).toBe('loaded');
      const names = ['親', '子1', '子2', '親 直轄領'];
      await jumpToYear(page, 1050);
      expect((await leafReport(page, { names })).entries.map((e) => e.name)).toEqual(['親']);
      await jumpToYear(page, 1150);
      const at1150 = await leafReport(page, { names });
      expect(at1150.entries.map((e) => e.name).sort()).toEqual(['子1', '親 直轄領'].sort());
      await jumpToYear(page, 1200);
      const at1200 = await leafReport(page, { names });
      expect(at1200.entries.map((e) => e.name).sort()).toEqual(['子1', '子2', '親 直轄領'].sort());
      expect(at1200.maxPairOverlapKm2).toBe(0);
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('取り消し 1 回で、子を足す前（親が形を持つ末端）に戻る', async () => {
    test.setTimeout(240_000);
    const { app, page } = await launchApp();
    try {
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const parentId = await drawFace(page, squareCorners(cx + 60, cy, 150), { name: '親' });
      expect(await drawChild(page, { x: cx + 10, y: cy - 70, half: 30 }, '子1')).toBe(parentId);
      expect((await leafReport(page, { names: ['親'] })).entries).toHaveLength(0);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+z');
      await expect.poll(async () => (await leafReport(page, { names: ['親', '子1', '親 直轄領'] })).entries.map((e) => e.name)).toEqual(['親']);
    } finally {
      await app.close();
    }
  });
});
