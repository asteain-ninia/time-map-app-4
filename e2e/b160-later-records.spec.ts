// B160 — 所属を変えても、その地物に後の年の記録があると、その年から黙って元の所属へ戻り、行き先の
// 上位領域の下位領域の一覧と食い違っていた（2026-11-08 の 2 回目のバグ狩り 1-1）。
//
// 実データのコピーで、バグ狩りの探針（`hunt1108b-h-cession`・`hunt1108b-h2-later`）の H1・H4・H6・H9 の
// 手順を通す。直す前は、どの形も保存の前の確認が「一覧が食い違っています」を出し、開き直すと修復の板
// （階層の不整合）が出た。ここでは保存の前の確認も修復の板も出ず、移した地物が後の年もそのまま
// 行き先の下に居ることを見る。記録の細かい形は単体（`src/domain/editing/apply-proposal.later-records.test.ts`）。

import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

import {
  clickClearOfStickyBars,
  jumpToYear,
  launchApp,
  leaveViewMode,
  loadProject,
  projectStats,
  type LoadProjectOutcome,
} from './helpers';

const REAL_DATA_FILE = 'derle-world-full-2026-08-16.gimoza';
const dataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'derle-import');
const canonicalPath = join(dataDir, REAL_DATA_FILE);

const NOR = { id: 'agg-03', name: '正統ノル王国' };
const DERE = { id: 'agg-02', name: 'デーレ共和国' };
const RAV = { id: 'agg-01', name: 'ラヴィエンド・ウィル同君王国' };
const PERESSA = { id: 'area-007', name: 'ペレッサ' };
const GAMI = { id: 'area-011', name: 'ガーミアッサ' };
const ESSA = { id: 'area-042', name: 'エッサ大平野' };
const GUSI = { id: 'area-041', name: 'グシアッサ' };
const NEW_PROVINCE = 'ノル南部州';

type Target = { readonly id: string; readonly name: string };
type Destination =
  | { readonly kind: 'existing'; readonly id: string; readonly name: string }
  | { readonly kind: 'create'; readonly name: string };

/**
 * 一覧を絞り込んで、対象の地物の行を表示する。ツリー表示のまま絞り込むと、前に選んだ地物の
 * 上位領域配下の行がすべて並び、目的の行が表示範囲の外に出ることがある（バグ狩りの 1-6）。その場合は
 * フラット表示で探す（フラット表示には集約地物が出ないため、先にツリー表示で探す）。
 */
async function revealRow(page: Page, row: Target): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('list-shape-tree').click();
  await page.getByTestId('unified-list-filter').fill(row.name);
  const item = page.getByTestId(`feature-list-item-${row.id}`);
  if (!(await item.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true).catch(() => false))) {
    await page.getByTestId('list-shape-flat').click();
  }
  await expect(item).toBeVisible();
}

async function selectRow(page: Page, row: Target): Promise<void> {
  await revealRow(page, row);
  await page.getByTestId(`feature-list-item-${row.id}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(row.id);
}

/** 右の欄の「○年に終わったことにする」。影響の板が出たら確定する。 */
async function endHere(page: Page): Promise<void> {
  await page.getByTestId('sidebar-tab-properties').click();
  await clickClearOfStickyBars(page.getByTestId('end-here'));
  const impact = page.getByTestId('end-here-impact');
  if (await impact.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false)) {
    await page.getByTestId('end-here-impact-confirm').click();
    await expect(impact).toHaveCount(0);
  }
}

/** 印を付けた地物の所属を変える。確定の前の板の文を返す。重なりの板が出たら失敗にする。 */
async function reparentMarked(page: Page, targets: readonly Target[], to: Destination): Promise<string> {
  for (const t of targets) {
    await revealRow(page, t);
    await page.getByTestId(`ledger-mark-${t.id}`).check();
  }
  await page.getByTestId('unified-list-filter').fill('');
  await page.getByTestId('list-shape-tree').click();
  const tool = page.getByTestId('tool-edit.reparent');
  if ((await tool.getAttribute('aria-pressed')) !== 'true') await tool.click();
  await page.getByTestId('reparent-confirm').click();
  const dialog = page.getByTestId('reparent-options-dialog');
  await expect(dialog).toBeVisible();
  if (to.kind === 'existing') {
    await page.getByTestId('reparent-parent-existing-pick-filter').fill(to.name);
    await page.getByTestId(`reparent-parent-existing-pick-item-${to.id}`).click();
  } else {
    await page.getByTestId('reparent-parent-create').check();
    await page.getByTestId('reparent-parent-create-name').fill(to.name);
  }
  // 予告の試しが終わるまで待ち、その決定の差分を読む。
  await expect(page.getByTestId('reparent-options-confirm')).toBeEnabled();
  await expect(page.getByTestId('reparent-preview')).not.toContainText('確定前後の記録の差分を確認しています。');
  const preview = (await page.getByTestId('reparent-preview').textContent()) ?? '';
  await page.getByTestId('reparent-options-confirm').click();
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await page.getByTestId('conflict-dialog').count(), '重なりの板が出た').toBe(0);
  await page.getByTestId('tool-edit.select').click();
  return preview;
}

/** 上書き保存する。**保存前の確認が出たら失敗にする**（修正前は「一覧が食い違っています」が表示された）。 */
async function saveWithoutPreSave(page: Page): Promise<void> {
  await page.getByTestId('statusbar').click();
  await page.keyboard.press('Control+s');
  const overwrite = page.getByTestId('overwrite-dialog');
  const preSave = page.getByTestId('pre-save-dialog');
  const result = page.getByTestId('statusbar-result');
  for (let i = 0; i < 150; i += 1) {
    if ((await overwrite.count()) > 0 && (await overwrite.isVisible())) {
      await page.getByTestId('overwrite-confirm').click();
    }
    if ((await preSave.count()) > 0 && (await preSave.isVisible())) {
      throw new Error(`保存の前の確認が出た: ${(await preSave.textContent()) ?? ''}`);
    }
    if (((await result.textContent()) ?? '').includes('保存しました')) return;
    await page.waitForTimeout(400);
  }
  await expect(result).toContainText('保存しました');
}

/** 開き直す。**修復の板・未保存の確認が出たら失敗にする**（inc7-fix2 と同じ形）。 */
async function reopenWithoutBoards(page: Page, path: string): Promise<LoadProjectOutcome> {
  const loading = loadProject(page, path);
  const boards = page.locator('[data-testid="repair-dialog"],[data-testid="unsaved-dialog"]').first();
  const shown = boards
    .waitFor({ state: 'visible', timeout: 30_000 })
    .then(() => 'board' as const)
    .catch(() => 'none' as const);
  const first = await Promise.race([loading, shown]);
  if (first === 'board') throw new Error(`開き直しで板が出た: ${(await boards.textContent()) ?? ''}`);
  return first === 'none' ? loading : first;
}

/** その年の、その地物の上位領域の欄の文字（選んでいる地物が違うときだけ選び直す）。 */
async function parentAt(page: Page, row: Target, year: number): Promise<string> {
  await jumpToYear(page, year);
  if (((await page.getByTestId('app-active-feature').textContent()) ?? '').trim() !== row.id) {
    await selectRow(page, row);
  }
  await page.getByTestId('sidebar-tab-properties').click();
  return ((await page.getByTestId('parent-value').textContent()) ?? '').trim();
}

test.describe('B160 — 実データのコピーで、後の年の記録を持つ地物の所属変更', () => {
  test.skip(!existsSync(canonicalPath), `実データ ${REAL_DATA_FILE} が無い`);

  let dir: string;
  let copy: string;
  let canonicalBefore: Stats;
  test.beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gimoza-b160-'));
    copy = join(dir, REAL_DATA_FILE);
    copyFileSync(canonicalPath, copy);
    canonicalBefore = statSync(canonicalPath);
  });
  test.afterEach(() => {
    // 正本には触っていない（開発ガイド §5.48）。
    const canonicalAfter = statSync(canonicalPath);
    expect(canonicalAfter.size).toBe(canonicalBefore.size);
    expect(canonicalAfter.mtimeMs).toBe(canonicalBefore.mtimeMs);
    rmSync(dir, { recursive: true, force: true });
  });

  async function open(page: Page): Promise<void> {
    expect(await loadProject(page, copy)).toBe('loaded');
    await leaveViewMode(page);
  }

  test('H1: 正統ノル王国を 3400 年で終わらせてから、3200 年にペレッサをデーレ共和国へ移すと、3400 年以降もデーレ共和国の下', async () => {
    test.setTimeout(400_000);
    const { app, page } = await launchApp();
    try {
      await open(page);
      await jumpToYear(page, 3400);
      await selectRow(page, NOR);
      await endHere(page);
      await jumpToYear(page, 3200);
      await selectRow(page, PERESSA);
      const preview = await reparentMarked(page, [PERESSA], { kind: 'existing', id: DERE.id, name: DERE.name });
      // 上位領域を終了させても、下位領域の 3400 年の歴史の錨は増えない（B191）。実際の所属の結果を
      // 以下で確認する。より新しい年の歴史の錨があるケースは H6 で確かめる。
      expect(preview).not.toContain('「正統ノル王国」の0年の記録を変更します。');
      expect(await parentAt(page, PERESSA, 3400)).toBe(DERE.name);
      await saveWithoutPreSave(page);
      expect(await reopenWithoutBoards(page, copy)).toBe('loaded');
      await leaveViewMode(page);
      expect(await parentAt(page, PERESSA, 3400)).toBe(DERE.name);
      expect(await parentAt(page, PERESSA, 3200)).toBe(DERE.name);
    } finally {
      await app.close();
    }
  });

  test('H4: 終わらせてから、3200 年にエッサ大平野とグシアッサで新しい上位領域を作ると、3400 年以降も空にならない', async () => {
    test.setTimeout(400_000);
    const { app, page } = await launchApp();
    try {
      await open(page);
      await jumpToYear(page, 3400);
      await selectRow(page, NOR);
      await endHere(page);
      await jumpToYear(page, 3200);
      await selectRow(page, ESSA);
      await reparentMarked(page, [ESSA, GUSI], { kind: 'create', name: NEW_PROVINCE });
      expect(await parentAt(page, ESSA, 3400)).toBe(NEW_PROVINCE);
      expect(await parentAt(page, GUSI, 3400)).toBe(NEW_PROVINCE);
      await saveWithoutPreSave(page);
      expect(await reopenWithoutBoards(page, copy)).toBe('loaded');
    } finally {
      await app.close();
    }
  });

  test('H6: ペレッサに 3500 年の記録を作ってから、3200 年にデーレ共和国へ移すと、3500 年に元へ戻らない', async () => {
    test.setTimeout(400_000);
    const { app, page } = await launchApp();
    try {
      await open(page);
      await jumpToYear(page, 3500);
      await selectRow(page, PERESSA);
      await page.getByTestId('sidebar-tab-properties').click();
      const anchorCount = (await projectStats(page)).anchorCount;
      await clickClearOfStickyBars(page.getByTestId('create-anchor-here'));
      await expect.poll(async () => (await projectStats(page)).anchorCount).toBeGreaterThan(anchorCount);
      await jumpToYear(page, 3200);
      await reparentMarked(page, [PERESSA], { kind: 'existing', id: DERE.id, name: DERE.name });
      expect(await parentAt(page, PERESSA, 3500)).toBe(DERE.name);
      await saveWithoutPreSave(page);
      expect(await reopenWithoutBoards(page, copy)).toBe('loaded');
    } finally {
      await app.close();
    }
  });

  test('国ごと: 3200 年に正統ノル王国そのものをデーレ共和国へ移すと、王国は残り、州は王国の下のまま（保存して開き直しても）', async () => {
    test.setTimeout(400_000);
    const { app, page } = await launchApp();
    try {
      await open(page);
      await jumpToYear(page, 3200);
      await selectRow(page, NOR);
      const preview = await reparentMarked(page, [NOR], { kind: 'existing', id: DERE.id, name: DERE.name });
      // 押す前の板が、王国 1 件が下位領域ごと移ると言い、王国が消えるとは言わない。
      expect(preview).toMatch(new RegExp(`1 件.*「${DERE.name}」`));
      expect(preview).toMatch(new RegExp(`「${NOR.name}」は、下位領域 [0-9]+ 件ごと移動します`));
      expect(preview).not.toContain('存在しなくなります');
      // 確定した後は、移した王国が選ばれている。
      await expect(page.getByTestId('app-active-feature')).toHaveText(NOR.id);
      const expectWhole = async (): Promise<void> => {
        for (const year of [3200, 3400]) {
          expect(await parentAt(page, NOR, year)).toBe(DERE.name);
          expect(await parentAt(page, PERESSA, year)).toBe(NOR.name);
        }
        expect(await parentAt(page, NOR, 3199)).toBe('最上位');
      };
      await expectWhole();
      await saveWithoutPreSave(page);
      expect(await reopenWithoutBoards(page, copy)).toBe('loaded');
      await leaveViewMode(page);
      await expectWhole();
    } finally {
      await app.close();
    }
  });

  test('H9: 終わらせてから 3200 年に 2 州を同君王国へ移し、取り消すと戻り、やり直すと同じ形で保存できる', async () => {
    test.setTimeout(400_000);
    const { app, page } = await launchApp();
    try {
      await open(page);
      await jumpToYear(page, 3400);
      await selectRow(page, NOR);
      await endHere(page);
      await jumpToYear(page, 3200);
      await selectRow(page, GAMI);
      await reparentMarked(page, [PERESSA, GAMI], { kind: 'existing', id: RAV.id, name: RAV.name });
      expect(await parentAt(page, GAMI, 3400)).toBe(RAV.name);

      await page.getByTestId('statusbar').click();
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
      expect(await parentAt(page, GAMI, 3400)).toBe('最上位');
      expect(await parentAt(page, GAMI, 3200)).toBe(NOR.name);

      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+y');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      expect(await parentAt(page, GAMI, 3400)).toBe(RAV.name);
      await saveWithoutPreSave(page);
      expect(await reopenWithoutBoards(page, copy)).toBe('loaded');
    } finally {
      await app.close();
    }
  });
});
