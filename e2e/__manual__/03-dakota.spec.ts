// マニュアルの見本 03「ダコタ準州の分割（1889 年）」の録画。型は見本 01（`01-czechoslovakia.spec.ts`）を写した。
//
// 録り直しは 2 行（下絵や `manual/samples/03-dakota/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/03-dakota.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/03-dakota.webm` と、動画の記録 `03-dakota.json`（録画したコミット・日時・
// 操作ごとの時刻）、前後のファイル `manual/out/03-dakota.gimoza` と `03-dakota-after.gimoza`。
// サイトは続けて `npm run manual:site`。
//
// 筋書き（`manual/samples/03-dakota/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って一時の置き場で開き、1888 年を表示し、地図をアメリカ合衆国
//         （ダコタ準州とまわりの 3 州）に寄せ、鍵を開け、一覧を縮める。
//   録画: ［深さ ▾］で深さを 1 にして 4 つの州を分けて見せる → 地図でダコタ準州を選び 1888 年の値を見せる
//         → 年の欄と［月日 ▾］で 1889 年 11 月 2 日へ → ［✂ 分割］→ ダコタ準州 → モンタナの中とミネソタの中の 2 点 →
//         ［分断線を確定］→ 板で南の片が引き継ぐのを見せて［引き継ぎ先を確定］→ 新しい北の片に
//         名前「ノースダコタ」・種別「州」で［保存］→ ［✦ 選択］で南の片 → 名前「サウスダコタ」・種別「州」
//         →［1889年11月2日の錨を上書き保存］→ 1888 年と 1889 年の 11 月 2 日を行き来 → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、筋書きの「保存したファイルで確かめること」の 8 つ
//         （食い違い 0・形の検査 0、地物 6 つ、元の地物の錨と値、ノースダコタ、合衆国の下位領域、
//         切り口の頂点の共有と三つ角からの距離、北の片の面積の比、1888 年が始まりのファイルと同じ）。

import { expect, type Page } from '@playwright/test';

import { historicalShapeProblems } from '../../manual/tools/historical-shape';
import type { Feature } from '../../src/domain/feature';
import { createGeoParams } from '../../src/domain/geo/geo-params';
import { ringAreaKm2 } from '../../src/domain/geo/geodesy';
import type { DomainProject } from '../../src/domain/persistence/index';
import { asFeatureId } from '../../src/domain/ids';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { KNIFE_STRINGS } from '../../src/ui/knife/strings';
import { verticesAt } from '../../src/ui/live-lookup';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { DISPLAY_CONTROL_STRINGS } from '../../src/ui/shell/strings';
import { pickTool, propertyField, typeIntoProperty } from './edit-steps';
import { recordScenario } from './recorder';
import {
  childIdsAtTime,
  expectSampleFileClean,
  featureAtTime,
  featuresAtTime,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
} from './sample';
import { jumpDay, saveAsFromMenu, stepYear } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '03-dakota';
/** 保存の名前。ダウンロードの「保存した後のファイル」（`manual/out/03-dakota-after.gimoza`）と同じ名前にした。 */
const SAVED_FILE = '03-dakota-after.gimoza';
/** `sample.json` の地物の id と名前。 */
const USA = asFeatureId('usa');
const USA_NAME = 'アメリカ合衆国';
const DAKOTA = asFeatureId('dakota');
const DAKOTA_NAME = 'ダコタ準州';
const TERRITORY_KIND = '準州';
const MINNESOTA = asFeatureId('minnesota');
const MONTANA = asFeatureId('montana');
const WYOMING = asFeatureId('wyoming');
const NORTH_NAME = 'ノースダコタ';
const SOUTH_NAME = 'サウスダコタ';
const STATE_KIND = '州';
const BEFORE = 1888;
/** 2 つの州が同時にできた日。 */
const SPLIT = timePointYearMonthDay(1889, 11, 2);
/** 分割の前日。ダコタ準州が 1 つの面のまま残っていることを確かめる。 */
const DAY_BEFORE_SPLIT = timePointYearMonthDay(1889, 11, 1);
/** 1 年戻したときの歴上点（同じ月日）。 */
const BACK = timePointYearMonthDay(BEFORE, 11, 2);
/** 地図で押す点（南側＝現在のサウスダコタの中央付近と、北側＝現在のノースダコタの中央付近）。 */
const IN_SOUTH = { lon: -100.3, lat: 44.5 } as const;
const IN_NORTH = { lon: -100.5, lat: 47.4 } as const;
/**
 * 分割の線の 2 点（`scenario.md` の「分割の線の座標」）。南北ダコタの境の両端（三つ角）を通る直線を、
 * 両側へ 1 度ずつ延ばした点。1 点目はモンタナの中、2 点目はミネソタの中。
 */
const CUT_WEST = { lon: -105.044891, lat: 45.942057 } as const;
const CUT_EAST = { lon: -95.556342, lat: 45.941716 } as const;
/** 三つ角（モンタナとの西の端、ミネソタとの東の端）と、切り口の端に許す距離（度）。 */
const TRIPLE_WEST = { lon: -104.044891, lat: 45.942021 } as const;
const TRIPLE_EAST = { lon: -96.556342, lat: 45.941752 } as const;
const TRIPLE_TOLERANCE_DEG = 0.05;
/**
 * 北側の片の面積比（Natural Earth の南北ダコタを、アプリと同じ `ringAreaKm2` で地球上で測った比
 * 182,644 ÷ (182,644 + 199,332) = 0.478。実際の州の面積比も 0.478）と許容幅。
 */
const NORTH_AREA_RATIO = 0.478;
const NORTH_AREA_TOLERANCE = 0.005;

/** 面の輪ごとの頂点の id。 */
function ringsOf(feature: Feature): string[][] {
  if (!('shape' in feature)) throw new Error(`${String(feature.id)} が面ではない`);
  return feature.shape.rings.map((r) => r.vertexIds.map(String));
}

/** その年の頂点の座標を引く。 */
function coordinatesAt(project: DomainProject, at: When): (id: string) => { lon: number; lat: number } {
  const byId = verticesAt(project, toTimePoint(at)).byId;
  return (id) => {
    const vertex = [...byId.values()].find((v) => String(v.id) === id);
    if (vertex === undefined) throw new Error(`${whenText(at)}に頂点 ${id} が無い`);
    return vertex.coordinate;
  };
}

/** 面積を測る惑星（新規作成の既定。画面の面積と同じ。比なので赤道長には依らない）。 */
const EARTH = createGeoParams(40075, 0);

/** 輪の面積（km²。アプリの面積と同じ関数で、地球の上で測る）。 */
function ringArea(ring: readonly string[], at: (id: string) => { lon: number; lat: number }): number {
  return ringAreaKm2(ring.map(at), EARTH);
}

/** 輪の頂点の id と座標を並べた要約（形が同じかを比べる）。 */
function ringDigest(rings: readonly (readonly string[])[], at: (id: string) => { lon: number; lat: number }): string {
  return JSON.stringify(rings.map((r) => r.map((id) => [id, at(id).lon, at(id).lat])));
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page: Page, files) => {
    // アメリカ合衆国の行で寄せると、ダコタ準州とまわりの 3 州（西経 116〜89 度・北緯 41〜49 度）が画面に入る。
    await openSample(page, files, { sampleId: SAMPLE_ID, year: BEFORE, frame: USA });
    // 一覧は 5 行が入れば足りる。鍵を開けた後の「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 250);
    // 筋書きの準備のとおり、鍵は録画の前に開けておく（見本 01 で鍵を開ける所は見せた）。
    await page.getByTestId('mode-view').click();
    await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'false');
    // 鍵に残る焦点の枠を外す（地図の左上の隅。何も無い所）。
    await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const nameField = propertyField(ctx, 'name');
    const kindField = propertyField(ctx, 'kindLabel');
    const parentValue = page.getByTestId('parent-value');
    const saveButton = page.getByTestId('save-button');
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);

    // 操作の名前（`label`）は動画の記録（`03-dakota.json`）に残り、見本のページ
    // （`manual/samples/03-dakota/page.json`）の手順の時刻はそこから取る。

    // 1. 1888 年の姿。深さ 0 では、アメリカ合衆国の下の 4 つが 1 つの灰色の面に見える。
    //    ［深さ ▾］の［＋］で深さを 1 にして、ダコタ準州とまわりの 3 州を分けて見せる。
    ctx.mark('1888 年の姿');
    await ctx.pause(2000);
    const depthButton = page.getByTestId('option-depth-button');
    await ctx.click(depthButton, { label: '深さを開く' });
    await expect(depthButton).toHaveAttribute('aria-expanded', 'true');
    await ctx.pause(600);
    await ctx.click(page.getByRole('button', { name: DISPLAY_CONTROL_STRINGS.globalDepthUpLabel, exact: true }), {
      label: '深さを 1 に',
    });
    await expect(page.getByTestId('global-depth-readout')).toContainText(`${DISPLAY_CONTROL_STRINGS.globalDepthLabel}: 1`);
    await ctx.pause(1000);
    await ctx.click(depthButton);
    await expect(depthButton).toHaveAttribute('aria-expanded', 'false');
    await ctx.pause(1200);

    // 地図でダコタ準州を押し、右の欄の名前・種別・上位領域を見せる。
    await ctx.click(await ctx.mapPoint(IN_SOUTH), { label: '地図でダコタ準州を選ぶ' });
    await expect(active).toHaveText(DAKOTA);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(DAKOTA_NAME);
    await expect(kindField).toHaveValue(TERRITORY_KIND);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(parentValue).toHaveText(USA_NAME);
    await ctx.pause(1500);

    // 2. 1889 年 11 月 2 日: ［✂ 分割］でダコタ準州を南北に分ける。
    await jumpDay(ctx, SPLIT, { label: '1889 年 11 月 2 日へ' });
    await ctx.pause(1000);
    // 地図で選んだダコタ準州が、そのまま分割の対象になる。
    await pickTool(ctx, 'edit.knife', { label: '分割の道具' });
    await expect(page.getByTestId('option-bar-target')).toContainText(DAKOTA_NAME);
    await ctx.pause(1000);
    await ctx.click(await ctx.mapPoint(CUT_WEST), { label: '分断線の 1 点目（モンタナの中）' });
    await ctx.click(await ctx.mapPoint(CUT_EAST), { label: '分断線の 2 点目（ミネソタの中）' });
    await expect(page.getByTestId('knife-cut-count')).toHaveText('2');
    await ctx.pause(1200);
    const confirmCut = page.getByTestId('knife-confirm-cut');
    await expect(confirmCut).toBeEnabled();
    await ctx.click(confirmCut, { label: '分断線を確定' });
    const inheritor = page.getByTestId('knife-inheritor-dialog');
    await expect(inheritor).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('knife-rejected')).toHaveCount(0);
    // 既定はいちばん大きい片で、南の片（1）が「ダコタ準州」として残る。
    await expect(page.getByTestId('knife-choose-0')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('knife-choose-0')).toContainText('（南・');
    const southLabel = (await page.getByTestId('knife-choose-0').textContent()) ?? '';
    await expect(page.getByTestId('knife-inherit-sentence')).toHaveText(
      KNIFE_STRINGS.inheritSentence(southLabel.trim(), DAKOTA_NAME, 1),
    );
    await ctx.pause(4000);
    await ctx.click(page.getByTestId('knife-confirm-inheritor'), { label: '引き継ぎ先を確定' });
    await expect(inheritor).toHaveCount(0);
    // 新しい北の片の名前と種別を入れて［保存］。
    const form = page.getByTestId('add-property-form');
    await expect(form).toBeVisible();
    await ctx.pause(1000);
    await ctx.type(page.getByTestId('add-name'), NORTH_NAME, { label: '北の片の名前' });
    await ctx.type(page.getByTestId('add-kind-label'), STATE_KIND, { label: '北の片の種別' });
    await ctx.pause(600);
    await ctx.click(page.getByTestId('add-save'), { label: '北の片を保存' });
    await expect(form).toHaveCount(0, { timeout: 30_000 });
    await expect(row(DAKOTA)).toBeVisible();
    await ctx.pause(1500);

    // 3. ［✦ 選択］に戻して南の片（まだ「ダコタ準州」）を押し、名前「サウスダコタ」・種別「州」にして保存。
    //    分割の後も南の片が選ばれたままで、選んでいる面をもう一度押すと上位領域（アメリカ合衆国）が選ばれる
    //    （アプリの動き）。Esc で選びを外してから押す。
    await ctx.click(page.getByTestId('tool-edit.select'), { label: '選択の道具' });
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(IN_SOUTH), { label: '地図で南の片を選ぶ' });
    await expect(active).toHaveText(DAKOTA);
    await ctx.scrollUntilVisible(nameField, panelBody);
    await expect(nameField).toHaveValue(DAKOTA_NAME);
    await ctx.pause(1000);
    await ctx.type(nameField, SOUTH_NAME, { label: '南の片の名前' });
    await typeIntoProperty(ctx, 'kindLabel', STATE_KIND, { label: '南の片の種別' });
    await expect(saveButton).toHaveText(EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(SPLIT)));
    await ctx.pause(600);
    await ctx.click(saveButton, { label: '1889 年 11 月 2 日の錨を上書き保存' });
    await expect(page.getByTestId('save-no-change-note')).toBeVisible();
    await ctx.pause(1200);
    // 北の片も地図で押して、名前と種別を見せる（Esc で選びを外してから押す）。
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(IN_NORTH), { label: '地図で北の片を選ぶ' });
    await expect(nameField).toHaveValue(NORTH_NAME);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(kindField).toHaveValue(STATE_KIND);
    await ctx.pause(1800);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(800);

    // 4. 1 年ずつ動かして、1888 年と 1889 年の 11 月 2 日を行き来して見比べる（1888 年はダコタ準州が 1 つの面のまま）。
    for (let i = 0; i < 2; i += 1) {
      await stepYear(ctx, -1, BACK, { label: '1888 年へ戻る' });
      await expect(row(DAKOTA)).toHaveText(DAKOTA_NAME);
      await ctx.pause(1800);
      await stepYear(ctx, 1, SPLIT, { label: '1889 年へ進む' });
      await expect(row(DAKOTA)).toHaveText(SOUTH_NAME);
      await expect(page.getByTestId('unified-list')).toContainText(NORTH_NAME);
      await ctx.pause(1800);
    }

    // 5. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(SPLIT));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 1. データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査。生成器の形の検査も 0 件）。
    expectSampleFileClean(report);
    // 2. 地物は 6 つ（始まりの 5 つ＋ノースダコタ）。
    const originals = [USA, DAKOTA, MINNESOTA, MONTANA, WYOMING].map(String);
    const ids = saved.histories.map((h) => String(h.featureId));
    expect(ids).toHaveLength(6);
    const newIds = ids.filter((id) => !originals.includes(id));
    expect(newIds, '新しい地物は 1 つ').toHaveLength(1);
    const north = newIds[0]!;
    // 3. 元の地物（dakota）の錨は 1882 年と 1889 年 11 月 2 日。1882 年はダコタ準州、1889 年はサウスダコタ（州）。
    const dakotaSeries = saved.histories.find((h) => h.featureId === DAKOTA)?.series;
    expect(dakotaSeries?.entries.map((e) => e.start), 'ダコタの錨の始まり').toEqual([toTimePoint(1882), SPLIT]);
    const values = (f: Feature) => ({
      name: f.attributes.name,
      kind: f.kindLabel,
      parent: f.parentId === undefined ? undefined : String(f.parentId),
    });
    expect(values(featureAtTime(saved, 1882, DAKOTA))).toEqual({ name: DAKOTA_NAME, kind: TERRITORY_KIND, parent: USA });
    expect(values(featureAtTime(saved, SPLIT, DAKOTA))).toEqual({ name: SOUTH_NAME, kind: STATE_KIND, parent: USA });
    // 4. ノースダコタは 1889 年 11 月 2 日から、種別「州」、上位領域はアメリカ合衆国。
    const northSeries = saved.histories.find((h) => String(h.featureId) === north)?.series;
    expect(northSeries?.entries.map((e) => e.start), 'ノースダコタの錨の始まり').toEqual([SPLIT]);
    // 分割の前の日は、ノースダコタが無く、ダコタ準州が元の名前・種別・上位領域で 1 つの面のまま残る。
    // 準州が消えていても通らないよう、存在と形の両方を見る（形は始まりのファイルと比べる）。
    expect(featuresAtTime(saved, DAY_BEFORE_SPLIT).map((f) => String(f.id))).not.toContain(north);
    expect(values(featureAtTime(saved, DAY_BEFORE_SPLIT, DAKOTA))).toEqual({
      name: DAKOTA_NAME,
      kind: TERRITORY_KIND,
      parent: USA,
    });
    expect(ringsOf(featureAtTime(saved, DAY_BEFORE_SPLIT, DAKOTA))).toHaveLength(1);
    expect(
      historicalShapeProblems(pristine, saved, DAY_BEFORE_SPLIT),
      `${whenText(DAY_BEFORE_SPLIT)}の姿が始まりのファイルと同じ（共有境の細分のみ許す）`,
    ).toEqual([]);
    expect(featuresAtTime(saved, BEFORE).map((f) => String(f.id))).not.toContain(north);
    expect(values(featureAtTime(saved, SPLIT, north))).toEqual({ name: NORTH_NAME, kind: STATE_KIND, parent: USA });
    // 5. 1889 年の合衆国の下位領域に、ノースダコタとサウスダコタがある。
    expect(childIdsAtTime(saved, SPLIT, USA)).toEqual([DAKOTA, MINNESOTA, MONTANA, WYOMING, north].sort());
    // 6. 南北の境: 南北の片は切り口の頂点を共有し、西の端はモンタナ、東の端はミネソタの輪にも入っている。
    const at = coordinatesAt(saved, SPLIT);
    const northRings = ringsOf(featureAtTime(saved, SPLIT, north));
    const southRings = ringsOf(featureAtTime(saved, SPLIT, DAKOTA));
    const southIds = new Set(southRings.flat());
    const shared = [...new Set(northRings.flat())].filter((id) => southIds.has(id));
    expect(shared.length, '南北の片が共有する頂点').toBeGreaterThanOrEqual(2);
    const byLon = [...shared].sort((a, b) => at(a).lon - at(b).lon);
    const westEnd = byLon[0]!;
    const eastEnd = byLon[byLon.length - 1]!;
    expect(ringsOf(featureAtTime(saved, SPLIT, MONTANA)).flat(), '切り口の西の端がモンタナの輪にある').toContain(westEnd);
    expect(ringsOf(featureAtTime(saved, SPLIT, MINNESOTA)).flat(), '切り口の東の端がミネソタの輪にある').toContain(eastEnd);
    const distance = (p: { lon: number; lat: number }, q: { lon: number; lat: number }) =>
      Math.hypot(p.lon - q.lon, p.lat - q.lat);
    expect(distance(at(westEnd), TRIPLE_WEST), '西の端と三つ角の距離（度）').toBeLessThan(TRIPLE_TOLERANCE_DEG);
    expect(distance(at(eastEnd), TRIPLE_EAST), '東の端と三つ角の距離（度）').toBeLessThan(TRIPLE_TOLERANCE_DEG);
    // モンタナとミネソタの形は、切り口の端を 1 つずつ足しただけ（ほかの頂点の id と座標は 1888 年のまま）。
    const before = coordinatesAt(pristine, BEFORE);
    for (const [id, end] of [
      [MONTANA, westEnd],
      [MINNESOTA, eastEnd],
    ] as const) {
      const after = ringsOf(featureAtTime(saved, SPLIT, id)).map((r) => r.filter((v) => v !== end));
      expect(ringDigest(after, at), `${id} の形は切り口の端のほか 1888 年と同じ`).toBe(
        ringDigest(ringsOf(featureAtTime(pristine, BEFORE, id)), before),
      );
    }
    // 7. 北の片の面積は、南北の和のおよそ 49%。
    const northArea = northRings.reduce((sum, r) => sum + ringArea(r, at), 0);
    const southArea = southRings.reduce((sum, r) => sum + ringArea(r, at), 0);
    expect(Math.abs(northArea / (northArea + southArea) - NORTH_AREA_RATIO), '北の片の面積の比').toBeLessThan(
      NORTH_AREA_TOLERANCE,
    );
    // 8. 1888 年の姿は変わっていない（共有境に追加された細分点だけを許す）。
    expect(historicalShapeProblems(pristine, saved, BEFORE), `${whenText(BEFORE)}の姿が始まりのファイルと同じ（共有境の細分のみ許す）`).toEqual([]);
    expect(ringsOf(featureAtTime(saved, BEFORE, DAKOTA))).toHaveLength(1);
  },
  // 通った回だけ、前後のファイルを manual/out/03-dakota.gimoza と 03-dakota-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
