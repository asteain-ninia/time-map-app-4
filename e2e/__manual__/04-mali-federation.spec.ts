// マニュアルの見本 04「マリ連邦（1959〜1960 年）」の録画。型は `01-czechoslovakia.spec.ts` を写した。
//
// 録り直しは 2 行（下絵や `manual/samples/04-mali-federation/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/04-mali-federation.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/04-mali-federation.webm` と、動画の記録 `04-mali-federation.json`、前後のファイル
// `manual/out/04-mali-federation.gimoza` と `04-mali-federation-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 筋書き（`manual/samples/04-mali-federation/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き、1958 年を表示し、地図をフランス共同体に寄せる。鍵を開ける。
//   録画: 1958 年に一覧でセネガル共和国を選んで種別と上位領域を見せる → 1959 年に 2 国に印を付け、所属変更で
//         新しい上位領域「マリ連邦」をフランス共同体の下に作る → 1960 年にセネガルをフランス共同体の下へ移して
//         種別を「共和国」に → スーダン共和国を最上位へ移し（マリ連邦が自動で消える）、名前を「マリ共和国」・
//         種別を「共和国」に → 1959 年と 1960 年を見比べる → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、年ごとの所属・名前・種別と、形が変わっていないことを確かめる。

import { expect } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { leaveViewMode } from '../helpers';
import {
  confirmReparent,
  markInLedger,
  openReparentOptions,
  pickTool,
  propertyField,
  saveProperty,
  typeIntoProperty,
} from './edit-steps';
import { recordScenario } from './recorder';
import {
  childIdsAtTime,
  expectSampleFileClean,
  featuresAtTime,
  openSample,
  publishSampleFiles,
  readSavedSample,
  shapeDigest,
  topLevelIdsAtTime,
  timeDigest,
} from './sample';
import { saveAsFromMenu, stepYear } from './steps';
import { whenText } from './when';

const SAMPLE_ID = '04-mali-federation';
const SAVED_FILE = '04-mali-federation-after.gimoza';
/** `sample.json` の地物の id と名前。 */
const COMMUNAUTE = asFeatureId('communaute');
const COMMUNAUTE_NAME = 'フランス共同体';
const SENEGAL = asFeatureId('senegal');
const SENEGAL_NAME = 'セネガル共和国';
const SUDAN = asFeatureId('sudan');
const SUDAN_NAME = 'スーダン共和国';
/** 録画の中で作る・付け替える名前と種別。 */
const FEDERATION_NAME = 'マリ連邦';
const FEDERATION_KIND = '連邦';
const MALI_NAME = 'マリ共和国';
const REPUBLIC = '共和国';
const AUTONOMOUS = '自治共和国';
const Y1958 = 1958;
const Y1959 = 1959;
const Y1960 = 1960;
/** 地図で押す点（モプティの辺り。スーダン共和国の内陸で、境から十分に内側）。 */
const IN_SUDAN = { lon: -4.0, lat: 15.0 } as const;

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: Y1958, frame: COMMUNAUTE });
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const ledger = page.getByTestId('ledger-scroller');

    // 1. 1958 年の姿。一覧でフランス共同体の下を開き、セネガル共和国を選んで、種別「自治共和国」と上位領域
    //    「フランス共同体」を見せる。地図ではセネガルは集約地物の面の中に描かれ、押すとフランス共同体が選ばれる
    //    （表示の深さ 0）ので、一覧から選ぶ。選ぶと地図がセネガルに寄る（アプリの動き）。
    ctx.mark('1958 年の姿');
    await ctx.pause(2000);
    await ctx.click(page.getByTestId(`ledger-expand-${COMMUNAUTE}`), { label: '一覧で下位領域を開く' });
    await expect(row(SENEGAL)).toBeVisible();
    await expect(row(SUDAN)).toBeVisible();
    await ctx.pause(800);
    await ctx.click(row(SENEGAL), { label: '一覧でセネガル共和国を選ぶ' });
    await expect(active).toHaveText(SENEGAL);
    await ctx.scrollUntilVisible(propertyField(ctx, 'kindLabel'), panelBody, { label: '種別を見せる' });
    await expect(propertyField(ctx, 'kindLabel')).toHaveValue(AUTONOMOUS);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(COMMUNAUTE_NAME);
    await ctx.pause(2000);
    // 一覧でフランス共同体を押して、地図を 2 国の全体に寄せ直してから、選びを外す。
    await ctx.click(row(COMMUNAUTE), { label: '一覧でフランス共同体を選ぶ' });
    await expect(active).toHaveText(COMMUNAUTE);
    await ctx.pause(1500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 2. 1959 年: 2 国に印を付け、所属変更で新しい上位領域「マリ連邦」をフランス共同体の下に作る。
    await stepYear(ctx, 1, Y1959, { label: '1959 年へ' });
    await ctx.pause(1200);
    await markInLedger(ctx, SENEGAL, 1, { label: 'セネガル共和国に印を付ける' });
    await ctx.pause(400);
    await markInLedger(ctx, SUDAN, 2, { label: 'スーダン共和国に印を付ける' });
    await ctx.pause(1000);
    await pickTool(ctx, 'edit.reparent', { label: '所属の道具' });
    await ctx.pause(600);
    await openReparentOptions(ctx, { label: '所属変更を確定' });
    await expect(page.getByTestId('reparent-options-title')).toHaveText(REPARENT_STRINGS.optionsTitleWithCount(2));
    await ctx.pause(1200);
    await ctx.click(page.getByTestId('reparent-parent-create'), { label: '新しい上位領域を作る' });
    await ctx.type(page.getByTestId('reparent-parent-create-name'), FEDERATION_NAME, { label: '名前を打つ' });
    await ctx.type(page.getByTestId('reparent-parent-create-kind'), FEDERATION_KIND, { label: '種別を打つ' });
    await ctx.click(page.getByTestId('reparent-create-terminal-under'), { label: '既存の上位領域の配下にする' });
    const terminalPick = page.getByTestId(`reparent-create-terminal-pick-item-${COMMUNAUTE}`);
    await ctx.scrollUntilVisible(terminalPick, page.getByTestId('reparent-options-body'));
    await ctx.click(terminalPick, { label: 'フランス共同体を選ぶ' });
    await confirmReparent(ctx, [REPARENT_STRINGS.previewCreate(2, FEDERATION_NAME)], { label: '下見を読んで確定' });
    await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation));
    await expect(ledger.getByText(FEDERATION_NAME, { exact: true })).toBeVisible();
    await ctx.pause(2500);

    // 3. 1960 年: セネガルを連邦からフランス共同体の下へ移し（直轄化）、種別を「共和国」にする。
    await stepYear(ctx, 1, Y1960, { label: '1960 年へ' });
    await ctx.pause(1200);
    await markInLedger(ctx, SENEGAL, 1, { label: 'セネガル共和国に印を付ける（1960 年）' });
    await ctx.pause(600);
    await openReparentOptions(ctx, { label: '所属変更を確定（セネガル）' });
    await expect(page.getByTestId('reparent-parent-existing')).toBeChecked();
    await ctx.pause(1000);
    await ctx.click(page.getByTestId(`reparent-parent-existing-pick-item-${COMMUNAUTE}`), {
      label: 'フランス共同体を選ぶ（セネガル）',
    });
    await confirmReparent(ctx, [REPARENT_STRINGS.previewInto(1, COMMUNAUTE_NAME)], {
      label: '下見を読んで確定（セネガル）',
      readMs: 2500,
    });
    await ctx.pause(1200);
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await expect(active).toHaveText(SENEGAL);
    await ctx.pause(600);
    await typeIntoProperty(ctx, 'kindLabel', REPUBLIC, { label: 'セネガルの種別を打つ' });
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(Y1960)), RESULT_STRINGS.done(COMMAND_LABEL_TEXT.editKind), {
      label: 'セネガルの種別を保存',
    });
    await ctx.pause(1800);

    // 4. 1960 年: スーダン共和国を最上位へ移し（独立。マリ連邦は下位領域を失って自動で消える）、
    //    名前を「マリ共和国」、種別を「共和国」にする。
    await markInLedger(ctx, SUDAN, 1, { label: 'スーダン共和国に印を付ける' });
    await ctx.pause(600);
    await pickTool(ctx, 'edit.reparent', { label: '所属の道具（スーダン）' });
    await ctx.pause(600);
    await openReparentOptions(ctx, { label: '所属変更を確定（スーダン）' });
    await ctx.pause(800);
    await ctx.click(page.getByTestId('reparent-parent-none'), { label: '最上位へ' });
    await expect(page.getByTestId('reparent-detach-confirm')).toBeVisible();
    await confirmReparent(
      ctx,
      [REPARENT_STRINGS.previewNone(1), REPARENT_STRINGS.previewAutoRemoved(FEDERATION_NAME, 'この年')],
      { label: '下見を読んで確定（スーダン）', readMs: 3500 },
    );
    await expect(ledger.getByText(FEDERATION_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(1500);
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（スーダン）' });
    await ctx.click(await ctx.mapPoint(IN_SUDAN), { label: '地図でスーダン共和国を選ぶ' });
    await expect(active).toHaveText(SUDAN);
    await ctx.pause(800);
    await typeIntoProperty(ctx, 'name', MALI_NAME, { label: 'スーダンの名前を打つ' });
    await typeIntoProperty(ctx, 'kindLabel', REPUBLIC, { label: 'スーダンの種別を打つ' });
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(Y1960)), '実行しました', {
      label: 'スーダンの名前と種別を保存',
    });
    await expect(row(SUDAN)).toContainText(MALI_NAME);
    await ctx.pause(2000);
    await ctx.press('Escape', { label: '選びを外す（1960 年）' });
    await expect(active).toHaveText('');
    await ctx.pause(800);

    // 5. 1959 年と 1960 年を見比べる。1959 年にはマリ連邦があり、1960 年には無い。
    await stepYear(ctx, -1, Y1959, { label: '1959 年へ戻る' });
    await expect(ledger.getByText(FEDERATION_NAME, { exact: true })).toBeVisible();
    await ctx.pause(2200);
    await stepYear(ctx, 1, Y1960, { label: '1960 年へ進む' });
    await expect(ledger.getByText(FEDERATION_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(2200);

    // 6. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(Y1960));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査）。
    expectSampleFileClean(report);
    const at = (year: number, id: string) => featuresAtTime(saved, year).find((f) => String(f.id) === id);
    // 地物は 4 つ（始まりの 3 つ＋マリ連邦）。
    expect(saved.histories).toHaveLength(4);
    const federation = featuresAtTime(saved, Y1959).find((f) => f.attributes.name === FEDERATION_NAME);
    expect(federation, `${Y1959} 年にマリ連邦がある`).toBeDefined();
    const fedId = String(federation?.id);
    // 1958 年は始まりのファイルと同じ姿。
    expect(timeDigest(saved, Y1958), `${whenText(Y1958)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, Y1958));
    // 1959 年: フランス共同体の下にマリ連邦、その下に 2 国（3 段）。
    expect(federation?.kind).toBe('aggregate');
    expect(federation?.kindLabel).toBe(FEDERATION_KIND);
    expect(childIdsAtTime(saved, Y1959, COMMUNAUTE)).toEqual([fedId]);
    expect(childIdsAtTime(saved, Y1959, asFeatureId(fedId))).toEqual([SENEGAL, SUDAN].sort());
    expect(at(Y1959, SENEGAL)?.kindLabel).toBe(AUTONOMOUS);
    // 1960 年: マリ連邦は無い。セネガルはフランス共同体の下で種別「共和国」、スーダン共和国は最上位で
    // 名前「マリ共和国」・種別「共和国」。
    for (const year of [Y1960, 1970]) {
      expect(featuresAtTime(saved, year).map((f) => String(f.id)), `${year} 年にマリ連邦が無い`).not.toContain(fedId);
    }
    expect(childIdsAtTime(saved, Y1960, COMMUNAUTE)).toEqual([SENEGAL]);
    expect(topLevelIdsAtTime(saved, Y1960)).toEqual([COMMUNAUTE, SUDAN].sort());
    expect(at(Y1960, SENEGAL)?.attributes.name).toBe(SENEGAL_NAME);
    expect(at(Y1960, SENEGAL)?.kindLabel).toBe(REPUBLIC);
    expect(at(Y1960, SUDAN)?.attributes.name).toBe(MALI_NAME);
    expect(at(Y1960, SUDAN)?.kindLabel).toBe(REPUBLIC);
    expect(at(Y1959, SUDAN)?.attributes.name, '1959 年の名前は元のまま').toBe(SUDAN_NAME);
    // フランス共同体は 1960 年の後も残る（セネガルが下にいる）。
    expect(childIdsAtTime(saved, 1970, COMMUNAUTE)).toEqual([SENEGAL]);
    // 2 国の形は変わっていない（どの年も、始まりのファイルの 1958 年と同じ頂点と輪）。
    for (const year of [Y1959, Y1960, 1970]) {
      expect(shapeDigest(saved, year), `${year} 年の形が始まりのファイルと同じ`).toBe(shapeDigest(pristine, Y1958));
    }
  },
  // 通った回だけ、前後のファイルを manual/out/04-mali-federation.gimoza と 04-mali-federation-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
