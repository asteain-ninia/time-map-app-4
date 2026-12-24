// マニュアルの見本 22「南極の重なる領有の主張（1957 年・1961 年・1962 年）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（`manual/samples/22-antarctic-claims/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/22-antarctic-claims.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/22-antarctic-claims.webm` と動画の記録 `22-antarctic-claims.json`、前後のファイル
// `manual/out/22-antarctic-claims.gimoza` と `22-antarctic-claims-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 係争地の書き方の型のうち、この見本が見せるのは 1 つ: 主張の範囲の縁を線情報で描き、主張する国ごとの種別で
// 見え方を切り替える（面は重なれないので、重なる主張は線で描く）。
//
// 筋書き（`manual/samples/22-antarctic-claims/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き、1957 年を表示し、地図を南緯 50 度より南・西経 100〜10 度に寄せ、
//         鍵を開ける。グリッドは新規作成の既定のまま（表示する・10 度）。
//   録画: 地図でチリの線を選び、名前・種別・作業メモ → アルゼンチンの線を選ぶ（南緯 60 度の上の共有頂点の印）
//         → 1961 年へ → 2 本の線の作業メモに条約の文を書き足して、それぞれ［1961年に錨を作って保存］→ 1962 年へ
//         → ［╱ 線］で、吸着 ▾ の［グリッド］を入れ、4 点を置いて［線を確定］→ 名前と種別を入れて［保存］
//         → ［✦ 選択］で英国の線を選び、作業メモを入れて保存 → ［表示 ▾］で 1 か国ずつの主張を見せる
//         → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、筋書きの「保存したファイルで確かめること」の 6 つ。

import { expect } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { ADD_STRINGS } from '../../src/ui/add/strings';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { leaveViewMode } from '../helpers';
import { propertyField } from './edit-steps';
import { appendToMemo, closeDisplayMenu, openDisplayMenu, showMemo, toggleKindLabel } from './line-memo';
import { featureVertexIds, vertexIdNear } from './ops';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  expectSampleFileClean,
  featureAtYear,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  vertexDigest,
  yearDigest,
} from './sample';
import { jumpYear, saveAsFromMenu, yearText } from './steps';

const SAMPLE_ID = '22-antarctic-claims';
const SAVED_FILE = '22-antarctic-claims-after.gimoza';
/** `sample.json` の地物の id と名前・種別。 */
const CHILE = asFeatureId('chile-claim');
const CHILE_NAME = 'チリ南極領';
const CHILE_KIND = 'チリの主張';
const ARGENTINA = asFeatureId('argentina-claim');
const ARGENTINA_NAME = 'アルゼンチン南極';
const ARGENTINA_KIND = 'アルゼンチンの主張';
/** 録画で描く英国の線。 */
const BRITAIN_NAME = '英領南極地域';
const BRITAIN_KIND = '英国の主張';
const BRITAIN_MEMO =
  '英国の主張: 南緯 60 度より南、西経 20 度から 80 度。英領南極地域は 1962-03-03 にできた。主張のもとは 1908 年と 1917 年の勅許状。';
const Y1957 = 1957;
const Y1961 = 1961;
const Y1962 = 1962;
/** 2 本の線の作業メモの末尾に書き足す文（`scenario.md` の 2-2）。 */
const TREATY_ADDITION = '1961-06-23 に南極条約が発効し、主張は凍結された（新しい主張と広げることを止める）。';
/** 地図を寄せる真ん中と、入れる範囲（南緯 50 度より南、西経 100〜10 度）。 */
const VIEW_CENTER = { lon: -55, lat: -70 } as const;
const VIEW_SPAN = { lon: 95, lat: 44 } as const;
/** 地図で線を押す所（それぞれの線だけが通る経線の上。ほかの線の頂点から離れている）。 */
const ON_CHILE = { lon: -90, lat: -75.5 } as const;
const ON_ARGENTINA = { lon: -25, lat: -75.5 } as const;
const ON_BRITAIN = { lon: -20, lat: -75.5 } as const;
/**
 * 英国の線の 4 点（`scenario.md` の 3-3）。押す所と、グリッド（10 度）か頂点に吸着した後の所。南緯 90 度は地図の下の
 * 端なので、端の少し上（南緯 87 度）を押して、グリッドで 90 度へ寄せる。
 */
const BRITAIN_CLICKS = [
  { lon: -80, lat: -87 },
  { lon: -80, lat: -60 },
  { lon: -20, lat: -60 },
  { lon: -20, lat: -87 },
] as const;
const BRITAIN_VERTICES = [
  { lon: -80, lat: -90 },
  { lon: -80, lat: -60 },
  { lon: -20, lat: -60 },
  { lon: -20, lat: -90 },
] as const;
/** 吸着した座標に許す差（度）。 */
const SNAP_TOLERANCE_DEG = 0.01;

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: Y1957 });
    const box = (await page.getByTestId('map-input-layer').boundingBox())!;
    await frameMapAt(page, VIEW_CENTER, Math.min(box.width / VIEW_SPAN.lon, box.height / VIEW_SPAN.lat));
    // 一覧は 3 行あれば足りる。「選んだ地物」の欄を広くしておく（一覧はこれより低くできない）。
    await setListHeight(page, 180);
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
    await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const nameField = propertyField(ctx, 'name');
    const kindField = propertyField(ctx, 'kindLabel');
    const save = page.getByTestId('save-button');

    // 1. 1957 年の姿。地図でチリの線を選び、名前・種別・作業メモを見せる。
    ctx.mark(`${yearText(Y1957)}の姿`);
    await ctx.pause(2000);
    await ctx.click(await ctx.mapPoint(ON_CHILE), { label: '地図でチリの線を選ぶ' });
    await expect(active).toHaveText(CHILE);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(CHILE_NAME);
    await expect(kindField).toHaveValue(CHILE_KIND);
    await ctx.pause(1500);
    await showMemo(ctx, { label: '作業メモを開く' });
    await ctx.pause(2500);
    // アルゼンチンの線を選ぶ。南緯 60 度の上の西経 53〜74 度は、2 本の線が同じ頂点を通る（共有頂点の印が出る）。
    await ctx.press('Escape');
    await ctx.click(await ctx.mapPoint(ON_ARGENTINA), { label: '地図でアルゼンチンの線を選ぶ' });
    await expect(active).toHaveText(ARGENTINA);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(ARGENTINA_NAME);
    await expect(kindField).toHaveValue(ARGENTINA_KIND);
    await ctx.pause(3500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 2. 1961 年: 2 本の線の作業メモに条約の文を書き足し、それぞれ 1961 年に錨を作って保存する。
    await jumpYear(ctx, Y1961, { label: `${yearText(Y1961)}へ` });
    await ctx.pause(1000);
    for (const [id, at, who] of [
      [CHILE, ON_CHILE, 'チリ'],
      [ARGENTINA, ON_ARGENTINA, 'アルゼンチン'],
    ] as const) {
      await ctx.click(await ctx.mapPoint(at), { label: `地図で${who}の線を選ぶ（1961 年）` });
      await expect(active).toHaveText(id);
      await ctx.pause(600);
      await appendToMemo(ctx, TREATY_ADDITION, { label: `${who}の作業メモに書き足す` });
      await ctx.pause(600);
      await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(yearText(Y1961)));
      await ctx.click(save, { label: `${who}の線を 1961 年に錨を作成して保存` });
      await expect(save).toBeDisabled();
      await ctx.pause(1200);
      await ctx.press('Escape');
      await expect(active).toHaveText('');
      await ctx.pause(500);
    }

    // 3. 1962 年: ［╱ 線］で、吸着 ▾ の［グリッド］を入れ、英国の主張の線を 4 点で描く。
    await jumpYear(ctx, Y1962, { label: `${yearText(Y1962)}へ` });
    await ctx.pause(1000);
    const lineTool = page.getByTestId('tool-add.line');
    await ctx.click(lineTool, { label: '線の道具' });
    await expect(lineTool).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('add-input-layer')).toBeVisible();
    await ctx.pause(600);
    const snapButton = page.getByTestId('option-snap-button');
    await ctx.click(snapButton, { label: '吸着を開いてグリッドを入れる' });
    const gridSnap = page.getByTestId('add-grid-snap');
    await expect(gridSnap).toBeVisible();
    await ctx.click(gridSnap);
    await expect(gridSnap).toBeChecked();
    await ctx.pause(800);
    await ctx.click(snapButton);
    await expect(gridSnap).toBeHidden();
    await ctx.pause(500);
    const nextStep = page.getByTestId('option-bar-next-step');
    for (const [i, at] of BRITAIN_CLICKS.entries()) {
      if (i === 1) {
        // 2 点目はチリの線の頂点に吸着させる。押す前に、予告「「チリ南極領」の頂点に合わせます」が出るのを確かめる。
        await ctx.glide(await ctx.mapPoint(at), { label: 'チリの線の頂点に合わせる' });
        await expect(nextStep).toContainText(ADD_STRINGS.snapPreview(CHILE_NAME));
        await ctx.pause(1500);
      }
      await ctx.click(await ctx.mapPoint(at), i === 0 ? { label: '英国の線の点を順に置く' } : undefined);
      await expect(page.getByTestId('add-vertex-count')).toHaveText(String(i + 1));
      await ctx.pause(400);
    }
    const complete = page.getByTestId('add-complete');
    await expect(complete).toHaveText(ADD_STRINGS.completeLine);
    await ctx.click(complete, { label: '線を確定' });
    const form = page.getByTestId('add-property-form');
    await expect(form).toBeVisible();
    await ctx.pause(600);
    await ctx.type(page.getByTestId('add-name'), BRITAIN_NAME, { label: '英国の線の名前' });
    await ctx.type(page.getByTestId('add-kind-label'), BRITAIN_KIND, { label: '英国の線の種別' });
    await ctx.pause(400);
    await ctx.click(page.getByTestId('add-save'), { label: '英国の線を保存' });
    await expect(form).toHaveCount(0);
    await ctx.pause(1200);

    // ［✦ 選択］に戻し、英国の線を選んで作業メモを入れ、1962 年の錨に保存する。
    await ctx.click(page.getByTestId('tool-edit.select'), { label: '選択の道具' });
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await ctx.click(await ctx.mapPoint(ON_BRITAIN), { label: '地図で英国の線を選ぶ' });
    await expect(active).not.toHaveText('');
    await expect(nameField).toHaveValue(BRITAIN_NAME);
    await ctx.pause(600);
    await appendToMemo(ctx, BRITAIN_MEMO, { label: '英国の線の作業メモを打つ', delayMs: 35 });
    await ctx.pause(600);
    await expect(save).toHaveText(
      new RegExp(`^(${EDIT_PLAN_STRINGS.saveLabelOverwrite(yearText(Y1962))}|${EDIT_PLAN_STRINGS.saveLabelNewAnchor(yearText(Y1962))})$`),
    );
    await ctx.click(save, { label: '英国の線を 1962 年の錨に保存' });
    await expect(save).toBeDisabled();
    await ctx.pause(1200);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 4. ［表示 ▾］で 1 か国ずつの主張を見せる（チリだけ → アルゼンチンと英国 → 3 本を重ねて）。
    await openDisplayMenu(ctx, { label: '表示を開く' });
    await ctx.pause(800);
    await toggleKindLabel(ctx, ARGENTINA_KIND, 'hide', true, { label: 'アルゼンチンの主張を隠す' });
    await toggleKindLabel(ctx, BRITAIN_KIND, 'hide', true, { label: '英国の主張を隠す' });
    await ctx.pause(3000);
    await toggleKindLabel(ctx, ARGENTINA_KIND, 'hide', false, { label: 'アルゼンチンの主張を戻す' });
    await toggleKindLabel(ctx, CHILE_KIND, 'hide', true, { label: 'チリの主張を隠す' });
    await ctx.pause(3000);
    await toggleKindLabel(ctx, CHILE_KIND, 'hide', false, { label: '全部を戻す' });
    await toggleKindLabel(ctx, BRITAIN_KIND, 'hide', false);
    await ctx.pause(3000);
    await closeDisplayMenu(ctx);
    await ctx.pause(600);

    // 5. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(yearText(Y1962));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 1. データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査。形の検査も 0 件）。
    expectSampleFileClean(report);
    // 2. 地物は 3 つ。
    const ids = saved.histories.map((h) => String(h.featureId));
    expect(ids).toHaveLength(3);
    const britain = ids.find((id) => id !== CHILE && id !== ARGENTINA);
    if (britain === undefined) throw new Error('英国の線が無い');
    // 3. チリの錨は 1940・1961 年、アルゼンチンは 1957・1961 年。1961 年の作業メモは元の文＋条約の文。頂点の並びは同じ。
    for (const [id, start, count] of [
      [CHILE, 1940, 98],
      [ARGENTINA, Y1957, 110],
    ] as const) {
      expect(anchorSpans(saved, id).map(([s]) => s), `${id} の錨の開始の年`).toEqual([start, Y1961]);
      const original = featureAtYear(pristine, Y1957, id);
      expect(featureAtYear(saved, Y1957, id).detailDocument).toBe(original.detailDocument);
      expect(featureAtYear(saved, Y1961, id).detailDocument, `${id} の作業メモは元の文＋条約の文`).toBe(
        `${original.detailDocument ?? ''}${TREATY_ADDITION}`,
      );
      expect(featureVertexIds(saved, Y1961, id)).toEqual(featureVertexIds(pristine, Y1957, id));
      expect(featureVertexIds(saved, Y1962, id)).toHaveLength(count);
    }
    // 4. 英国の線は 1962 年から、名前「英領南極地域」・種別「英国の主張」・作業メモ。頂点は 4 つで、グリッドと
    //    チリの線の頂点に吸着した座標。(-80, -60) はチリの線と同じ頂点。
    expect(anchorSpans(saved, britain).map(([s]) => s), '英国の線の錨の開始の年').toEqual([Y1962]);
    const line = featureAtYear(saved, Y1962, britain);
    expect([line.attributes.name, line.kindLabel, line.detailDocument]).toEqual([BRITAIN_NAME, BRITAIN_KIND, BRITAIN_MEMO]);
    const britainVertices = featureVertexIds(saved, Y1962, britain);
    expect(britainVertices).toEqual(BRITAIN_VERTICES.map((at) => vertexIdNear(saved, Y1962, at, SNAP_TOLERANCE_DEG)));
    const joint = vertexIdNear(saved, Y1962, BRITAIN_VERTICES[1], SNAP_TOLERANCE_DEG);
    expect(featureVertexIds(saved, Y1962, CHILE), '(-80, -60) はチリの線と同じ頂点').toContain(joint);
    // 5. チリとアルゼンチンの線は、南緯 60 度の上で 22 個の頂点を共有する（始まりのファイルと同じ）。
    const argentinaIds = new Set(featureVertexIds(saved, Y1962, ARGENTINA));
    expect(featureVertexIds(saved, Y1962, CHILE).filter((id) => argentinaIds.has(id))).toHaveLength(22);
    // 1957 年の姿は始まりのファイルと同じ。1961 年の頂点も同じ。
    expect(yearDigest(saved, Y1957), `${yearText(Y1957)}の姿が始まりのファイルと同じ`).toBe(yearDigest(pristine, Y1957));
    expect(vertexDigest(saved, Y1961), `${yearText(Y1961)}の頂点が始まりのファイルと同じ`).toBe(vertexDigest(pristine, Y1961));
    // 6. 種別ごとの見え方（隠す）はファイルに入らない（FR-113）。入れる欄が無いので、地物の値だけを見た。
  },
  // 通った回だけ、前後のファイルを manual/out/22-antarctic-claims.gimoza と 22-antarctic-claims-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
