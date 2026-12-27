// マニュアルの操作の章「新規作成」の録画（型は `ops-draw.spec.ts`。部品は `ops.ts`）。
//
// 録り直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/ops-new.spec.ts
//
// 筋書き:
//   準備（録画の外）: ops-base を開き、1950 年を表示し、地図を寄せる（何かのファイルを開いている所から始める）。
//   録画: ［ファイル］→［新規作成］→ 同梱の出界図だけの、地物の無い白紙になる（題は「（新規・未保存）」）
//         → 地図の右下の［全体］で出界図の全体を見る
//         → 鍵を開けて［ツール］→［設定］→［プロジェクト名］を打って［保存］→ 題にプロジェクト名が出る。
//   検査（録画の後）: 名前を付けて保存して読み直し、地物が 0 で、プロジェクト名が打ったとおりで、
//         データ整合性チェックの食い違いが 0。

import { readFileSync } from 'node:fs';

import { expect } from '@playwright/test';

import { verifySampleBytes } from '../../manual/tools/verify';
import { PROJECT_FIELD_STRINGS } from '../../src/ui/settings/strings';
import { APP_IDENTITY_STRINGS } from '../../src/ui/shell/strings';
import { openOpsBase, saveAsForCheck } from './ops';
import { recordScenario } from './recorder';
import { readProjectFile } from './sample';
import { unlockEditing } from './steps';

const PROJECT_NAME = '練習の世界';

recordScenario('ops-new', {
  prepare: async (page, files) => {
    await openOpsBase(page, files);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const identity = page.getByTestId('app-identity-file');
    ctx.mark('始まりの姿');
    await ctx.pause(1500);
    await ctx.click(page.getByTestId('menu-file'), { label: 'ファイルのメニュー' });
    await ctx.click(page.getByTestId('menu-items-file').locator('[data-command="file.new"]'), { label: '新規作成' });
    await expect(identity).toHaveText(APP_IDENTITY_STRINGS.unsavedNew);
    await expect(page.locator('[data-testid^="feature-list-item-"]')).toHaveCount(0);
    ctx.mark('白紙になった');
    await ctx.pause(2500);
    // 地図は前のファイルの表示状態のままなので、地図の右下の［全体］で同梱の出界図の全体を
    // 表示する。
    const layer = page.getByTestId('map-input-layer');
    await ctx.click(page.getByTestId('map-fit-all'), { label: '全体' });
    await expect.poll(async () => Number(await layer.getAttribute('data-zoom')), { message: '全体を見る縮尺' }).toBeLessThan(10);
    await ctx.pause(3000);

    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.click(page.getByTestId('menu-tools'), { label: 'ツールのメニュー' });
    await ctx.click(page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]'), { label: '設定' });
    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog).toBeVisible();
    await ctx.pause(1500);
    const nameField = page.getByTestId('settings-project').getByLabel(PROJECT_FIELD_STRINGS.projectName, { exact: true });
    await ctx.type(nameField, PROJECT_NAME, { label: 'プロジェクト名を打つ' });
    await ctx.pause(800);
    await ctx.click(page.getByTestId('settings-save'), { label: '設定を保存' });
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('app-identity-world')).toHaveText(PROJECT_NAME);
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await saveAsForCheck(page, files);
    const report = verifySampleBytes(readFileSync(files.savedPath), undefined);
    expect(report.loadError, '読み込み').toBeUndefined();
    expect(report.inconsistencies, 'データ整合性チェックの食い違い').toEqual([]);
    const saved = readProjectFile(files.savedPath);
    expect(saved.histories, '地物').toHaveLength(0);
    expect(saved.uiSettings?.project.projectName, 'プロジェクト名').toBe(PROJECT_NAME);
  },
});
