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
//   準備（録画の外）: 始まりのファイルを作って開き、1958 年 11 月 25 日（2 国とも自治共和国になった後）を
//         表示し、地図をフランス共同体に寄せる。鍵を開ける。
//   録画: その日に一覧でセネガル共和国を選んで種別と上位領域を見せる → 1959 年 4 月 4 日に 2 国に印を付け、
//         所属変更で新しい上位領域「マリ連邦」をフランス共同体の下に作る → 1960 年 8 月 20 日にセネガルを
//         フランス共同体の下へ移して種別を「共和国」に → 1960 年 9 月 22 日にスーダン共和国を最上位へ移し
//         （マリ連邦が自動で消える）、名前を「マリ共和国」・種別を「共和国」に
//         → 1959 年 9 月 22 日と 1960 年 9 月 22 日を見比べる → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、歴上点ごとの所属・名前・種別と、形が変わっていないことを確かめる。

import { expect } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { jumpControls, leaveViewMode } from '../helpers';
import { RAIL_STRINGS } from '../../src/ui/timeline/rail-strings';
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
import { jumpDay, saveAsFromMenu, stepYear } from './steps';
import { whenText, type When } from './when';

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
/** セネガル共和国ができた日（スーダン共和国は前日）。録画の始まり。 */
const START = timePointYearMonthDay(1958, 11, 25);
/** マリ連邦が成立した日。 */
const FEDERATION_FROM = timePointYearMonthDay(1959, 4, 4);
/** セネガルが連邦から脱退した日。 */
const SENEGAL_LEAVES = timePointYearMonthDay(1960, 8, 20);
/** スーダン共和国がマリ共和国と改称し、共同体から脱退すると決めた日。 */
const MALI_FROM = timePointYearMonthDay(1960, 9, 22);
/** 1 年戻したときの歴上点（同じ月日）。 */
const BACK = timePointYearMonthDay(1959, 9, 22);
/** 地図で押す点（モプティの辺り。スーダン共和国の内陸で、境から十分に内側）。 */
const IN_SUDAN = { lon: -4.0, lat: 15.0 } as const;

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    // 2 国の始まりは 1958 年 11 月なので、1958 年（年だけ）の表示ではまだ存在しない。
    // 開いてから月日まで指定して 1958 年 11 月 25 日へ動かし、地図をフランス共同体に寄せる。
    await openSample(page, files, { sampleId: SAMPLE_ID, year: 1958 });
    const jump = jumpControls(page);
    const title = RAIL_STRINGS.jumpFieldTitle;
    await jump.year.fill('1958');
    await page.getByTestId('rail-ymd-button').click();
    for (const [input, unset, value] of [
      [RAIL_STRINGS.jumpFieldMonthLabel(title), RAIL_STRINGS.jumpFieldMonthUnsetLabel(title), '11'],
      [RAIL_STRINGS.jumpFieldDayLabel(title), RAIL_STRINGS.jumpFieldDayUnsetLabel(title), '25'],
    ] as const) {
      const toggle = page.getByLabel(unset, { exact: true });
      if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click();
      await page.getByLabel(input, { exact: true }).fill(value);
    }
    await jump.go.click();
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(START));
    await page.getByTestId(`feature-list-item-${COMMUNAUTE}`).click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(COMMUNAUTE);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const ledger = page.getByTestId('ledger-scroller');

    // 1. 1958 年 11 月 25 日の姿。一覧でフランス共同体の下を開き、セネガル共和国を選んで、種別「自治共和国」と上位領域
    //    「フランス共同体」を見せる。地図ではセネガルは集約地物の面の中に描かれ、押すとフランス共同体が選ばれる
    //    （表示の深さ 0）ので、一覧から選ぶ。選ぶと地図がセネガルに寄る（アプリの動き）。
    ctx.mark('1958 年 11 月 25 日の姿');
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

    // 2. 1959 年 4 月 4 日: 2 国に印を付け、所属変更で新しい上位領域「マリ連邦」をフランス共同体の下に作る。
    await jumpDay(ctx, FEDERATION_FROM, { label: '1959 年 4 月 4 日へ' });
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

    // 3. 1960 年 8 月 20 日: セネガルを連邦からフランス共同体の下へ移し（直轄化）、種別を「共和国」にする。
    await jumpDay(ctx, SENEGAL_LEAVES, { label: '1960 年 8 月 20 日へ' });
    await ctx.pause(1200);
    await markInLedger(ctx, SENEGAL, 1, { label: 'セネガル共和国に印を付ける（1960 年 8 月）' });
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
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(SENEGAL_LEAVES)), RESULT_STRINGS.done(COMMAND_LABEL_TEXT.editKind), {
      label: 'セネガルの種別を保存',
    });
    await ctx.pause(1800);

    // 4. 1960 年 9 月 22 日: スーダン共和国を最上位へ移し（独立。マリ連邦は下位領域を失って自動で消える）、
    //    名前を「マリ共和国」、種別を「共和国」にする。
    await jumpDay(ctx, MALI_FROM, { label: '1960 年 9 月 22 日へ' });
    await ctx.pause(1200);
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
      [REPARENT_STRINGS.previewNone(1), REPARENT_STRINGS.previewAutoRemoved(FEDERATION_NAME, whenText(MALI_FROM))],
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
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(MALI_FROM)), '実行しました', {
      label: 'スーダンの名前と種別を保存',
    });
    await expect(row(SUDAN)).toContainText(MALI_NAME);
    await ctx.pause(2000);
    await ctx.press('Escape', { label: '選びを外す（1960 年 9 月）' });
    await expect(active).toHaveText('');
    await ctx.pause(800);

    // 5. 1 年前の同じ月日と見比べる。1959 年 9 月 22 日にはマリ連邦があり、1960 年 9 月 22 日には無い。
    await stepYear(ctx, -1, BACK, { label: '1959 年 9 月 22 日へ戻る' });
    await expect(ledger.getByText(FEDERATION_NAME, { exact: true })).toBeVisible();
    await ctx.pause(2200);
    await stepYear(ctx, 1, MALI_FROM, { label: '1960 年 9 月 22 日へ進む' });
    await expect(ledger.getByText(FEDERATION_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(2200);

    // 6. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(MALI_FROM));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査）。
    expectSampleFileClean(report);
    const at = (when: When, id: string) => featuresAtTime(saved, when).find((f) => String(f.id) === id);
    // 地物は 4 つ（始まりの 3 つ＋マリ連邦）。
    expect(saved.histories).toHaveLength(4);
    const federation = featuresAtTime(saved, FEDERATION_FROM).find((f) => f.attributes.name === FEDERATION_NAME);
    expect(federation, `${whenText(FEDERATION_FROM)}にマリ連邦がある`).toBeDefined();
    const fedId = String(federation?.id);
    // 成立の前日は、2 国がフランス共同体の下にいるだけ。
    const dayBeforeFederation = timePointYearMonthDay(1959, 4, 3);
    expect(featuresAtTime(saved, dayBeforeFederation).map((f) => String(f.id))).not.toContain(fedId);
    expect(childIdsAtTime(saved, dayBeforeFederation, COMMUNAUTE)).toEqual([SENEGAL, SUDAN].sort());
    // 録画の始まり（1958 年 11 月 25 日）は始まりのファイルと同じ姿。
    expect(timeDigest(saved, START), `${whenText(START)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, START));
    // 1959 年 4 月 4 日: フランス共同体の下にマリ連邦、その下に 2 国（3 段）。
    expect(federation?.kind).toBe('aggregate');
    expect(federation?.kindLabel).toBe(FEDERATION_KIND);
    expect(childIdsAtTime(saved, FEDERATION_FROM, COMMUNAUTE)).toEqual([fedId]);
    expect(childIdsAtTime(saved, FEDERATION_FROM, asFeatureId(fedId))).toEqual([SENEGAL, SUDAN].sort());
    expect(at(FEDERATION_FROM, SENEGAL)?.kindLabel).toBe(AUTONOMOUS);
    expect(at(FEDERATION_FROM, SUDAN)?.attributes.name, '連邦の成立日の名前は元のまま').toBe(SUDAN_NAME);
    // 1960 年 8 月 20 日: セネガルはフランス共同体の下で種別「共和国」。連邦にはスーダン共和国だけが残る。
    const dayBeforeLeaves = timePointYearMonthDay(1960, 8, 19);
    expect(childIdsAtTime(saved, dayBeforeLeaves, asFeatureId(fedId))).toEqual([SENEGAL, SUDAN].sort());
    expect(childIdsAtTime(saved, SENEGAL_LEAVES, COMMUNAUTE)).toEqual([SENEGAL, fedId].sort());
    expect(childIdsAtTime(saved, SENEGAL_LEAVES, asFeatureId(fedId))).toEqual([SUDAN]);
    expect(at(SENEGAL_LEAVES, SENEGAL)?.attributes.name).toBe(SENEGAL_NAME);
    expect(at(SENEGAL_LEAVES, SENEGAL)?.kindLabel).toBe(REPUBLIC);
    // 1960 年 9 月 22 日: マリ連邦は無い。スーダン共和国は最上位で名前「マリ共和国」・種別「共和国」。
    const dayBeforeMali = timePointYearMonthDay(1960, 9, 21);
    expect(featuresAtTime(saved, dayBeforeMali).map((f) => String(f.id))).toContain(fedId);
    expect(at(dayBeforeMali, SUDAN)?.attributes.name).toBe(SUDAN_NAME);
    for (const when of [MALI_FROM, 1970] as const) {
      expect(featuresAtTime(saved, when).map((f) => String(f.id)), `${whenText(when)}にマリ連邦が無い`).not.toContain(fedId);
    }
    expect(childIdsAtTime(saved, MALI_FROM, COMMUNAUTE)).toEqual([SENEGAL]);
    expect(topLevelIdsAtTime(saved, MALI_FROM)).toEqual([COMMUNAUTE, SUDAN].sort());
    expect(at(MALI_FROM, SUDAN)?.attributes.name).toBe(MALI_NAME);
    expect(at(MALI_FROM, SUDAN)?.kindLabel).toBe(REPUBLIC);
    // フランス共同体は 1960 年の後も残る（セネガルが下にいる）。
    expect(childIdsAtTime(saved, 1970, COMMUNAUTE)).toEqual([SENEGAL]);
    // 2 国の形は変わっていない（どの歴上点でも、始まりのファイルの 1958 年 11 月 25 日と同じ頂点と輪）。
    for (const when of [FEDERATION_FROM, SENEGAL_LEAVES, MALI_FROM, 1970] as const) {
      expect(shapeDigest(saved, when), `${whenText(when)}の形が始まりのファイルと同じ`).toBe(shapeDigest(pristine, START));
    }
  },
  // 通った回だけ、前後のファイルを manual/out/04-mali-federation.gimoza と 04-mali-federation-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
