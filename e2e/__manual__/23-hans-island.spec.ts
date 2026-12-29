// マニュアルの見本 23「ハンス島の係争（1999 年）と分割（2022 年）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/23-hans-island/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/23-hans-island.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/23-hans-island.webm` と動画の記録 `23-hans-island.json`、前後のファイル
// `manual/out/23-hans-island.gimoza` と `23-hans-island-after.gimoza`。サイトは続けて `npm run manual:site`。
// 検査は、島と西の片の地球の上の面積を標準出力に書く（見本のページに書く数）。
//
// 係争地の書き方の型のうち、この見本が見せるのは 2 つ:
//   - どちらも治めていない係争地を、どの上位領域にも入れず、最上位に置く（1999〜2021 年）。
//   - 決着を時間で書く（2022 年に分割し、片を所属変更で両側の下へ移し、種別から「係争地」を外す）。
//
// 筋書き（`manual/samples/23-hans-island/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き（定義の zoomMax で「最大ズーム倍率」は 10000）、1999 年を表示し、
//         地図を島に寄せ、鍵を開ける。
//   録画: 縮小して海峡を見せ、島まで寄り直す → 地図で島を選び、名前・種別・上位領域・作業メモ → 2022 年へ →
//         ［✂ 分割］で島を選び、5 点で切って［分断線を確定］→ 東の片が引き継ぐのを見せて［引き継ぎ先を確定］→ 西の片の
//         名前と種別を入れて［保存］→ 西の片に印を付け、［⇄ 所属］で所属変更、カナダの下へ → 東の片に印を付け、
//         デンマーク王国の下へ → ［✦ 選択］で東の片の名前と種別を書き換えて保存 → 2021 年と 2022 年を見比べる
//         → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、筋書きの「保存したファイルで確かめること」の 7 つ。

import { expect } from '@playwright/test';

import type { Feature } from '../../src/domain/feature';
import { createGeoParams } from '../../src/domain/geo/geo-params';
import { ringAreaKm2 } from '../../src/domain/geo/geodesy';
import { asFeatureId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { verticesAt } from '../../src/ui/live-lookup';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { leaveViewMode, type WorldPos } from '../helpers';
import { confirmReparent, markInLedger, openReparentOptions, pickTool, propertyField, typeIntoProperty } from './edit-steps';
import { deepInsidePoint, showMemo } from './memo-display';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  childIdsAtTime,
  expectSampleFileClean,
  featureAtTime,
  featuresAtTime,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readProjectFile,
  readSavedSample,
  sampleStartIn,
  setListHeight,
  topLevelIdsAtTime,
  timeDigest,
} from './sample';
import { jumpDay, jumpYear, saveAsFromMenu } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '23-hans-island';
const SAVED_FILE = '23-hans-island-after.gimoza';
/** `sample.json` の地物の id と名前・種別。 */
const DENMARK = asFeatureId('denmark');
const DENMARK_NAME = 'デンマーク王国';
const GREENLAND = asFeatureId('greenland');
const CANADA = asFeatureId('canada');
const CANADA_NAME = 'カナダ';
const NUNAVUT = asFeatureId('nunavut');
const HANS = asFeatureId('hans-island');
const HANS_NAME = 'ハンス島';
const DISPUTED_KIND = '係争地';
/** 録画の中で付ける名前と種別。 */
const WEST_NAME = 'ハンス島（カナダ側）';
const EAST_NAME = 'ハンス島（グリーンランド側）';
const ISLAND_KIND = '島';
const Y1999 = 1999;
const Y2021 = 2021;
const Y2022 = timePointYearMonthDay(2022, 6, 14);
const NUNAVUT_START = timePointYearMonthDay(1999, 4, 1);
/** 島の真ん中（Natural Earth の島。出典の座標より東へ約 0.12 度ずれている。`sample.json` の notes）。 */
const ISLAND_CENTER = { lon: -66.338, lat: 80.8265 } as const;
/** 準備で寄せる縮尺（1 度あたりの画素）。定義の「最大ズーム倍率」10000 の少し手前。 */
const ISLAND_PX_PER_DEG = 9000;
/** 録画の最初に縮めて、グリーンランドとエルズミーア島の間の海峡を見せる縮尺。 */
const STRAIT_PX_PER_DEG = 250;
/**
 * 分割の線の 5 点（`scenario.md` の「分割の線の座標」）。条約の点 T1〜T3 の形状のまま東へ 0.1124 度ずらし、西の
 * 片が条約の割合（40%）になる位置に置き直したもの（条約の線そのものではない）。1 点目と 5 点目は島の外の海。
 */
const CUT = [
  { lon: -66.331344, lat: 80.819236 },
  { lon: -66.338274, lat: 80.821444 },
  { lon: -66.352135, lat: 80.825861 },
  { lon: -66.344274, lat: 80.831833 },
  { lon: -66.340344, lat: 80.834819 },
] as const;
/** 西の片の面積の割合（条約の割合）と、許す幅（押した位置の画素のずれを見込む。`scenario.md` の検査 6）。 */
const WEST_SHARE = 0.4;
const WEST_SHARE_TOLERANCE = 0.03;
/** 面積を測る惑星（新規作成の既定。画面の面積の欄と同じ）。 */
const EARTH = createGeoParams(40075, 0);

/** 準備で選んだ、地図で島を押す点。 */
let inIsland: WorldPos = ISLAND_CENTER;

/** 面の輪ごとの頂点の id。 */
function ringsOf(feature: Feature): string[][] {
  if (feature.kind !== 'leaf') throw new Error(`${String(feature.id)} が面ではない`);
  return feature.shape.rings.map((r) => r.vertexIds.map(String));
}

/** その年のその面の面積（km²。アプリの面積の欄と同じ関数で、地球の上で測る）。 */
function areaKm2(project: DomainProject, year: When, id: string): number {
  const byId = verticesAt(project, toTimePoint(year)).byId;
  const at = (vid: string) => {
    const v = [...byId.values()].find((x) => String(x.id) === vid);
    if (v === undefined) throw new Error(`${whenText(year)}に頂点 ${vid} が無い`);
    return v.coordinate;
  };
  return ringsOf(featureAtTime(project, year, id)).reduce((sum, r) => sum + ringAreaKm2(r.map(at), EARTH), 0);
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: Y1999 });
    await frameMapAt(page, ISLAND_CENTER, ISLAND_PX_PER_DEG);
    // 一覧は 5〜6 行。「選んだ地物」の欄も要るので、半分ずつにする。
    await setListHeight(page, 210);
    inIsland = deepInsidePoint(readProjectFile(sampleStartIn(files, SAMPLE_ID).pristinePath), Y1999, HANS).at;
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
    await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const layer = page.getByTestId('map-input-layer');
    const nameField = propertyField(ctx, 'name');
    const kindField = propertyField(ctx, 'kindLabel');
    const parentValue = page.getByTestId('parent-value');
    const save = page.getByTestId('save-button');
    const zoomNow = async (): Promise<number> => Number((await layer.getAttribute('data-zoom')) ?? '0');

    // 1. 1999 年の姿。島の上でホイールを回して縮め、海峡に島があることを見せてから、拡大の上限まで寄り直す。
    await jumpDay(ctx, NUNAVUT_START, { label: `${whenText(NUNAVUT_START)}へ` });
    ctx.mark(`${whenText(NUNAVUT_START)}の姿`);
    await ctx.pause(1500);
    await ctx.glide(await ctx.mapPoint(ISLAND_CENTER), { label: '縮めて海峡を見せる' });
    for (let turn = 0; (await zoomNow()) > STRAIT_PX_PER_DEG; turn += 1) {
      if (turn >= 80) throw new Error('80 回回しても海峡が見えるほど縮まない');
      await page.mouse.wheel(0, 240);
      await ctx.pause(150);
    }
    await ctx.pause(3000);
    await ctx.glide(await ctx.mapPoint(ISLAND_CENTER), { label: '島まで寄り直す' });
    for (let turn = 0; ; turn += 1) {
      if (turn >= 80) throw new Error('80 回回しても拡大の上限に届かない');
      const before = await zoomNow();
      await page.mouse.wheel(0, -240);
      await ctx.pause(150);
      if ((await zoomNow()) === before) break;
    }
    await ctx.pause(1500);
    // 押す点が全部、地図に入っていることを確かめる（読むだけ）。
    const box = (await layer.boundingBox())!;
    for (const at of [inIsland, ...CUT]) {
      const p = await ctx.mapPoint(at);
      expect(p.x > box.x + 20 && p.x < box.x + box.width - 20 && p.y > box.y + 20 && p.y < box.y + box.height - 20, `${JSON.stringify(at)} が地図に入っている`).toBe(true);
    }

    // 2. 地図で島を選び、名前・種別・上位領域（最上位）・作業メモを見せる。
    await ctx.click(await ctx.mapPoint(inIsland), { label: '地図でハンス島を選ぶ' });
    await expect(active).toHaveText(HANS);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(HANS_NAME);
    await expect(kindField).toHaveValue(DISPUTED_KIND);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(parentValue).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(1500);
    await showMemo(ctx, { label: '作業メモを開く' });
    await expect(page.getByTestId('detail-doc-textarea')).toHaveValue(/両国が代わる代わる旗を立てた/);
    await ctx.pause(3500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(500);

    // 3. 2022 年: ［✂ 分割］で島を選び、5 点で切る。東の片（大きい方）が「ハンス島」を引き継ぐ。
    await jumpDay(ctx, Y2022, { label: `${whenText(Y2022)}へ` });
    await ctx.pause(1000);
    await pickTool(ctx, 'edit.knife', { label: '分割の道具' });
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(inIsland), { label: '分割する島を選ぶ' });
    await expect(page.getByTestId('option-bar-target')).toContainText(HANS_NAME);
    await ctx.pause(800);
    for (const [i, at] of CUT.entries()) {
      await ctx.click(await ctx.mapPoint(at), i === 0 ? { label: '分断線の点を順に置く' } : undefined);
      await expect(page.getByTestId('knife-cut-count')).toHaveText(String(i + 1));
    }
    await ctx.pause(1200);
    const confirmCut = page.getByTestId('knife-confirm-cut');
    await expect(confirmCut).toBeEnabled();
    await ctx.click(confirmCut, { label: '分断線を確定' });
    const inheritor = page.getByTestId('knife-inheritor-dialog');
    await expect(inheritor).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('knife-rejected')).toHaveCount(0);
    // 既定はいちばん大きい片。東の片であることを確かめる（ラベルは「番号（方角・面積）」。並びは片の番号の
    // 順で、既定の片が先頭とは限らない）。
    const choices = inheritor.locator('[data-testid^="knife-choose-"]');
    await expect(choices).toHaveCount(2);
    await expect(choices.and(page.locator('[aria-pressed="true"]'))).toContainText('東');
    await expect(choices.and(page.locator('[aria-pressed="false"]'))).toContainText('西');
    await ctx.pause(4000);
    await ctx.click(page.getByTestId('knife-confirm-inheritor'), { label: '引き継ぎ先を確定' });
    await expect(inheritor).toHaveCount(0);
    // 新しい西の片の名前と種別を入れて［保存］。
    const form = page.getByTestId('add-property-form');
    await expect(form).toBeVisible();
    await ctx.pause(800);
    await ctx.type(page.getByTestId('add-name'), WEST_NAME, { label: '西の片の名前' });
    await ctx.type(page.getByTestId('add-kind-label'), ISLAND_KIND, { label: '西の片の種別' });
    await ctx.pause(500);
    await ctx.click(page.getByTestId('add-save'), { label: '西の片を保存' });
    await expect(form).toHaveCount(0, { timeout: 30_000 });
    const westRow = page.locator('[data-testid^="feature-list-item-"]').filter({ has: page.getByText(WEST_NAME, { exact: true }) });
    await expect(westRow).toHaveCount(1);
    await ctx.pause(1500);

    // 4. 西の片に印を付け、［⇄ 所属］で所属変更、既存の上位領域「カナダ」の下へ（帰属）。
    const westRowId = ((await westRow.getAttribute('data-testid')) ?? '').replace(/^feature-list-item-/, '');
    expect(westRowId, '西の片の一覧の行').not.toBe('');
    expect(westRowId).not.toBe(HANS);
    await markInLedger(ctx, westRowId, 1, { label: '西の片に印を付ける' });
    await ctx.pause(500);
    await pickTool(ctx, 'edit.reparent', { label: '所属の道具' });
    await ctx.pause(500);
    await openReparentOptions(ctx, { label: '所属変更を確定（西の片）' });
    await expect(page.getByTestId('reparent-parent-existing')).toBeChecked();
    await ctx.pause(800);
    await ctx.click(page.getByTestId(`reparent-parent-existing-pick-item-${CANADA}`), { label: 'カナダを選ぶ' });
    await confirmReparent(ctx, [REPARENT_STRINGS.previewInto(1, CANADA_NAME)], { label: '下見を読んで確定（カナダ）' });
    await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation));
    await ctx.pause(1500);

    // 5. 東の片（ハンス島）に印を付け、デンマーク王国の下へ。
    await markInLedger(ctx, HANS, 1, { label: '東の片に印を付ける' });
    await ctx.pause(500);
    await openReparentOptions(ctx, { label: '所属変更を確定（東の片）' });
    await expect(page.getByTestId('reparent-parent-existing')).toBeChecked();
    await ctx.pause(800);
    await ctx.click(page.getByTestId(`reparent-parent-existing-pick-item-${DENMARK}`), { label: 'デンマーク王国を選ぶ' });
    await confirmReparent(ctx, [REPARENT_STRINGS.previewInto(1, DENMARK_NAME)], { label: '下見を読んで確定（デンマーク王国）' });
    await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation));
    await ctx.pause(1500);

    // 6. ［✦ 選択］に戻す。東の片は選ばれたまま。名前と種別を書き換えて、2022 年の錨に保存する。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await expect(active).toHaveText(HANS);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域がデンマーク王国' });
    await expect(parentValue).toHaveText(DENMARK_NAME);
    await ctx.pause(1500);
    await typeIntoProperty(ctx, 'name', EAST_NAME, { label: '東の片の名前' });
    await typeIntoProperty(ctx, 'kindLabel', ISLAND_KIND, { label: '東の片の種別' });
    await ctx.pause(500);
    await expect(save).toHaveText(
      new RegExp(`^(${EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(Y2022))}|${EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(Y2022))})$`),
    );
    await ctx.click(save, { label: '東の片を 2022 年の錨に保存' });
    await expect(save).toBeDisabled();
    await ctx.pause(1500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(800);

    // 7. 2021 年と 2022 年を見比べる（2021 年は 1 つの係争地、2022 年は 2 つの片が別の国の下）。
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    await jumpYear(ctx, Y2021, { label: `${whenText(Y2021)}へ戻る` });
    await expect(row(HANS)).toHaveText(HANS_NAME);
    await expect(row(westRowId)).toHaveCount(0);
    await ctx.pause(2500);
    await jumpDay(ctx, Y2022, { label: `${whenText(Y2022)}へ進む` });
    await expect(page.getByTestId('unified-list')).toContainText(EAST_NAME);
    await ctx.pause(2500);

    // 8. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(Y2022));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 1. データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査。形の検査も 0 件）。
    expectSampleFileClean(report);
    // 2. 地物は 6 つ（始まりの 5 つ＋西の片）。
    const originals = [DENMARK, GREENLAND, CANADA, NUNAVUT, HANS].map(String);
    const ids = saved.histories.map((h) => String(h.featureId));
    expect(ids).toHaveLength(6);
    const west = ids.find((id) => !originals.includes(id));
    if (west === undefined) throw new Error('西の片が無い');
    // 3. 島（hans-island）の錨は 1999 年と 2022 年。1999 年は係争地で最上位、2022 年は東の片でデンマーク王国の下。
    expect(anchorSpans(saved, HANS).map(([s]) => s), 'ハンス島の錨の開始の年').toEqual([Y1999, whenText(Y2022)]);
    const values = (f: Feature) => ({
      name: f.attributes.name,
      kind: f.kindLabel,
      parent: f.parentId === undefined ? undefined : String(f.parentId),
    });
    expect(values(featureAtTime(saved, Y1999, HANS))).toEqual({ name: HANS_NAME, kind: DISPUTED_KIND, parent: undefined });
    expect(ringsOf(featureAtTime(saved, Y1999, HANS))).toEqual(ringsOf(featureAtTime(pristine, Y1999, HANS)));
    expect(ringsOf(featureAtTime(saved, Y1999, HANS))).toHaveLength(1);
    expect(topLevelIdsAtTime(saved, Y2021)).toContain(HANS);
    expect(values(featureAtTime(saved, Y2022, HANS))).toEqual({ name: EAST_NAME, kind: ISLAND_KIND, parent: DENMARK });
    expect(anchorSpans(pristine, NUNAVUT)).toEqual([[whenText(NUNAVUT_START), null]]);
    expect(anchorSpans(pristine, CANADA)).toEqual([[whenText(NUNAVUT_START), null]]);
    expect(topLevelIdsAtTime(saved, timePointYearMonthDay(2022, 6, 13))).toContain(HANS);
    // 4. 西の片は 2022 年から、種別「島」、カナダの下。
    expect(anchorSpans(saved, west).map(([s]) => s), '西の片の錨の開始の年').toEqual([whenText(Y2022)]);
    expect(featuresAtTime(saved, Y2021).map((f) => String(f.id))).not.toContain(west);
    expect(values(featureAtTime(saved, Y2022, west))).toEqual({ name: WEST_NAME, kind: ISLAND_KIND, parent: CANADA });
    // 5. 東西の片は切り口の頂点を共有する。
    const eastIds = new Set(ringsOf(featureAtTime(saved, Y2022, HANS)).flat());
    const shared = [...new Set(ringsOf(featureAtTime(saved, Y2022, west)).flat())].filter((id) => eastIds.has(id));
    expect(shared.length, '東西の片が共有する頂点').toBeGreaterThanOrEqual(2);
    // 6. 西の片の面積は、島の面積のおよそ 40%（地球の上で測る）。
    const island = areaKm2(pristine, Y1999, HANS);
    const westArea = areaKm2(saved, Y2022, west);
    const eastArea = areaKm2(saved, Y2022, HANS);
    console.log(
      `[23-hans-island] 地球の上の面積: 島 ${island.toFixed(3)} km²、西の片 ${westArea.toFixed(3)} km²（${((westArea / island) * 100).toFixed(1)}%）、東の片 ${eastArea.toFixed(3)} km²`,
    );
    expect(Math.abs(westArea / island - WEST_SHARE), '西の片の面積の割合').toBeLessThan(WEST_SHARE_TOLERANCE);
    expect(Math.abs(westArea + eastArea - island) / island, '2 つの片の和が島の面積').toBeLessThan(0.001);
    // 7. 2022 年のカナダの下位領域はヌナブト準州と西の片、デンマーク王国の下位領域はグリーンランドと東の片。
    expect(childIdsAtTime(saved, Y2022, CANADA)).toEqual([NUNAVUT, west].sort());
    expect(childIdsAtTime(saved, Y2022, DENMARK)).toEqual([GREENLAND, HANS].sort());
    // 1999 年と 2021 年の姿は始まりのファイルと同じ。
    for (const year of [NUNAVUT_START, Y2021, timePointYearMonthDay(2022, 6, 13)]) {
      expect(timeDigest(saved, year), `${whenText(year)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, year));
    }
  },
  // 通った回だけ、前後のファイルを manual/out/23-hans-island.gimoza と 23-hans-island-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
