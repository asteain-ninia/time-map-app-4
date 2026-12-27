// 増分 4 の探索的バグ狩り（実装計画 §4 の末尾 / §0.3）。
//
// **実データのコピーで仮名を 30 件連続で改名する。** 掃くのは 3 つ:
//   ① 深さの自動追従で地図が飛ばないか（＝「必ず描く」でカメラが暴れないか）
//   ② Ctrl+Z が 1 件ずつ戻るか
//   ③ 5,000 行の合成データで固まらないか
//
// **`[異常]` が出たら落ちる形**（増分 2・3 の作法）。探索なので途中で止めず、観察を
// 集めてから最後にまとめて判定する。
//
// ⚠️ 正準ファイルはアプリで直接開かない（教訓 5.48）。必ず一時コピーを開く。

import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { test, expect, type Page } from '@playwright/test';

import {
  enterEditMode,
  launchAppWithProject,
  listedFeatureCount,
  loadSyntheticProject,
  launchApp,
} from '../helpers';

const REAL_DATA_FILE = 'derle-world-full-2026-08-16.gimoza';
const dataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'derle-import');
const canonicalPath = join(dataDir, REAL_DATA_FILE);

/** 何件を連続で直すか（実装計画 §4 の「仮名を 30 件連続で改名する」）。 */
const RENAME_COUNT = 30;

/** 仮名に共通の語（「○○付近の領域NN」）と、付け直す名前の頭。 */
const PROVISIONAL_NAME = '付近の領域';
const NEW_NAME = '探索の本名';

interface Finding {
  readonly tag: string;
  readonly detail: string;
}

function makeRecorder(): {
  record: (tag: string, detail: string) => void;
  findings: Finding[];
} {
  const findings: Finding[] = [];
  return {
    record: (tag, detail) => {
      findings.push({ tag, detail });
    },
    findings,
  };
}

/**
 * いまのカメラ（`data-zoom` / `data-pan-x` / `data-pan-y`）。
 * **付いているのは地図の入力層**（`map-input-layer`）で、地図セルではない。
 */
async function camera(page: Page): Promise<{ zoom: string; panX: string; panY: string }> {
  const el = page.getByTestId('map-input-layer');
  return {
    zoom: (await el.getAttribute('data-zoom')) ?? '',
    panX: (await el.getAttribute('data-pan-x')) ?? '',
    panY: (await el.getAttribute('data-pan-y')) ?? '',
  };
}

test.describe('増分 4 の探索 — 実データで仮名を 30 件連続で直す', () => {
  test.skip(
    !existsSync(canonicalPath),
    `実データが無い (${canonicalPath})。DERLE_TMAP_DIR で置き場を指定する`,
  );

  test('一覧から選んで改名する操作を 30 件続け、カメラと取り消しを掃く', async () => {
    test.setTimeout(900_000);
    const { record, findings } = makeRecorder();

    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-inc4-hunt-'));
    const workingCopy = join(workDir, REAL_DATA_FILE);
    copyFileSync(canonicalPath, workingCopy);
    const canonicalBefore = statSync(canonicalPath);

    const { app, page } = await launchAppWithProject(workingCopy);
    try {
      await enterEditMode(page);

      // 仮名の付いた地物だけに絞る。本名へ直した行は条件から外れるので、いつも条件に
      // 当たる先頭の行を選べばよい（選んでいる間だけ「外」の印を付けて残るので、その行は飛ばす）。
      await page.getByTestId('list-shape-flat').click();
      await page.getByTestId('unified-list-filter').fill(PROVISIONAL_NAME);
      const total = await listedFeatureCount(page);
      if (total < RENAME_COUNT) {
        record('too-few-features', `仮名の地物が ${String(total)} 件しかない（30 件直せない）`);
      }

      const name = page.getByLabel('名前', { exact: true });
      let cameraJumps = 0;
      // **カメラが実際に動いた回数**（手直し F4 の下限）。「暴れていない」だけを見ると
      // カメラが 1 度も動かなくても緑になる ―― 一覧で選ぶ目的は「その地物を見せる」ことで、
      // 動かないのは動きすぎと同じくらいの不具合である。
      let cameraMoves = 0;
      let previous = await camera(page);

      for (let i = 0; i < RENAME_COUNT; i += 1) {
        const row = page
          .locator('[data-testid^="feature-list-item-"]')
          .filter({ hasNot: page.locator('[data-testid^="ledger-outside-filter-"]') })
          .first();
        const id = ((await row.getAttribute('data-testid')) ?? '').replace('feature-list-item-', '');
        await row.click();
        await expect(page.getByTestId('app-active-feature')).toHaveText(id);

        await name.fill(`${NEW_NAME}${String(i).padStart(2, '0')}`);
        await name.press('Enter');
        // 保存した地物が条件に当たる件数から外れるのを待つ。
        await expect.poll(async () => listedFeatureCount(page)).toBe(total - 1 - i);

        // ① カメラが「合わせた」以上に暴れていないか。倍率が桁で変わるのは異常。
        const now = await camera(page);
        const zoomBefore = Number(previous.zoom);
        const zoomNow = Number(now.zoom);
        if (
          Number.isFinite(zoomBefore) &&
          Number.isFinite(zoomNow) &&
          zoomBefore > 0 &&
          (zoomNow / zoomBefore > 100 || zoomBefore / zoomNow > 100)
        ) {
          cameraJumps += 1;
        }
        if (!Number.isFinite(zoomNow) || zoomNow <= 0) {
          record('camera-broken', `${String(i)} 件目でカメラの倍率が ${now.zoom}`);
        }
        if (
          now.zoom !== previous.zoom ||
          now.panX !== previous.panX ||
          now.panY !== previous.panY
        ) {
          cameraMoves += 1;
        }
        previous = now;
      }
      if (cameraJumps > 0) {
        record('camera-jump', `倍率が 100 倍以上動いた選択が ${String(cameraJumps)} 回`);
      }
      if (cameraMoves === 0) {
        record('camera-never-moved', '30 件選んでもカメラが 1 度も動かなかった');
      }

      // ② Ctrl+Z で 1 件ずつ元に戻るか。**押しても選択が変わらない場所**を押してからキーを送る
      // （教訓 5.54: 地図を押すと選択が変わる）。
      await page.getByTestId('statusbar').click();
      for (let i = 1; i <= 3; i += 1) {
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(200);
        const listed = await listedFeatureCount(page);
        const expected = total - RENAME_COUNT + i;
        if (listed !== expected) {
          record('undo-count', `${String(i)} 回取り消した後の仮名の地物が ${String(listed)} 件（${String(expected)} 件のはず）`);
        }
      }

      // 正準ファイルを触っていないこと（教訓 5.48）。
      const canonicalAfter = statSync(canonicalPath);
      if (
        canonicalAfter.size !== canonicalBefore.size ||
        canonicalAfter.mtimeMs !== canonicalBefore.mtimeMs
      ) {
        record('canonical-touched', '正準ファイルが書き換わった');
      }
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }

    // 探索の判定は最後にまとめて（途中で止めない）。
    expect(
      findings.map((f) => `[異常] ${f.tag}: ${f.detail}`),
      '探索で見つけたもの',
    ).toEqual([]);
  });
});

test.describe('増分 4 の探索 — 5,000 行の合成データで固まらないか', () => {
  test('5,000 行を載せて、絞り込み・スクロールが動く', async () => {
    test.setTimeout(600_000);
    const { record, findings } = makeRecorder();
    const { app, page } = await launchApp();
    try {
      const startedAt = Date.now();
      await loadSyntheticProject(page, 5000);
      await expect(page.getByTestId('unified-list-count')).toHaveText('5000件');
      const loadMs = Date.now() - startedAt;
      // 載せるのに時間がかかりすぎると、そのあとの測定は何を測っても意味が無い。
      if (loadMs > 60_000) record('synthetic-load-slow', `5,000 件を載せるのに ${String(loadMs)}ms`);

      // 絞り込み（打鍵ごとに効く）。
      const filterStarted = Date.now();
      await page.getByTestId('unified-list-filter').fill('合成地物01');
      await expect
        .poll(async () => listedFeatureCount(page))
        .toBeLessThan(5000);
      const filterMs = Date.now() - filterStarted;
      if (filterMs > 10_000) record('filter-slow', `絞り込みに ${String(filterMs)}ms`);

      // スクロール（仮想スクロールが効いていれば DOM は増えない）。
      await page.getByTestId('unified-list-filter').fill('');
      await expect(page.getByTestId('unified-list-count')).toHaveText('5000件');
      for (const top of [0, 28 * 1000, 28 * 4000, 0]) {
        await page.getByTestId('ledger-scroller').evaluate((el, y) => {
          el.scrollTop = y;
        }, top);
        await page.waitForTimeout(120);
        const rows = await page.locator('[data-testid^="ledger-row-"]').count();
        if (rows > 20) record('virtual-scroll-broken', `scrollTop=${String(top)} で DOM 行が ${String(rows)}`);
        if (rows === 0) record('virtual-scroll-empty', `scrollTop=${String(top)} で DOM 行が 0`);
      }
    } finally {
      await app.close();
    }
    expect(
      findings.map((f) => `[異常] ${f.tag}: ${f.detail}`),
      '探索で見つけたもの',
    ).toEqual([]);
  });
});
