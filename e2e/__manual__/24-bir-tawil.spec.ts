// マニュアルの見本 24「ビル・タウィールとハラーイブ・トライアングル」の録画（手本は `23-hans-island.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/24-bir-tawil/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/24-bir-tawil.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/24-bir-tawil.webm` と動画の記録 `24-bir-tawil.json`、前後のファイル
// `manual/out/24-bir-tawil.gimoza` と `24-bir-tawil-after.gimoza`。サイトは続けて `npm run manual:site`。
// 検査は、2 つの土地の地球の上の面積を標準出力に書く（見本のページに書く数）。
//
// 線情報は使わない。国境は面情報の境だけで示し、2 つの土地の上位領域を年ごとに変えて、境の移り変わりを見せる。
//
// 筋書き（`manual/samples/24-bir-tawil/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを開き、1899 年を表示し、2 つの土地の周りに寄せ、鍵を開ける。表示の深さは 0。
//   録画: 1899 年 1 月 19 日（協定）の姿 → 一覧でエジプトとスーダンの下を開く → 1902 年 11 月 4 日（行政上の境界の
//         布告）へ、ビル・タウィールをエジプトの下へ、ハラーイブをスーダンの下へ → 1958 年 2 月へ、ハラーイブの
//         種別を「係争地」にして作業メモに書き足す → ビル・タウィールを最上位へ移し、種別を「無主地」にして
//         作業メモに書き足す → 1995 年 7 月へ、ハラーイブをエジプトの下へ → 4 つの歴上点を順に見比べる →
//         ファイル → 名前を付けて保存。1958 年と 1995 年は出典で月までしか決められないため月までで書く。
//   検査（録画の後）: 保存したファイルを読み直し、筋書きの「保存したファイルで確かめること」を見る。

import { expect } from '@playwright/test';

import { FEATURE_KIND, type Feature } from '../../src/domain/feature';
import { createGeoParams } from '../../src/domain/geo/geo-params';
import { asFeatureId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYearMonth, timePointYearMonthDay } from '../../src/domain/time/time-point';
import { shapeAreaKm2 } from '../../src/domain/world-ring/recorded-shape';
import { verticesAt } from '../../src/ui/live-lookup';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { leaveViewMode } from '../helpers';
import {
  confirmReparent,
  expandInLedger,
  markInLedger,
  openReparentOptions,
  pickTool,
  propertyField,
  saveProperty,
  typeIntoProperty,
} from './edit-steps';
import { appendToMemo } from './memo-display';
import { recordScenario, type ScenarioContext } from './recorder';
import {
  anchorSpans,
  childIdsAtTime,
  expectSampleFileClean,
  featureAtTime,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  shapeDigest,
  topLevelIdsAtTime,
  timeDigest,
} from './sample';
import { jumpDay, jumpMonth, saveAsFromMenu } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '24-bir-tawil';
const SAVED_FILE = '24-bir-tawil-after.gimoza';
/** `sample.json` の地物の id と名前・種別。 */
const EGYPT = asFeatureId('egypt');
const EGYPT_NAME = 'エジプト';
const EGYPT_MAIN = asFeatureId('egypt-main');
const SUDAN = asFeatureId('sudan');
const SUDAN_NAME = 'スーダン';
const SUDAN_MAIN = asFeatureId('sudan-main');
const HALAIB = asFeatureId('halaib');
const BIR_TAWIL = asFeatureId('bir-tawil');
const ZONE_KIND = '区域';
/** 録画の中で付ける種別と、作業メモの末尾に書き足す文。 */
const DISPUTED = {
  kind: '係争地',
  memo: 'エジプトは 1899 年の境界を、スーダンは 1902 年の境界を主張するため、両国が領有を主張する。',
} as const;
const UNCLAIMED = {
  kind: '無主地',
  memo: 'エジプトは 1899 年の境界を、スーダンは 1902 年の境界を主張するため、どちらの国も領有を主張しない。',
} as const;
/** 協定（1899-01-19）・行政上の境界の布告（1902-11-04）・主張の食い違い（1958 年 2 月）・エジプトの支配（1995 年 7 月）。 */
const AGREEMENT = timePointYearMonthDay(1899, 1, 19);
const ADMIN = timePointYearMonthDay(1902, 11, 4);
const CLAIMS = timePointYearMonth(1958, 2);
const EXPELLED = timePointYearMonth(1995, 7);
/** 地図の真ん中と、地図に入れる幅・高さ（度）。2 つの土地は東経 33.2〜36.9 度・北緯 21.7〜23.1 度。 */
const VIEW_CENTER = { lon: 35.05, lat: 22.4 } as const;
/** 2 つの土地を囲む枠の、南西と北東の角。 */
const LAND_CORNERS = [
  { lon: 33.18, lat: 21.71 },
  { lon: 36.9, lat: 23.14 },
] as const;
const VIEW_WIDTH_DEG = 5;
const VIEW_HEIGHT_DEG = 3;

/** 一覧で地物に印を付け、［所属変更を確定］で「所属を変更」の画面を開く（ツールが［⇄ 所属］でなければ替える）。 */
async function openReparentOf(ctx: ScenarioContext, id: string, name: string, at: When): Promise<void> {
  const suffix = `（${name}・${whenText(at)}）`;
  await markInLedger(ctx, id, 1, { label: `印を付ける${suffix}` });
  await ctx.pause(500);
  if ((await ctx.page.getByTestId('tool-edit.reparent').getAttribute('aria-pressed')) !== 'true') {
    await pickTool(ctx, 'edit.reparent', { label: `所属の道具${suffix}` });
    await ctx.pause(500);
  }
  await openReparentOptions(ctx, { label: `所属変更を確定${suffix}` });
  await expect(ctx.page.getByTestId('reparent-parent-existing')).toBeChecked();
  await ctx.pause(800);
}

/** 所属変更が済んだこと（ステータスバーの結果と、移した地物が選ばれたままであること）を確かめる。 */
async function expectMoved(ctx: ScenarioContext, id: string): Promise<void> {
  await expect(ctx.page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation));
  await expect(ctx.page.getByTestId('app-active-feature')).toHaveText(id);
  await ctx.pause(1500);
}

/** 一覧で印を付けた地物を、既存の上位領域の下へ移す。 */
async function moveUnder(ctx: ScenarioContext, id: string, name: string, parentId: string, parentName: string, at: When): Promise<void> {
  await openReparentOf(ctx, id, name, at);
  await ctx.click(ctx.page.getByTestId(`reparent-parent-existing-pick-item-${parentId}`), {
    label: `${parentName}を選ぶ（${whenText(at)}）`,
  });
  await confirmReparent(ctx, [REPARENT_STRINGS.previewInto(1, parentName)], { label: `下見を読んで確定（${name}・${whenText(at)}）` });
  await expectMoved(ctx, id);
}

/** その歴上点のその面の面積（km²。アプリの面積の欄と同じ関数・同じ設定）。 */
function areaKm2(project: DomainProject, at: When, feature: Feature): number {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  const settings = project.uiSettings.project;
  if (settings === undefined) throw new Error('設定が無い');
  const store = verticesAt(project, toTimePoint(at)).byId;
  return shapeAreaKm2(feature.shape, (id) => store.get(id)?.coordinate, createGeoParams(settings.equatorLengthKm, settings.flattening));
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: AGREEMENT.year });
    const map = await page.getByTestId('map-input-layer').boundingBox();
    if (map === null) throw new Error('地図が無い');
    await frameMapAt(page, VIEW_CENTER, Math.min(map.width / VIEW_WIDTH_DEG, map.height / VIEW_HEIGHT_DEG));
    // 一覧は 6 行。「選んだ地物」の欄も要るので、半分ずつにする。
    await setListHeight(page, 240);
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const parentValue = page.getByTestId('parent-value');

    // 1. 協定の日の姿。境は北緯 22 度線。一覧で 2 つの国の下を開き、2 つの土地がどちらの下にあるかを見せる。
    await jumpDay(ctx, AGREEMENT, { label: `${whenText(AGREEMENT)}へ` });
    ctx.mark(`${whenText(AGREEMENT)}の姿`);
    await ctx.pause(2500);
    await expandInLedger(ctx, EGYPT, { label: '一覧でエジプトの下を開く' });
    await ctx.pause(600);
    await expandInLedger(ctx, SUDAN, { label: '一覧でスーダンの下を開く' });
    await ctx.pause(2000);

    // 2. 1902 年 11 月 4 日: 行政上の境界。2 つの土地の上位領域を入れ替える。
    await jumpDay(ctx, ADMIN, { label: `${whenText(ADMIN)}へ` });
    await ctx.pause(1000);
    await moveUnder(ctx, BIR_TAWIL, 'ビル・タウィール', EGYPT, EGYPT_NAME, ADMIN);
    await moveUnder(ctx, HALAIB, 'ハラーイブ', SUDAN, SUDAN_NAME, ADMIN);
    await pickTool(ctx, 'edit.select', { label: `選択の道具に戻す（${whenText(ADMIN)}）` });
    await expect(active).toHaveText(HALAIB);
    await ctx.pause(800);

    // 3. 1958 年 2 月: 主張の食い違い。ハラーイブは選ばれたまま。スーダンの下のまま、種別と作業メモだけを変える。
    await jumpMonth(ctx, CLAIMS, { label: `${whenText(CLAIMS)}へ` });
    await expect(active).toHaveText(HALAIB);
    await ctx.pause(800);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: 'ハラーイブの上位領域を見せる' });
    await expect(parentValue).toHaveText(SUDAN_NAME);
    await ctx.pause(1500);
    await typeIntoProperty(ctx, 'kindLabel', DISPUTED.kind, { label: '種別を係争地に' });
    await ctx.pause(500);
    await appendToMemo(ctx, DISPUTED.memo, { label: 'ハラーイブの作業メモに書き足す' });
    await ctx.pause(1500);
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(CLAIMS)), RESULT_STRINGS.done(COMMAND_LABEL_TEXT.edit), {
      label: 'ハラーイブを保存',
    });
    await ctx.pause(1500);

    // 4. 1958 年 2 月: ビル・タウィールを最上位へ移し、種別と作業メモを変える（所属変更でその月の錨ができている）。
    await openReparentOf(ctx, BIR_TAWIL, 'ビル・タウィール', CLAIMS);
    await ctx.click(page.getByTestId('reparent-parent-none'), { label: '最上位へ' });
    await expect(page.getByTestId('reparent-detach-confirm')).toBeVisible();
    await confirmReparent(ctx, [REPARENT_STRINGS.previewNone(1)], { label: `下見を読んで確定（ビル・タウィール・${whenText(CLAIMS)}）` });
    await expectMoved(ctx, BIR_TAWIL);
    await pickTool(ctx, 'edit.select', { label: `選択の道具に戻す（${whenText(CLAIMS)}）` });
    await expect(active).toHaveText(BIR_TAWIL);
    await expect(propertyField(ctx, 'kindLabel')).toHaveValue(ZONE_KIND);
    await typeIntoProperty(ctx, 'kindLabel', UNCLAIMED.kind, { label: '種別を無主地に' });
    await ctx.pause(500);
    await appendToMemo(ctx, UNCLAIMED.memo, { label: 'ビル・タウィールの作業メモに書き足す' });
    await ctx.pause(1500);
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(CLAIMS)), RESULT_STRINGS.done(COMMAND_LABEL_TEXT.edit), {
      label: 'ビル・タウィールを保存',
    });
    await ctx.pause(1000);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(2000);

    // 5. 1995 年 7 月: エジプトがハラーイブの支配を強める。上位領域だけを変え、種別は「係争地」のまま。
    await jumpMonth(ctx, EXPELLED, { label: `${whenText(EXPELLED)}へ` });
    await ctx.pause(1000);
    await moveUnder(ctx, HALAIB, 'ハラーイブ', EGYPT, EGYPT_NAME, EXPELLED);
    await pickTool(ctx, 'edit.select', { label: `選択の道具に戻す（${whenText(EXPELLED)}）` });
    await expect(active).toHaveText(HALAIB);
    await ctx.scrollUntilVisible(propertyField(ctx, 'kindLabel'), panelBody, { label: '種別は係争地のまま' });
    await expect(propertyField(ctx, 'kindLabel')).toHaveValue(DISPUTED.kind);
    await ctx.pause(2000);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(800);

    // 6. 4 つの歴上点を順に見比べる。2 つの土地が地図に入っていることを確かめる（読むだけ）。
    const box = await page.getByTestId('map-input-layer').boundingBox();
    if (box === null) throw new Error('地図が無い');
    for (const at of LAND_CORNERS) {
      const p = await ctx.mapPoint(at);
      expect(p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height, `${JSON.stringify(at)} が地図に入っている`).toBe(true);
    }
    for (const at of [AGREEMENT, ADMIN, CLAIMS, EXPELLED]) {
      if (at.granularity === 'yearMonth') await jumpMonth(ctx, at, { label: `見比べ: ${whenText(at)}` });
      else await jumpDay(ctx, at, { label: `見比べ: ${whenText(at)}` });
      await ctx.pause(2800);
    }

    // 7. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(EXPELLED));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 1. データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査。形の検査も 0 件）。
    expectSampleFileClean(report);
    // 2. 地物は 6 つのまま。線情報は無い。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([EGYPT, EGYPT_MAIN, SUDAN, SUDAN_MAIN, HALAIB, BIR_TAWIL].map(String).sort());
    const kinds = saved.histories.flatMap((h) => h.series.entries.flatMap((e) => e.anchor.snapshot.features.map((f) => f.kind)));
    expect(kinds, '線情報を使わない').not.toContain(FEATURE_KIND.Line);
    // 3. 2 つの土地の歴史の錨の始まり。
    expect(anchorSpans(saved, HALAIB).map(([start]) => start), 'ハラーイブの錨の開始').toEqual(
      [AGREEMENT, ADMIN, CLAIMS, EXPELLED].map(whenText),
    );
    expect(anchorSpans(saved, BIR_TAWIL).map(([start]) => start), 'ビル・タウィールの錨の開始').toEqual(
      [AGREEMENT, ADMIN, CLAIMS].map(whenText),
    );
    // 4. 歴上点ごとの上位領域と種別。区間の終わり（次の変化の直前）も見る。
    const sorted = (...ids: string[]) => ids.map(String).sort();
    for (const [points, egypt, sudan, halaibKind, birTawilKind, topLevel] of [
      [
        [AGREEMENT, timePointYearMonthDay(1902, 11, 3)],
        sorted(EGYPT_MAIN, HALAIB),
        sorted(SUDAN_MAIN, BIR_TAWIL),
        ZONE_KIND,
        ZONE_KIND,
        sorted(EGYPT, SUDAN),
      ],
      [
        [ADMIN, timePointYearMonth(1958, 1)],
        sorted(EGYPT_MAIN, BIR_TAWIL),
        sorted(SUDAN_MAIN, HALAIB),
        ZONE_KIND,
        ZONE_KIND,
        sorted(EGYPT, SUDAN),
      ],
      [
        [CLAIMS, timePointYearMonth(1995, 6)],
        sorted(EGYPT_MAIN),
        sorted(SUDAN_MAIN, HALAIB),
        DISPUTED.kind,
        UNCLAIMED.kind,
        sorted(EGYPT, SUDAN, BIR_TAWIL),
      ],
      [[EXPELLED], sorted(EGYPT_MAIN, HALAIB), sorted(SUDAN_MAIN), DISPUTED.kind, UNCLAIMED.kind, sorted(EGYPT, SUDAN, BIR_TAWIL)],
    ] as const) {
      for (const at of points) {
        expect(childIdsAtTime(saved, at, EGYPT), `${whenText(at)}のエジプトの下位領域`).toEqual(egypt);
        expect(childIdsAtTime(saved, at, SUDAN), `${whenText(at)}のスーダンの下位領域`).toEqual(sudan);
        expect(featureAtTime(saved, at, HALAIB).kindLabel, `${whenText(at)}のハラーイブの種別`).toBe(halaibKind);
        expect(featureAtTime(saved, at, BIR_TAWIL).kindLabel, `${whenText(at)}のビル・タウィールの種別`).toBe(birTawilKind);
        expect(topLevelIdsAtTime(saved, at)).toEqual(topLevel);
      }
    }
    // 5. 作業メモは、1958 年 1 月までは元の文、1958 年 2 月からは元の文＋書き足した文。
    for (const [id, addition] of [[HALAIB, DISPUTED.memo], [BIR_TAWIL, UNCLAIMED.memo]] as const) {
      const original = featureAtTime(pristine, AGREEMENT, id).detailDocument ?? '';
      expect(featureAtTime(saved, timePointYearMonth(1958, 1), id).detailDocument).toBe(original);
      expect(featureAtTime(saved, EXPELLED, id).detailDocument).toBe(original + addition);
    }
    // 6. 協定の日は始まりのファイルと同じ。形は、どの歴上点も始まりのファイルと同じ。
    expect(timeDigest(saved, AGREEMENT), '協定の日の姿が始まりのファイルと同じ').toBe(timeDigest(pristine, AGREEMENT));
    for (const at of [ADMIN, CLAIMS, EXPELLED]) {
      expect(shapeDigest(saved, at), `${whenText(at)}の形が始まりのファイルと同じ`).toBe(shapeDigest(pristine, at));
    }
    const km2 = (id: string) => areaKm2(saved, EXPELLED, featureAtTime(saved, EXPELLED, id)).toFixed(0);
    console.log(`[24-bir-tawil] 地球の上の面積: ハラーイブ ${km2(HALAIB)} km²、ビル・タウィール ${km2(BIR_TAWIL)} km²`);
  },
  // 通った回だけ、前後のファイルを manual/out/24-bir-tawil.gimoza と 24-bir-tawil-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
