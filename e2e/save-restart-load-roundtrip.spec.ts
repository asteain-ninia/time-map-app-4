// 保存 → アプリを完全に閉じる → 起動し直す → 読込、の往復を 1 本通す。
//
// 同じプロセスの中で開き直す検査（aggregate-move 等）はあるが、再起動を跨ぐと
// 保存形式の読み書き・所属（集約地物の下位領域）・名前・頂点が全部ファイルだけから
// 復元される。B357（経度の表記）・B396/B428（所属の記録）のように、保存形式を
// 跨いだときにだけ壊れる形はここでしか捕まらない。
//
// 合成データは集約地物（連邦 > 地方 > 州）の階層を持つものを使い、改名を 1 件
// 確定してから保存する。再起動後は同じファイルを読み、規模・頂点（1000/1200/1500 年）・
// 改名した名前・未保存でないこと・修復を聞かれないことを見る。

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { SYNTHETIC_MOVE_IDS as IDS } from '../src/ui/e2e/synthetic-project';
import { OVERWRITE_STRINGS } from '../src/ui/file-ops/strings';
import {
  committedVertices,
  jumpToYear,
  launchApp,
  leaveViewMode,
  loadProject,
  loadSyntheticAggregateMove,
  projectStats,
  type WorldPos,
} from './helpers';
import { FRESH_LAUNCH } from './shared-launch';

const STATUS = 'statusbar-result';
const RENAMED = '往復で残る名前';

/** 頂点を読む地物（集約の下位領域と、外で頂点を共有する隣まで）。 */
const FEATURES = [
  IDS.stateA,
  IDS.stateB,
  IDS.stateC,
  IDS.stateD,
  IDS.neighbour,
  IDS.westLand,
] as const;

type Shapes = Record<string, Record<string, WorldPos>>;

async function shapes(page: Page): Promise<Shapes> {
  const out: Shapes = {};
  for (const id of FEATURES) out[id] = Object.fromEntries(await committedVertices(page, id));
  return out;
}

test.describe('保存 → 再起動 → 読込の往復', { annotation: FRESH_LAUNCH }, () => {
  test('階層・改名・頂点が、アプリを閉じて起動し直して読み込んでも一致する', async () => {
    test.setTimeout(180_000);
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-roundtrip-'));
    const target = join(workDir, 'roundtrip.gimoza');
    try {
      // --- 1 回目の起動: 階層のある合成データを読み、改名して保存する ---
      const first = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
      let statsBefore;
      const shapesBefore: Record<number, Shapes> = {};
      try {
        const { page } = first;
        await loadSyntheticAggregateMove(page);
        await jumpToYear(page, 1200);
        await leaveViewMode(page);

        // 一覧の F2 で連邦（最上位の集約地物）を改名して確定する（名前が保存形式をまたいで
        // 保持されるかを確認する）。
        const row = page.getByTestId(`feature-list-item-${IDS.federation}`);
        await expect(row).toBeVisible();
        await row.click();
        await page.getByTestId('ledger-scroller').press('F2');
        const inline = page.getByTestId(`ledger-name-input-${IDS.federation}`);
        await expect(inline).toBeVisible();
        await inline.fill(RENAMED);
        await inline.press('Enter');
        await expect(row).toContainText(RENAMED);
        await expect(page.getByTestId('app-identity-dirty-slot')).toHaveAttribute(
          'data-dirty',
          'true',
        );

        statsBefore = await projectStats(page);
        // 前提: 集約地物と下位領域の両方がある（所属の往復を見るため）。
        expect(statsBefore.aggregateCount).toBeGreaterThan(0);
        expect(statsBefore.leafCount).toBeGreaterThan(0);
        for (const year of [1000, 1200, 1500]) {
          await jumpToYear(page, year);
          shapesBefore[year] = await shapes(page);
        }
        // 前提: 頂点が実際に読めている（空同士の一致で通らないように）。
        expect(Object.keys(shapesBefore[1200]![IDS.stateA]!).length).toBeGreaterThan(0);

        await jumpToYear(page, 1200);
        await page.keyboard.press('Control+s');
        await expect(page.getByTestId(STATUS)).toContainText(
          OVERWRITE_STRINGS.saved('roundtrip.gimoza'),
        );
        expect(existsSync(target)).toBe(true);
        await expect(page.getByTestId('app-identity-dirty-slot')).toHaveAttribute(
          'data-dirty',
          'false',
        );
      } finally {
        await first.app.close();
      }

      // --- 2 回目の起動: ファイルだけから復元されることを見る ---
      const second = await launchApp();
      try {
        const { page } = second;
        expect(await loadProject(page, target)).toBe('loaded');
        // 修復を聞かれない（保存した形がそのまま読める）。
        await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
        // 規模（歴史・錨・地物・集約/末端の数・名前）が保存前と一致する。
        expect(await projectStats(page)).toEqual(statsBefore);
        // 読み込んだ直後は未保存ではない。
        await expect(page.getByTestId('app-identity-dirty-slot')).toHaveAttribute(
          'data-dirty',
          'false',
        );
        // 改名した名前が一覧に残っている。
        await jumpToYear(page, 1200);
        await expect(page.getByTestId(`feature-list-item-${IDS.federation}`)).toContainText(RENAMED);
        // 頂点が 3 つの年とも保存前と一致する（所属の記録が各年の状態を壊していない）。
        for (const year of [1000, 1200, 1500]) {
          await jumpToYear(page, year);
          expect(await shapes(page), `${String(year)} 年の頂点`).toEqual(shapesBefore[year]);
        }
      } finally {
        await second.app.close();
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
