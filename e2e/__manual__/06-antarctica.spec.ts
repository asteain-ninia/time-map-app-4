// マニュアルの見本 06「南極大陸と南極条約の適用範囲（1961 年の発効）」の録画（型は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/06-antarctica/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/06-antarctica.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/06-antarctica.webm` と動画の記録 `06-antarctica.json`、前後のファイル
// `manual/out/06-antarctica.gimoza` と `06-antarctica-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 筋書き（`manual/samples/06-antarctica/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って一時の置き場で開き、1960 年を表示し、地図を南極大陸に寄せる。
//   録画: 1960 年の姿 → ［180度中心］→ ［0度中心］→ 1961 年 6 月 23 日（発効）へ → 鍵を開ける → ［▱ 面］で南緯 60 度に頂点を 1 つ置き、
//         ［一周の輪郭にする］→ 確定・名前・保存 → 重なりの解決で南極大陸を残す → 一覧で 2 つを対象にし、
//         ［⇄ 所属］で新しい上位領域「南極条約の適用範囲」を作る → 上位領域の作業メモに第 6 条の要点 → 深さ 1 →
//         1960 年 6 月 23 日と 1961 年 6 月 23 日を行き来 → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、適用範囲の下に 2 つの面があり、海の面の穴の縁が大陸の海岸線と同じ
//         頂点を引くこと、1960 年の姿が始まりのファイルと同じこと、データ整合性チェックの食い違いが 0。
//
// 同じ操作の流れは `src/ui/manual-antarctic.test.tsx` が jsdom で通している。面積は読ませない（`sample.json` の notes）。

import { expect } from '@playwright/test';

import { FEATURE_KIND } from '../../src/domain/feature';
import { asFeatureId } from '../../src/domain/ids';
import { POLE_SIDE, RING_KIND, type Ring } from '../../src/domain/ring';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { ADD_STRINGS } from '../../src/ui/add/strings';
import { GUIDE_STRINGS } from '../../src/ui/conflict/strings';
import { LEDGER_STRINGS } from '../../src/ui/discovery/strings';
import { verticesAt } from '../../src/ui/live-lookup';
import { LONGITUDE_SHIFT_TEXT } from '../../src/ui/map/strings';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { confirmReparent, featureIdInLedger, markInLedger, openReparentOptions, pickTool, revealInLedger } from './edit-steps';
import { appendToMemo, raiseDepthToOne } from './memo-display';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  childIdsAtTime,
  expectSampleFileClean,
  featuresAtTime,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  topLevelIdsAtTime,
  timeDigest,
} from './sample';
import { jumpDay, saveAsFromMenu, stepYear, unlockEditing } from './steps';
import { whenText } from './when';

const SAMPLE_ID = '06-antarctica';
const SAVED_FILE = '06-antarctica-after.gimoza';
/** `sample.json` の地物の id。 */
const ANTARCTICA = asFeatureId('antarctica');
/** 録画で作る 2 つの地物。 */
const SEA = { name: '南緯 60 度より南の海と棚氷', kind: '海と棚氷' } as const;
const REGION = { name: '南極条約の適用範囲', kind: '条約の適用範囲' } as const;
const BEFORE = 1960;
/** 南極条約が発効した日。 */
const AFTER = timePointYearMonthDay(1961, 6, 23);
/** 1 年戻したときの歴上点（同じ月日）。 */
const BACK = timePointYearMonthDay(1960, 6, 23);
/** 適用範囲の作業メモに打つ文（`scenario.md`）。 */
const MEMO =
  '南極条約 第 6 条: 条約は南緯 60 度より南の地域（すべての棚氷を含む）に適用する。ただし、その地域の公海での各国の権利には影響しない。1959 年 12 月 1 日署名、1961 年 6 月 23 日発効。';
/** 円の頂点を置く所（グリッドの交点）。 */
const ON_60S = { lon: 60, lat: -60 } as const;

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: BEFORE, frame: ANTARCTICA });
    // 一覧は 3 行が見えれば足りる。「選んだ地物」の欄を広くして、作業メモの欄が収まるようにする。
    await setListHeight(page, 210);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const lonShift = page.getByTestId('longitude-shift');
    const readout = page.getByTestId('center-lon-readout');

    // 1. 1960 年の姿。南極大陸の面だけがある。中心経度を 180 度にしても、極を含む面は切れない。
    ctx.mark('1960 年の姿');
    await ctx.pause(2000);
    const pacific = lonShift.getByRole('button', { name: LONGITUDE_SHIFT_TEXT.presetPacific, exact: true });
    const prime = lonShift.getByRole('button', { name: LONGITUDE_SHIFT_TEXT.presetPrimeMeridian, exact: true });
    await ctx.click(pacific, { label: '180度中心' });
    await expect(readout).toHaveText(`${LONGITUDE_SHIFT_TEXT.readoutPrefix}180°`);
    await ctx.pause(2500);
    await ctx.click(prime, { label: '0度中心' });
    await expect(readout).toHaveText(`${LONGITUDE_SHIFT_TEXT.readoutPrefix}0°`);
    await ctx.pause(1000);

    // 2. 1961 年 6 月 23 日（発効）へ進み、鍵を開ける。
    await jumpDay(ctx, AFTER, { label: '1961 年 6 月 23 日へ' });
    await ctx.pause(800);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);

    // 3. ［▱ 面］で、グリッドに吸着させて南緯 60 度に頂点を 1 つ置き、一周の輪郭にする。
    await pickTool(ctx, 'add.area', { label: '面の道具' });
    const snapButton = page.getByTestId('option-snap-button');
    await ctx.click(snapButton, { label: '吸着を開いてグリッドを入れる' });
    const gridSnap = page.getByTestId('add-grid-snap');
    await ctx.click(gridSnap);
    await expect(gridSnap).toBeChecked();
    await ctx.pause(700);
    await ctx.click(snapButton);
    await expect(gridSnap).toBeHidden();
    await ctx.click(await ctx.mapPoint(ON_60S), { label: '南緯 60 度に頂点を 1 つ置く' });
    await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
    await ctx.pause(1000);
    await ctx.click(page.getByTestId('add-circle-world'), { label: '一周の輪郭にする' });
    await expect(page.getByTestId('option-bar-target')).toContainText(ADD_STRINGS.circlingState(POLE_SIDE.South));
    await ctx.pause(2000);
    await ctx.click(page.getByTestId('add-complete'), { label: '閉じて確定' });
    const form = page.getByTestId('add-property-form');
    await expect(form).toBeVisible();
    await ctx.type(page.getByTestId('add-name'), SEA.name, { label: '海と棚氷の名前' });
    await ctx.type(page.getByTestId('add-kind-label'), SEA.kind);
    await expect(page.getByTestId('add-parent').locator('option:checked')).toHaveText(ADD_STRINGS.parentNone);
    await ctx.click(page.getByTestId('add-save'), { label: '海と棚氷を保存' });

    // 4. 重なりの解決で南極大陸を残す。描いた面から大陸の部分が取り除かれる。
    const dialog = page.getByTestId('conflict-dialog');
    await expect(dialog).toBeVisible();
    await ctx.pause(1200);
    await ctx.click(dialog.getByRole('button', { name: GUIDE_STRINGS.close, exact: true }), { label: '使い方の案内を閉じる' });
    await ctx.pause(800);
    await ctx.click(dialog.locator(`[data-testid^="policy-"][data-testid$="-${ANTARCTICA}"]`), { label: '南極大陸を残す' });
    await ctx.pause(2500);
    await ctx.click(page.getByTestId('conflict-apply'), { label: '重なりの解決を適用' });
    await expect(dialog).toHaveCount(0);
    await expect(form).toHaveCount(0);
    await ctx.pause(1500);

    // 5. 2 つの面を対象にして、新しい上位領域「南極条約の適用範囲」の下へ入れる。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await markInLedger(ctx, ANTARCTICA, 1, { label: '2 つの面を対象にする' });
    // 窓の高さが 800px だと、1 つ目を対象にした後の一覧に行がほとんど見えないので、残りはボタンでまとめて対象にする。
    await ctx.click(page.getByRole('button', { name: LEDGER_STRINGS.markAllVisible, exact: true }));
    await expect(page.getByTestId('ledger-marked-count')).toHaveText(LEDGER_STRINGS.markedCount(2));
    await ctx.pause(500);
    await pickTool(ctx, 'edit.reparent', { label: '所属の道具' });
    await openReparentOptions(ctx, { label: '所属変更を確定' });
    await expect(page.getByTestId('reparent-options-title')).toHaveText(REPARENT_STRINGS.optionsTitleWithCount(2));
    await ctx.click(page.getByTestId('reparent-parent-create'), { label: '新しい上位領域を作る' });
    await ctx.type(page.getByTestId('reparent-parent-create-name'), REGION.name, { label: '適用範囲の名前' });
    await ctx.type(page.getByTestId('reparent-parent-create-kind'), REGION.kind);
    await expect(page.getByTestId('reparent-create-terminal-top')).toBeChecked();
    await confirmReparent(ctx, [REPARENT_STRINGS.previewCreate(2, REGION.name)], { label: '下見を読んで確定', readMs: 2000 });
    await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation));
    await ctx.pause(1500);
    await pickTool(ctx, 'edit.select');
    await ctx.press('Escape');
    await expect(active).toHaveText('');

    // 6. 適用範囲を一覧で選び、作業メモに第 6 条の要点を打って、その日の錨に保存する。
    const region = await featureIdInLedger(ctx, REGION.name);
    await revealInLedger(ctx, region);
    await ctx.click(page.getByTestId(`feature-list-item-${region}`), { label: '一覧で適用範囲を選ぶ' });
    await expect(active).toHaveText(region);
    await ctx.pause(1500);
    await appendToMemo(ctx, MEMO, { label: '作業メモを打つ' });
    await ctx.pause(800);
    const save = page.getByTestId('save-button');
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(AFTER)));
    await ctx.click(save, { label: '錨を上書き保存' });
    await expect(save).toBeDisabled();
    await ctx.pause(1500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(1500);

    // 7. 深さ 1 で、適用範囲の中の大陸と海を分けて見せる。1 年前の同じ月日と行き来する。
    await raiseDepthToOne(ctx);
    await ctx.pause(2000);
    await stepYear(ctx, -1, BACK, { label: '1960 年 6 月 23 日へ戻る' });
    await ctx.pause(2000);
    await stepYear(ctx, 1, AFTER, { label: '1961 年 6 月 23 日へ進む' });
    await ctx.pause(2000);

    // 8. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(AFTER));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    expectSampleFileClean(report);
    // 1961 年 6 月 23 日は 3 つ。最上位は適用範囲だけで、その下に大陸と海と棚氷。前日は大陸だけ。
    const features = featuresAtTime(saved, AFTER);
    const named = (name: string) => {
      const found = features.find((f) => f.attributes.name === name);
      if (found === undefined) throw new Error(`${whenText(AFTER)}に ${name} が無い`);
      return found;
    };
    const region = named(REGION.name);
    const sea = named(SEA.name);
    const land = features.find((f) => f.id === ANTARCTICA);
    expect(features).toHaveLength(3);
    expect(topLevelIdsAtTime(saved, AFTER)).toEqual([String(region.id)]);
    expect(childIdsAtTime(saved, AFTER, region.id)).toEqual([String(ANTARCTICA), String(sea.id)].sort());
    expect([region.kind, region.kindLabel, region.detailDocument]).toEqual([FEATURE_KIND.Aggregate, REGION.kind, MEMO]);
    for (const f of [region, sea]) expect(anchorSpans(saved, String(f.id))).toEqual([[whenText(AFTER), null]]);
    expect(featuresAtTime(saved, timePointYearMonthDay(1961, 6, 22)).map((f) => String(f.id))).toEqual([ANTARCTICA]);
    // 海の面は南緯 60 度の円で、穴の縁は大陸と島の輪郭と同じ頂点を引く。
    if (sea.kind !== FEATURE_KIND.Leaf || land?.kind !== FEATURE_KIND.Leaf) throw new Error('面ではない');
    const outer = sea.shape.rings.filter((r) => r.kind === RING_KIND.Territory);
    expect(outer.map((r) => [r.circlingSide, r.vertexIds.length])).toEqual([[POLE_SIDE.South, 1]]);
    expect(verticesAt(saved, AFTER).byId.get(outer[0]!.vertexIds[0]!)?.coordinate.lat).toBe(ON_60S.lat);
    const ids = (rings: readonly Ring[]) => rings.flatMap((r) => r.vertexIds.map(String)).sort();
    expect(ids(sea.shape.rings.filter((r) => r.kind === RING_KIND.Hole)), '海の穴の縁と大陸の輪郭').toEqual(ids(land.shape.rings));
    // 1960 年の姿は始まりのファイルと同じ。
    expect(timeDigest(saved, BEFORE), `${whenText(BEFORE)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, BEFORE));
  },
  // 通った回だけ、前後のファイルを manual/out/06-antarctica.gimoza と 06-antarctica-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
