// マニュアルの操作の章「地物の削除」の録画（型は `ops-draw.spec.ts`。部品は `ops.ts`）。
//
// 録り直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/ops-delete.spec.ts
//
// 筋書き:
//   準備（録画の外）: ops-base を開き、1950 年を表示し、地図を寄せる。
//   録画: 鍵を開ける → 地図でスロバキアを選ぶ → Delete キー → 何が消えるかの確認を読んで、削除を確かめる
//         → 一覧と地図からスロバキアが消える → 1920 年へ移って、前の年からも消えたことを見せる。
//   検査（録画の後）: 名前を付けて保存して読み直し、スロバキアがどの年にも居ず、チェコとハンガリーは
//         始まりのファイルと同じで、データ整合性チェックの食い違いが 0。

import { expect } from '@playwright/test';

import { CZECH, HUNGARY, OPS_SAMPLE_ID, OPS_YEAR, SLOVAKIA, openOpsBase, saveAsForCheck } from './ops';
import { recordScenario } from './recorder';
import { expectSampleFileClean, featuresAtTime, readSavedSample } from './sample';
import { jumpYear, unlockEditing } from './steps';
import { whenText } from './when';

/** スロバキアの内側（バンスカー・ビストリツァの辺り）。 */
const IN_SLOVAKIA = { lon: 19.2, lat: 48.7 } as const;
/** 前の年（削除はすべての年から削除ことを見せる）。 */
const EARLIER = 1920;

recordScenario('ops-delete', {
  prepare: async (page, files) => {
    await openOpsBase(page, files);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const row = page.getByTestId(`feature-list-item-${SLOVAKIA}`);
    ctx.mark('始まりの姿');
    await expect(row).toBeVisible();
    await ctx.pause(1500);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(IN_SLOVAKIA), { label: '地図でスロバキアを選ぶ' });
    await expect(active).toHaveText(SLOVAKIA);
    await ctx.pause(1200);
    await ctx.press('Delete', { label: 'Delete キー' });
    const board = page.getByTestId('delete-impact');
    await expect(board).toBeVisible();
    await ctx.pause(4000);
    await ctx.click(page.getByTestId('delete-impact-confirm'), { label: '確認の板で削除を確かめる' });
    await expect(board).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect(active).toHaveText('');
    ctx.mark('スロバキアが消えた');
    await ctx.pause(2000);
    await jumpYear(ctx, EARLIER, { label: `${String(EARLIER)} 年へ` });
    await expect(row).toHaveCount(0);
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(EARLIER));
    await saveAsForCheck(page, files);
    const { report, saved, pristine } = readSavedSample(files, OPS_SAMPLE_ID);
    expectSampleFileClean(report);
    for (const year of [1900, EARLIER, OPS_YEAR, 2000]) {
      const ids = featuresAtTime(saved, year)
        .map((f) => String(f.id))
        .sort();
      expect(ids, `${whenText(year)}の地物`).toEqual([CZECH, HUNGARY].sort());
      const keep = (p: typeof saved) =>
        JSON.stringify(featuresAtTime(p, year).filter((f) => f.id !== SLOVAKIA).sort((a, b) => a.id.localeCompare(b.id)));
      expect(keep(saved), `${whenText(year)}のチェコとハンガリー`).toBe(keep(pristine));
    }
  },
});
