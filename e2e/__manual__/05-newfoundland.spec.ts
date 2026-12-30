// マニュアルの見本 05「ニューファンドランド（1927 年・1934 年・1949 年・2001 年）」の録画。型は
// `01-czechoslovakia.spec.ts` を写した。
//
// 録り直しは 2 行（下絵や `manual/samples/05-newfoundland/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/05-newfoundland.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/05-newfoundland.webm` と、動画の記録 `05-newfoundland.json`、前後のファイル
// `manual/out/05-newfoundland.gimoza` と `05-newfoundland-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 筋書き（`manual/samples/05-newfoundland/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き、1927 年を表示し、地図をニューファンドランドに寄せてから
//         ノバスコシアまで入るように 1 段引く。鍵を開ける。
//   録画: 1927 年に地図でラブラドールを押し、島と一緒に 1 つの面が選ばれることと、名前・種別・上位領域を見せる
//         → 1934 年 2 月 16 日に種別を「委員会統治」に → 1949 年 3 月 31 日に印を付け、所属変更でカナダの下へ
//           （帰属）、種別を「州」に → 2001 年 12 月 6 日に名前を「ニューファンドランド・ラブラドール」に
//         → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、錨の始まりと歴上点ごとの名前・種別・所属と、形が変わっていないことを
//         確かめる。

import { expect } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { leaveViewMode, worldToClient } from '../helpers';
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
import { jumpDay, saveAsFromMenu } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '05-newfoundland';
const SAVED_FILE = '05-newfoundland-after.gimoza';
/** `sample.json` の地物の id と名前・種別。 */
const NEWFOUNDLAND = asFeatureId('newfoundland');
const NEWFOUNDLAND_NAME = 'ニューファンドランド';
const CANADA = asFeatureId('canada');
const CANADA_NAME = 'カナダ';
const NOVA_SCOTIA = asFeatureId('nova-scotia');
const DOMINION = '自治領';
/** 録画の中で付け替える種別と名前。 */
const COMMISSION = '委員会統治';
const PROVINCE = '州';
const NEW_NAME = 'ニューファンドランド・ラブラドール';
const Y1927 = 1927;
/** 自治が止まり、英国が任命した委員会が治め始めた日。 */
const COMMISSION_FROM = timePointYearMonthDay(1934, 2, 16);
/** カナダの 10 番目の州になった日。 */
const JOINED = timePointYearMonthDay(1949, 3, 31);
/** 州の名前が変わった日。 */
const RENAMED = timePointYearMonthDay(2001, 12, 6);
/** 地図で押す点（ラブラドールの内陸。境と海岸から十分に内側）。 */
const IN_LABRADOR = { lon: -62.0, lat: 54.0 } as const;
/** 準備で、地図に入っていることを確かめる点（ラブラドールの北の端・島の東の端・ノバスコシアの南の端）。 */
const FRAME_POINTS = [
  { lon: -64.5, lat: 60.3 },
  { lon: -52.7, lat: 47.6 },
  { lon: -65.7, lat: 43.6 },
] as const;

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: Y1927, frame: NEWFOUNDLAND });
    // ニューファンドランドに寄せたままではノバスコシアの南が切れるので、ホイールで 1 段引く。
    const map = page.getByTestId('map-input-layer');
    const box = await map.boundingBox();
    if (box === null) throw new Error('地図が無い');
    const pivot = await worldToClient(page, { lon: -59.5, lat: 51.5 });
    await page.mouse.move(pivot.x, pivot.y);
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(800);
    for (const p of FRAME_POINTS) {
      const at = await worldToClient(page, p);
      expect(at.x > box.x + 10 && at.x < box.x + box.width - 10, `経度 ${String(p.lon)} が地図に入っている`).toBe(true);
      expect(at.y > box.y + 10 && at.y < box.y + box.height - 10, `緯度 ${String(p.lat)} が地図に入っている`).toBe(true);
    }
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');

    // 1. 1927 年の姿。地図でラブラドールを押すと、島と一緒に 1 つの面が選ばれる。名前・種別・上位領域を見せる。
    ctx.mark('1927 年の姿');
    await ctx.pause(2000);
    await ctx.click(await ctx.mapPoint(IN_LABRADOR), { label: '地図でラブラドールを押す' });
    await expect(active).toHaveText(NEWFOUNDLAND);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(propertyField(ctx, 'kindLabel'), panelBody, { label: '名前と種別を見せる' });
    await expect(propertyField(ctx, 'name')).toHaveValue(NEWFOUNDLAND_NAME);
    await expect(propertyField(ctx, 'kindLabel')).toHaveValue(DOMINION);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(1800);

    // 2. 1934 年 2 月 16 日: 選んだまま、種別を「委員会統治」にする（その日に錨ができる）。
    await jumpDay(ctx, COMMISSION_FROM, { label: '1934 年 2 月 16 日へ' });
    await expect(active).toHaveText(NEWFOUNDLAND);
    await ctx.pause(1000);
    await typeIntoProperty(ctx, 'kindLabel', COMMISSION, { label: '種別を委員会統治に' });
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(COMMISSION_FROM)), RESULT_STRINGS.done(COMMAND_LABEL_TEXT.editKind), {
      label: '1934 年 2 月 16 日に錨を作成して保存',
    });
    await ctx.pause(1800);

    // 3. 1949 年 3 月 31 日: 印を付け、所属変更でカナダの下へ（帰属）。種別を「州」にする。
    await jumpDay(ctx, JOINED, { label: '1949 年 3 月 31 日へ' });
    await ctx.pause(1000);
    await markInLedger(ctx, NEWFOUNDLAND, 1, { label: 'ニューファンドランドに印を付ける' });
    await ctx.pause(600);
    await pickTool(ctx, 'edit.reparent', { label: '所属の道具' });
    await ctx.pause(600);
    await openReparentOptions(ctx, { label: '所属変更を確定' });
    await expect(page.getByTestId('reparent-parent-existing')).toBeChecked();
    await ctx.pause(1000);
    await ctx.click(page.getByTestId(`reparent-parent-existing-pick-item-${CANADA}`), { label: 'カナダを選ぶ' });
    await confirmReparent(ctx, [REPARENT_STRINGS.previewInto(1, CANADA_NAME)], { label: '下見を読んで確定' });
    await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation));
    await ctx.pause(1500);
    // 確定すると、移したニューファンドランドが選ばれたままになる（筋書きの「地図のニューファンドランドを押す」は
    // 要らない。カナダの下に入った後の地図で押すと、表示の深さ 0 ではカナダが選ばれる）。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await expect(active).toHaveText(NEWFOUNDLAND);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域がカナダ' });
    await expect(page.getByTestId('parent-value')).toHaveText(CANADA_NAME);
    await ctx.pause(1500);
    await typeIntoProperty(ctx, 'kindLabel', PROVINCE, { label: '種別を州に' });
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(JOINED)), RESULT_STRINGS.done(COMMAND_LABEL_TEXT.editKind), {
      label: '1949 年 3 月 31 日の錨を上書き保存',
    });
    await ctx.pause(1800);

    // 4. 2001 年 12 月 6 日: 名前を「ニューファンドランド・ラブラドール」にする（その日に錨ができる）。
    await jumpDay(ctx, RENAMED, { label: '2001 年 12 月 6 日へ' });
    await expect(active).toHaveText(NEWFOUNDLAND);
    await ctx.pause(1000);
    await typeIntoProperty(ctx, 'name', NEW_NAME, { label: '名前を打つ' });
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(RENAMED)), RESULT_STRINGS.done(COMMAND_LABEL_TEXT.editName), {
      label: '2001 年 12 月 6 日に錨を作成して保存',
    });
    await ctx.pause(2000);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(1500);

    // 5. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(RENAMED));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査）。
    expectSampleFileClean(report);
    // 地物は 3 つのまま。
    expect(saved.histories).toHaveLength(3);
    // ニューファンドランドの歴史の錨は 1927 年と、1934・1949・2001 年の出来事の日の 4 本（1927 年の
    // 判断の日は資料で 3 月 1 日と 4 月 1 日の 2 通りあるので、年だけのまま）。
    const history = saved.histories.find((h) => h.featureId === NEWFOUNDLAND);
    expect(history?.series.entries.map((e) => e.start)).toEqual([Y1927, COMMISSION_FROM, JOINED, RENAMED].map(toTimePoint));
    const nf = (at: When) => featuresAtTime(saved, at).find((f) => f.id === NEWFOUNDLAND);
    const expected: readonly (readonly [When, string, string, boolean])[] = [
      [Y1927, NEWFOUNDLAND_NAME, DOMINION, false],
      [timePointYearMonthDay(1934, 2, 15), NEWFOUNDLAND_NAME, DOMINION, false],
      [COMMISSION_FROM, NEWFOUNDLAND_NAME, COMMISSION, false],
      [timePointYearMonthDay(1949, 3, 30), NEWFOUNDLAND_NAME, COMMISSION, false],
      [JOINED, NEWFOUNDLAND_NAME, PROVINCE, true],
      [timePointYearMonthDay(2001, 12, 5), NEWFOUNDLAND_NAME, PROVINCE, true],
      [RENAMED, NEW_NAME, PROVINCE, true],
    ];
    for (const [at, name, kind, inCanada] of expected) {
      expect(nf(at)?.attributes.name, `${whenText(at)}の名前`).toBe(name);
      expect(nf(at)?.kindLabel, `${whenText(at)}の種別`).toBe(kind);
      expect(topLevelIdsAtTime(saved, at).includes(NEWFOUNDLAND), `${whenText(at)}に最上位か`).toBe(!inCanada);
    }
    // カナダの下位領域: 加わる前日はノバスコシアだけ、その日からニューファンドランドも。
    expect(childIdsAtTime(saved, timePointYearMonthDay(1949, 3, 30), CANADA)).toEqual([NOVA_SCOTIA]);
    expect(childIdsAtTime(saved, JOINED, CANADA)).toEqual([NEWFOUNDLAND, NOVA_SCOTIA].sort());
    expect(childIdsAtTime(saved, RENAMED, CANADA)).toEqual([NEWFOUNDLAND, NOVA_SCOTIA].sort());
    // 1927 年は始まりのファイルと同じ姿。形はどの年も変わっていない（43 本の輪を持つ 1 つの面のまま）。
    expect(timeDigest(saved, Y1927), `${whenText(Y1927)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, Y1927));
    for (const at of [COMMISSION_FROM, JOINED, RENAMED]) {
      expect(shapeDigest(saved, at), `${whenText(at)}の形が始まりのファイルと同じ`).toBe(shapeDigest(pristine, Y1927));
    }
  },
  // 通った回だけ、前後のファイルを manual/out/05-newfoundland.gimoza と 05-newfoundland-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
