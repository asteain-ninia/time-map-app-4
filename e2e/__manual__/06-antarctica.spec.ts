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
//   録画: 1960 年の姿 → ［次へ ▶］で 1961 年（南緯 60 度の線が現れる）→ 1960 年と行き来 → ［180度中心］
//         → ［0度中心］→ 鍵を開ける → 地図で線を選ぶ → 作業メモに第 6 条の要点を打つ → ［1961年の錨を上書き保存］
//         → 地図の何も無い所を押して選びを外す → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、地物が 2 つのまま、線の錨が 1 本（1961 年から、終わり無し）で
//         作業メモが打った文、1960 年の姿（大陸の形）が始まりのファイルと同じ、データ整合性チェックの食い違いが 0。
//
// 面積と長さは読ませない（アプリの値は正距円筒の地図の上の値で、地球の上の値と大きく違う。`sample.json` の notes）。
// 大陸の面は区間の中で選ばない。

import { expect } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { timePointYear } from '../../src/domain/time/time-point';
import { verticesAt } from '../../src/ui/live-lookup';
import { LONGITUDE_SHIFT_TEXT } from '../../src/ui/map/strings';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { recordScenario } from './recorder';
import {
  expectSampleFileClean,
  featuresAtYear,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  yearDigest,
} from './sample';
import { saveAsFromMenu, stepYear, unlockEditing, yearText } from './steps';

import type { DomainProject } from '../../src/domain/persistence/index';

const SAMPLE_ID = '06-antarctica';
const SAVED_FILE = '06-antarctica-after.gimoza';
/** `sample.json` の地物の id と名前。 */
const ANTARCTICA = asFeatureId('antarctica');
const LINE = asFeatureId('treaty-60s');
const LINE_NAME = '南緯 60 度';
const LINE_KIND = '条約の適用範囲';
const BEFORE = 1960;
const AFTER = 1961;
/** 作業メモに打つ文（`scenario.md` の手順 8）。 */
const MEMO =
  '南極条約 第 6 条: 条約は南緯 60 度より南の地域（すべての棚氷を含む）に適用する。ただし、その地域の公海での各国の権利には影響しない。1959 年 12 月 1 日署名、1961 年 6 月 23 日発効。';
/** 地図で線を押す点（東経 60 度。南極大陸の海岸は南緯 66 度ほどで、線から十分に離れている）。 */
const ON_LINE = { lon: 60, lat: -60 } as const;
/** 選びを外すために押す、何も無い所（南緯 45 度の海の上。線から 15 度北）。 */
const EMPTY_SEA = { lon: 60, lat: -45 } as const;

/** その年の頂点の座標だけの要約（作業メモの違いを除いて、形が変わっていないかを比べる）。 */
function vertexDigest(project: DomainProject, year: number): string {
  return JSON.stringify(
    [...verticesAt(project, timePointYear(year)).byId.values()]
      .map((v) => [String(v.id), v.coordinate.lon, v.coordinate.lat] as const)
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: BEFORE, frame: ANTARCTICA });
    // 一覧は 2 行が見えれば足りる（175px では 1 行しか見えず、1961 年に現れる線の行が隠れた）。鍵を開けた後の
    // 「選んだ地物」の欄を広くして、作業メモの欄が収まるようにする。
    await setListHeight(page, 210);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const lonShift = page.getByTestId('longitude-shift');
    const readout = page.getByTestId('center-lon-readout');

    // 1. 1960 年の姿。南極大陸の面だけがあり、南緯 60 度の線は無い。
    ctx.mark('1960 年の姿');
    await expect(row(ANTARCTICA)).toBeVisible();
    await expect(row(LINE)).toHaveCount(0);
    await ctx.pause(2000);

    // 2. ［次へ ▶］で 1961 年へ。線が現れる。1960 年と 1 回行き来して、現れる所をもう一度見せる。
    await stepYear(ctx, 1, AFTER, { label: '1961 年へ' });
    await expect(row(LINE)).toBeVisible();
    await ctx.pause(2000);
    await stepYear(ctx, -1, BEFORE, { label: '1960 年へ戻る' });
    await expect(row(LINE)).toHaveCount(0);
    await ctx.pause(1500);
    await stepYear(ctx, 1, AFTER, { label: '1961 年へ進む' });
    await expect(row(LINE)).toBeVisible();
    await ctx.pause(1500);

    // 3. 中心経度を 180 度にして、極を含む面と線が経度 180 度でつながって見えることを映す。0 度へ戻す。
    const pacific = lonShift.getByRole('button', { name: LONGITUDE_SHIFT_TEXT.presetPacific, exact: true });
    const prime = lonShift.getByRole('button', { name: LONGITUDE_SHIFT_TEXT.presetPrimeMeridian, exact: true });
    await expect(pacific).toBeVisible();
    await ctx.click(pacific, { label: '180度中心' });
    await expect(readout).toHaveText(`${LONGITUDE_SHIFT_TEXT.readoutPrefix}180°`);
    await ctx.pause(3000);
    await ctx.click(prime, { label: '0度中心' });
    await expect(readout).toHaveText(`${LONGITUDE_SHIFT_TEXT.readoutPrefix}0°`);
    await ctx.pause(1200);

    // 4. 鍵を開け、地図の南緯 60 度の線を押して選ぶ。
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(ON_LINE), { label: '地図で線を選ぶ' });
    await expect(active).toHaveText(LINE);
    const basicInfo = page.getByTestId('basic-info');
    await expect(basicInfo.getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true })).toHaveValue(LINE_NAME);
    await expect(basicInfo.getByLabel(PROPERTY_STRINGS.kindLabelLabel, { exact: true })).toHaveValue(LINE_KIND);
    await ctx.pause(1500);

    // 5. 作業メモの欄を開いて、第 6 条の要点を打つ。
    const memoSummary = page.getByTestId('detail-document-summary');
    await ctx.scrollUntilVisible(memoSummary, panelBody, { label: '選んだ地物の欄を巻く' });
    await ctx.click(memoSummary, { label: '作業メモを開く' });
    const memo = page.getByTestId('detail-doc-textarea');
    await expect(memo).toBeVisible();
    await ctx.scrollUntilVisible(memo, panelBody);
    await ctx.type(memo, MEMO, { label: '作業メモを打つ', delayMs: 45 });
    await ctx.pause(800);

    // 6. ［1961年の錨を上書き保存］。
    const save = page.getByTestId('save-button');
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelOverwrite(yearText(AFTER)));
    await ctx.click(save, { label: '錨を上書き保存' });
    await expect(save).toBeDisabled();
    await expect(page.getByTestId('detail-document-summary')).toHaveText(
      PROPERTY_STRINGS.detailDocumentTitleWithLength(MEMO.length),
    );
    await ctx.pause(1500);

    // 7. 地図の何も無い所を押して選びを外す。
    await ctx.click(await ctx.mapPoint(EMPTY_SEA), { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(800);

    // 8. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(yearText(AFTER));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査）。
    expectSampleFileClean(report);
    // 地物は 2 つのまま。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([ANTARCTICA, LINE].sort());
    // 線の錨は 1 本で、1961 年から終わり無し。作業メモが打った文。
    const line = saved.histories.find((h) => h.featureId === LINE);
    expect(line?.series.entries.map((e) => [e.start.year, e.end])).toEqual([[AFTER, null]]);
    const lineAt = featuresAtYear(saved, AFTER).find((f) => f.id === LINE);
    expect(lineAt?.attributes.name).toBe(LINE_NAME);
    expect(lineAt?.detailDocument, '作業メモ').toBe(MEMO);
    // 大陸の錨も 1 本のまま。1960 年の姿（大陸の形）と 1961 年の頂点は始まりのファイルと同じ。
    expect(saved.histories.find((h) => h.featureId === ANTARCTICA)?.series.entries).toHaveLength(1);
    expect(yearDigest(saved, BEFORE), `${yearText(BEFORE)}の姿が始まりのファイルと同じ`).toBe(yearDigest(pristine, BEFORE));
    expect(vertexDigest(saved, AFTER), `${yearText(AFTER)}の頂点が始まりのファイルと同じ`).toBe(vertexDigest(pristine, AFTER));
  },
  // 通った回だけ、前後のファイルを manual/out/06-antarctica.gimoza と 06-antarctica-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
