// マニュアルの操作の章「面・線・点を描く」の録画（型は `01-czechoslovakia.spec.ts`。部品は `ops.ts`）。
//
// 録り直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/ops-draw.spec.ts
// 出力は `manual/dist/videos/ops-draw.webm` と動画の記録 `ops-draw.json`。サイトは続けて `npm run manual:site`。
//
// 筋書き:
//   準備（録画の外）: ops-base（チェコ・スロバキア・ハンガリー）を開き、1950 年を表示し、地図を寄せる。
//   録画: 鍵を開ける → ［▱ 面］で空いた陸に 5 点を打って［閉じて確定］→ 名前と種別を打って［保存］
//         → ［╱ 線］で 3 点を打って［線を確定］→ 名前を打って［保存］→ ［· 点］で 1 点を打って［点を確定］
//         → 名前を打って［保存］→ 選びを外す。
//   検査（録画の後）: 名前を付けて保存して読み直し、面（頂点 5）・線（頂点 3）・点が 1950 年から居て、
//         元の 3 つの国は始まりのファイルと同じで、データ整合性チェックの食い違いが 0。

import { expect } from '@playwright/test';

import { FEATURE_KIND, type Feature } from '../../src/domain/feature';
import { OPS_FEATURES, OPS_SAMPLE_ID, OPS_YEAR, drawShape, openOpsBase, saveAsForCheck } from './ops';
import { recordScenario } from './recorder';
import { expectSampleFileClean, featuresAtTime, readSavedSample } from './sample';
import { unlockEditing } from './steps';
import { whenText } from './when';

/** 面の 5 点（今のオーストリアの辺り。チェコ・スロバキア・ハンガリーの境から離した空いた陸）。 */
const AREA = [
  { lon: 13.2, lat: 47.6 },
  { lon: 14.5, lat: 48.25 },
  { lon: 15.9, lat: 48.25 },
  { lon: 15.9, lat: 47.3 },
  { lon: 14.4, lat: 46.9 },
] as const;
const AREA_NAME = 'オーストリア';
const AREA_KIND = '国';
/** 線の 3 点（ウィーンの辺りからブルノの辺りを通って北へ。線は面の上を通ってよい）。 */
const LINE = [
  { lon: 16.4, lat: 48.2 },
  { lon: 16.6, lat: 49.2 },
  { lon: 17.2, lat: 50.1 },
] as const;
const LINE_NAME = '琥珀の道';
const LINE_KIND = '街道';
/** 点（プラハの辺り。チェコの面の内側。点は面の上に置いてよい）。 */
const POINT = { lon: 14.42, lat: 50.08 } as const;
const POINT_NAME = 'プラハ';
const POINT_KIND = '都市';

recordScenario('ops-draw', {
  prepare: async (page, files) => {
    await openOpsBase(page, files);
  },
  act: async (ctx) => {
    const { page } = ctx;
    ctx.mark('始まりの姿');
    await ctx.pause(1500);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);

    await drawShape(ctx, 'add.area', AREA, {
      name: AREA_NAME,
      kindLabel: AREA_KIND,
      toolLabel: '面の道具',
      placeLabel: '面の頂点を打つ',
      completeLabel: '閉じて確定',
      nameLabel: '面の名前を打つ',
      saveLabel: '面を保存',
    });
    await ctx.pause(1500);

    await drawShape(ctx, 'add.line', LINE, {
      name: LINE_NAME,
      kindLabel: LINE_KIND,
      toolLabel: '線の道具',
      placeLabel: '線の頂点を打つ',
      completeLabel: '線を確定',
      nameLabel: '線の名前を打つ',
      saveLabel: '線を保存',
    });
    await ctx.pause(1500);

    await drawShape(ctx, 'add.point', [POINT], {
      name: POINT_NAME,
      kindLabel: POINT_KIND,
      toolLabel: '点の道具',
      placeLabel: '点を打つ',
      completeLabel: '点を確定',
      nameLabel: '点の名前を打つ',
      saveLabel: '点を保存',
    });
    await ctx.pause(1500);

    await ctx.press('Escape', { label: '選びを外す' });
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    await ctx.pause(1500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(OPS_YEAR));
    await saveAsForCheck(page, files);
    const { report, saved, pristine } = readSavedSample(files, OPS_SAMPLE_ID);
    expectSampleFileClean(report);
    const byName = (features: readonly Feature[], name: string): Feature | undefined =>
      features.find((f) => f.attributes.name === name);
    const now = featuresAtTime(saved, OPS_YEAR);
    const area = byName(now, AREA_NAME);
    expect(area?.kind, '描いた面').toBe(FEATURE_KIND.Leaf);
    if (area?.kind === FEATURE_KIND.Leaf) {
      expect(area.shape.rings.map((r) => r.vertexIds.length), '面の輪と頂点の数').toEqual([AREA.length]);
      expect(area.kindLabel).toBe(AREA_KIND);
    }
    const line = byName(now, LINE_NAME);
    expect(line?.kind, '描いた線').toBe(FEATURE_KIND.Line);
    if (line?.kind === FEATURE_KIND.Line) expect(line.vertexIds).toHaveLength(LINE.length);
    expect(byName(now, POINT_NAME)?.kind, '置いた点').toBe(FEATURE_KIND.Point);
    // 描いた 3 つは 1950 年から居る（前の年には居ない）。
    const before = featuresAtTime(saved, OPS_YEAR - 1).map((f) => f.attributes.name);
    for (const name of [AREA_NAME, LINE_NAME, POINT_NAME]) expect(before, `${name}は${whenText(OPS_YEAR - 1)}には居ない`).not.toContain(name);
    // 元の 3 つの国は変わっていない。
    const pick = (features: readonly Feature[]) =>
      JSON.stringify(features.filter((f) => (OPS_FEATURES as readonly string[]).includes(f.id)).sort((a, b) => a.id.localeCompare(b.id)));
    expect(pick(now), '元の 3 つの国').toBe(pick(featuresAtTime(pristine, OPS_YEAR)));
  },
});
