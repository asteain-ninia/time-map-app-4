// マニュアルの操作の章「歴史の錨」の録画（型は `ops-draw.spec.ts`。部品は `ops.ts`）。
//
// 録り直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/ops-anchor.spec.ts
//
// 筋書き:
//   準備（録画の外）: ops-base を開き、1950 年を表示し、地図を寄せる。
//   録画: 鍵を開ける → 地図でハンガリーを選ぶ（時間軸に 1900 年の錨の印が 1 つ）→ 1949 年へ → 右の欄で名前を
//         打ち替えて［1949年に錨を作って保存］（時間軸の印が 2 つになる）→ ［◀錨］で 1900 年の錨へ（元の名前）
//         → ［錨▶］で 1949 年の錨へ（新しい名前）→ 選びを外す。
//   検査（録画の後）: 名前を付けて保存して読み直し、ハンガリーの錨が 1900 年（元の名前）と 1949 年（新しい名前）の
//         2 本で、形は 2 本とも始まりのファイルと同じで、データ整合性チェックの食い違いが 0。

import { expect } from '@playwright/test';

import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { HUNGARY, OPS_SAMPLE_ID, openOpsBase, saveAsForCheck } from './ops';
import { recordScenario } from './recorder';
import { expectSampleFileClean, readSavedSample, shapeDigest } from './sample';
import { propertyField } from './edit-steps';
import { jumpYear, unlockEditing } from './steps';
import { whenText } from './when';

/** ハンガリーの内側。 */
const IN_HUNGARY = { lon: 19.0, lat: 47.2 } as const;
const OLD_NAME = 'ハンガリー';
const NEW_NAME = 'ハンガリー人民共和国';
const FIRST = 1900;
const CHANGED = 1949;

recordScenario('ops-anchor', {
  prepare: async (page, files) => {
    await openOpsBase(page, files);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const name = propertyField(ctx, 'name');
    const panelBody = page.getByTestId('property-panel-body');
    const current = page.getByTestId('timeline-current');
    ctx.mark('始まりの姿');
    await ctx.pause(1500);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(IN_HUNGARY), { label: '地図でハンガリーを選ぶ' });
    await expect(active).toHaveText(HUNGARY);
    await expect(page.getByTestId('anchor-lane')).toBeVisible();
    await ctx.pause(2500);

    await jumpYear(ctx, CHANGED, { label: `${String(CHANGED)} 年へ` });
    await expect(active).toHaveText(HUNGARY);
    await ctx.pause(800);
    await ctx.scrollUntilVisible(name, panelBody);
    await expect(name).toHaveValue(OLD_NAME);
    await ctx.type(name, NEW_NAME, { label: '名前を打ち替える' });
    const save = page.getByTestId('save-button');
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(CHANGED)));
    await ctx.pause(800);
    await ctx.click(save, { label: `${String(CHANGED)}年に錨を作成して保存` });
    await expect(save).toBeDisabled();
    await ctx.pause(2500);

    // 時間軸の［◀錨］［錨▶］で、錨から錨へ移る。
    await ctx.click(page.getByTestId('rail-prev-anchor'), { label: '前の歴史の錨へ' });
    await expect(current).toHaveText(whenText(FIRST));
    await expect(name).toHaveValue(OLD_NAME);
    await ctx.pause(2500);
    await ctx.click(page.getByTestId('rail-next-anchor'), { label: '次の歴史の錨へ' });
    await expect(current).toHaveText(whenText(CHANGED));
    await expect(name).toHaveValue(NEW_NAME);
    await ctx.pause(2500);

    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(1200);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(CHANGED));
    await saveAsForCheck(page, files);
    const { report, saved, pristine } = readSavedSample(files, OPS_SAMPLE_ID);
    expectSampleFileClean(report);
    const history = saved.histories.find((h) => h.featureId === HUNGARY);
    const anchors = (history?.series.entries ?? []).map((e) => {
      const f = e.anchor.snapshot.features.find((x) => x.id === HUNGARY);
      return [e.start.year, f?.attributes.name, e.end] as const;
    });
    expect(anchors, 'ハンガリーの錨').toEqual([
      [FIRST, OLD_NAME, null],
      [CHANGED, NEW_NAME, null],
    ]);
    // 形は変えていない。
    for (const year of [FIRST, CHANGED - 1, CHANGED, 2000]) {
      expect(shapeDigest(saved, year), `${whenText(year)}の形`).toBe(shapeDigest(pristine, year));
    }
  },
});
