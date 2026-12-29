// マニュアルの見本 26「リニア中央新幹線」の録画（手本は `08-japan-capitals.spec.ts`・`20-kashmir.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/26-maglev/sample.json` を替えた後も同じ。始まりのファイルは録るたびに
// 生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/26-maglev.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/26-maglev.webm` と動画の記録 `26-maglev.json`、前後のファイル `manual/out/26-maglev.gimoza`
// と `26-maglev-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 筋書き（`manual/samples/26-maglev/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを開き、2012 年を表示し、東京から大阪までが入る縮尺にし、鍵を開ける。
//   録画: 2012 → 2013 → 2024 → 2025 年と進めて、実験線の延伸と開業で線が現れるのを見せる → 品川〜名古屋の作業メモに
//         発表を書き足して保存し、開始年を 2027 年にする → 2045 年に名古屋〜大阪を描く → その開始年を 2037 年にする →
//         品川〜名古屋の開始年を 2034 年、2035 年にし、種別を「計画（開業時期は未定）」にする → 2027・2034・2035・2037 年を
//         見比べる → ファイル → 名前を付けて保存。
//   作業メモは、開始年を新しい年へ動かす変更とは一緒に保存できないので、先に保存する。
//   検査（録画の後）: 保存したファイルを読み直し、2 つの区間の歴史の錨が 1 件ずつで、名古屋の頂点を共有し、ほかの地物は
//         始まりのファイルと同じで、データ整合性チェックの食い違いが 0。
//
// 時間軸は、線が現れる年を見せるときだけ動かす。発表の年へ動かして「発表があった」ことを表さない。

import { expect } from '@playwright/test';

import { FEATURE_KIND, type LineFeature } from '../../src/domain/feature';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYear, timePointYearMonthDay } from '../../src/domain/time/time-point';
import { ADD_STRINGS } from '../../src/ui/add/strings';
import { verticesAt } from '../../src/ui/live-lookup';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { leaveViewMode } from '../helpers';
import { nameNewFeature, pickTool, propertyField, saveProperty, typeIntoProperty } from './edit-steps';
import { appendToMemo } from './memo-display';
import { recordScenario, type ScenarioContext } from './recorder';
import {
  anchorSpans,
  expectSampleFileClean,
  featuresAtTime,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
} from './sample';
import { jumpDay, jumpYear, saveAsFromMenu, stepYear } from './steps';
import { whenText, type When } from './when';

const SAMPLE_ID = '26-maglev';
const SAVED_FILE = '26-maglev-after.gimoza';
/** `sample.json` の、開始年を変更する線。 */
const TOKYO_NAGOYA = { id: 'chuo-nagoya', name: '中央新幹線 品川〜名古屋' } as const;
/** 録画の中で描く線。 */
const NAGOYA_OSAKA = { name: '中央新幹線 名古屋〜大阪', kind: '計画（ルートと駅は未定）' } as const;
const UNDECIDED_KIND = '計画（開業時期は未定）';
/** 線の頂点（`sample.json` と同じ、町の代表点）。 */
const NAGOYA = { lon: 136.882492, lat: 35.170776 } as const;
const NARA = { lon: 135.804718, lat: 34.685001 } as const;
const OSAKA = { lon: 135.502228, lat: 34.69389 } as const;
const YAMANASHI = { lon: 138.563889, lat: 35.602055 } as const;
const NAGANO = { lon: 137.853073, lat: 35.520889 } as const;
/** 品川〜名古屋の線を押す所（山梨と長野の間の辺の中点。実験線からも駅からも離れている）。 */
const ON_LINE = { lon: (YAMANASHI.lon + NAGANO.lon) / 2, lat: (YAMANASHI.lat + NAGANO.lat) / 2 } as const;
/** 品川〜名古屋の開始年の変更（順）。 */
const TO_2027 = { from: 2025, to: 2027, memo: '\n2010年5月10日: 2027年（試算の結果）' } as const;
const TO_2034 = { from: 2027, to: 2034, memo: '\n2024年3月29日: 2027年は実現できない。早くても2034年以降' } as const;
const TO_2035 = { from: 2034, to: 2035, memo: '\n2025年10月29日: 2035年は試算用の仮の年。開業時期は未定' } as const;
/** 名古屋〜大阪を描く年と、変更した後の開始年。 */
const OSAKA_FIRST = 2045;
const OSAKA_EARLIEST = 2037;
const OSAKA_MEMO = '2010年5月10日: 2045年（試算の結果）\n2016年8月2日: 最大8年の前倒しを国が決定（早ければ2037年）';
/** 地図の真ん中と、地図に入れる幅・高さ（度）。線は東経 135.5〜139.8 度・北緯 34.6〜35.7 度。 */
const VIEW = { center: { lon: 137.62, lat: 35.2 }, spanLon: 5, spanLat: 2 } as const;

/** 右サイドバーの［歴史の錨］と［存続期間を編集］を、閉じていれば開く。 */
async function openInterval(ctx: ScenarioContext, suffix: string): Promise<void> {
  const { page } = ctx;
  const panelBody = page.getByTestId('property-panel-body');
  const section = page.getByTestId('anchor-section');
  const summary = page.getByTestId('anchor-section-summary');
  await ctx.scrollUntilVisible(summary, panelBody, { label: `歴史の錨へ送る（${suffix}）` });
  if ((await section.getAttribute('open')) === null) {
    await ctx.click(summary, { label: `歴史の錨を開く（${suffix}）` });
    await expect(section).toHaveAttribute('open', '');
  }
  const interval = section.locator('details.anchor-interval');
  await expect(interval).toHaveCount(1);
  const intervalSummary = interval.locator('summary');
  await ctx.scrollUntilVisible(intervalSummary, panelBody);
  if ((await interval.getAttribute('open')) === null) {
    await ctx.click(intervalSummary, { label: `存続期間を編集を開く（${suffix}）` });
    await expect(interval).toHaveAttribute('open', '');
  }
}

/** ［存続期間を編集］の開始の年の欄を `to` にする（保存はしない）。 */
async function typeStartYear(ctx: ScenarioContext, from: number, to: number): Promise<void> {
  const field = ctx.page.locator('[data-testid^="anchor-interval-start-"][data-testid$="-year"]');
  await expect(field).toHaveCount(1);
  await ctx.scrollUntilVisible(field, ctx.page.getByTestId('property-panel-body'));
  await expect(field).toHaveValue(String(from));
  await ctx.type(field, String(to), { label: `開始年を${String(to)}年に` });
  await ctx.pause(500);
}

/** 選んでいる品川〜名古屋の作業メモに発表を書き足して保存し、開始年を新しい年へ動かして、線が無くなるのを見せる。 */
async function postpone(ctx: ScenarioContext, change: { readonly from: number; readonly to: number; readonly memo: string }, kind?: string): Promise<void> {
  const { page } = ctx;
  const { from, to } = change;
  await expect(page.getByTestId('timeline-current')).toHaveText(whenText(from));
  await expect(page.getByTestId('app-active-feature')).toHaveText(TOKYO_NAGOYA.id);
  if (kind !== undefined) await typeIntoProperty(ctx, 'kindLabel', kind, { label: '種別を未定に' });
  await appendToMemo(ctx, change.memo, { label: `作業メモに書き足す（${whenText(to)}）`, delayMs: 35 });
  await ctx.pause(1200);
  // 表示中の年が開始年なので、新しい錨は作成されず、今の錨が上書きされる。
  await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(from)), RESULT_STRINGS.done(kind === undefined ? COMMAND_LABEL_TEXT.editNote : COMMAND_LABEL_TEXT.edit), {
    label: `作業メモを保存（${whenText(to)}）`,
  });
  await openInterval(ctx, whenText(to));
  await typeStartYear(ctx, from, to);
  await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelPlain, RESULT_STRINGS.done(COMMAND_LABEL_TEXT.interval), { label: `開始年を保存（${whenText(to)}）` });
  // 表示中の年より新しい年に始まるようになったので、線は地図から無くなる。選択は残る。
  await expect(page.getByTestId('property-absent')).toBeVisible();
  await expect(page.getByTestId(`feature-list-item-${TOKYO_NAGOYA.id}`)).toHaveCount(0);
  await ctx.pause(2000);
  await jumpYear(ctx, to, { label: `${whenText(to)}へ` });
  await expect(page.getByTestId('app-active-feature')).toHaveText(TOKYO_NAGOYA.id);
  await expect(page.getByTestId('property-absent')).toHaveCount(0);
  await ctx.pause(1500);
}

/** その年の、その名前の線（無ければ undefined）。 */
function lineAt(project: DomainProject, year: number, name: string): LineFeature | undefined {
  return featuresAtTime(project, year).find((f): f is LineFeature => f.kind === FEATURE_KIND.Line && f.attributes.name === name);
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: 2012 });
    const map = await page.getByTestId('map-input-layer').boundingBox();
    if (map === null) throw new Error('地図が無い');
    await frameMapAt(page, VIEW.center, Math.min(map.width / VIEW.spanLon, map.height / VIEW.spanLat));
    // 線と駅は地図で選ぶので、一覧は低くして「選んだ地物」の欄を広くする。
    await setListHeight(page, 175);
    await leaveViewMode(page);
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const jumpAndLook = async (year: When, ms: number, label = `${whenText(year)}へ`): Promise<void> => {
      if (typeof year === 'number') await jumpYear(ctx, year, { label });
      else await jumpDay(ctx, year, { label });
      await ctx.pause(ms);
    };

    // 1. 時間を進めて、線が現れるのを見せる（最初の計画: 2025 年に開業）。
    ctx.mark(`${whenText(2012)}の姿`);
    await ctx.pause(1500);
    await jumpAndLook(timePointYearMonthDay(2013, 8, 29), 1500);
    await jumpAndLook(2024, 1500);
    await stepYear(ctx, 1, 2025, { label: `${whenText(2025)}へ進む` });
    await ctx.pause(2000);

    // 2. 2010 年の発表: 品川〜名古屋の開始年を 2027 年にする。
    await ctx.click(await ctx.mapPoint(ON_LINE), { label: '地図で品川〜名古屋を選ぶ' });
    await expect(active).toHaveText(TOKYO_NAGOYA.id);
    await postpone(ctx, TO_2027);

    // 3. 2045 年に、名古屋の頂点から大阪まで線を描く。
    await jumpAndLook(OSAKA_FIRST, 500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await pickTool(ctx, 'add.line', { label: '線の道具' });
    const count = page.getByTestId('add-vertex-count');
    const from = await ctx.mapPoint(NAGOYA);
    await ctx.glide(from, { label: '名古屋の頂点に合わせる' });
    await expect(page.getByTestId('option-bar-next-step')).toContainText(ADD_STRINGS.snapPreview(TOKYO_NAGOYA.name));
    await ctx.pause(1200);
    await ctx.click(from, { label: '名古屋から大阪まで順にクリック' });
    await expect(count).toHaveText('1');
    await ctx.click(await ctx.mapPoint(NARA));
    await expect(count).toHaveText('2');
    await ctx.click(await ctx.mapPoint(OSAKA));
    await expect(count).toHaveText('3');
    await ctx.click(page.getByTestId('add-complete'), { label: '線を確定' });
    await nameNewFeature(ctx, NAGOYA_OSAKA);
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await expect(propertyField(ctx, 'name')).toHaveValue(NAGOYA_OSAKA.name);
    await ctx.pause(800);

    // 4. 2016 年の決定: 名古屋〜大阪の開始年を 2037 年にする。変更した後も 2045 年に線があるので、まとめて保存できる。
    await appendToMemo(ctx, OSAKA_MEMO, { label: '名古屋〜大阪の作業メモを書く', delayMs: 35 });
    await ctx.pause(1200);
    await openInterval(ctx, whenText(OSAKA_EARLIEST));
    await typeStartYear(ctx, OSAKA_FIRST, OSAKA_EARLIEST);
    await saveProperty(ctx, EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(OSAKA_FIRST)), RESULT_STRINGS.done(COMMAND_LABEL_TEXT.edit), { label: '作業メモと開始年を保存' });
    await expect(page.getByTestId('save-button')).toBeDisabled();
    await jumpAndLook(OSAKA_EARLIEST, 1800);

    // 5. 2024 年と 2025 年の発表: 品川〜名古屋の開始年を 2034 年、2035 年にする。
    await jumpAndLook(TO_2034.from, 500, `${whenText(TO_2034.from)}へ戻る`);
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await ctx.click(await ctx.mapPoint(ON_LINE), { label: '地図で品川〜名古屋をもう一度選ぶ' });
    await expect(active).toHaveText(TOKYO_NAGOYA.id);
    await postpone(ctx, TO_2034);
    await postpone(ctx, TO_2035, UNDECIDED_KIND);

    // 6. 見比べる。古い予定の 2027 年と 2034 年には線が無い。
    await ctx.press('Escape', { label: '選びを外す（見比べ）' });
    await expect(active).toHaveText('');
    for (const year of [TO_2027.to, TO_2034.to]) {
      await jumpAndLook(year, 1500, `${whenText(year)}を見る`);
      await expect(row(TOKYO_NAGOYA.id)).toHaveCount(0);
    }
    await jumpAndLook(TO_2035.to, 1500, `${whenText(TO_2035.to)}を見る`);
    await expect(row(TOKYO_NAGOYA.id)).toHaveCount(1);
    await jumpAndLook(OSAKA_EARLIEST, 2000, `${whenText(OSAKA_EARLIEST)}を見る`);

    // 7. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2000);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(OSAKA_EARLIEST));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    expectSampleFileClean(report);
    // 歴史の錨は、開始年を何度変更しても 1 件ずつ。
    expect(anchorSpans(saved, TOKYO_NAGOYA.id)).toEqual([[TO_2035.to, null]]);
    const osaka = lineAt(saved, OSAKA_EARLIEST, NAGOYA_OSAKA.name);
    if (osaka === undefined) throw new Error('名古屋〜大阪の線が無い');
    expect(anchorSpans(saved, String(osaka.id))).toEqual([[OSAKA_EARLIEST, null]]);
    // 古い予定の年には線が残っていない。
    for (const year of [TO_2027.from, TO_2027.to, TO_2034.to]) expect(lineAt(saved, year, TOKYO_NAGOYA.name), whenText(year)).toBeUndefined();
    expect(lineAt(saved, OSAKA_EARLIEST - 1, NAGOYA_OSAKA.name)).toBeUndefined();
    // 名前・種別・作業メモ。
    const nagoya = lineAt(saved, TO_2035.to, TOKYO_NAGOYA.name)!;
    const before = lineAt(pristine, TO_2027.from, TOKYO_NAGOYA.name)!;
    expect(nagoya.kindLabel).toBe(UNDECIDED_KIND);
    expect(nagoya.detailDocument).toBe(`${before.detailDocument ?? ''}${TO_2027.memo}${TO_2034.memo}${TO_2035.memo}`);
    expect(nagoya.vertexIds).toEqual(before.vertexIds);
    expect([osaka.kindLabel, osaka.detailDocument]).toEqual([NAGOYA_OSAKA.kind, OSAKA_MEMO]);
    // 2 つの区間が共有する頂点は、名古屋の 1 つ。
    const together = lineAt(saved, OSAKA_EARLIEST, TOKYO_NAGOYA.name)!;
    const shared = osaka.vertexIds.filter((v) => together.vertexIds.includes(v));
    expect(shared).toHaveLength(1);
    expect(osaka.vertexIds[0]).toBe(shared[0]);
    expect(verticesAt(saved, timePointYear(OSAKA_EARLIEST)).byId.get(shared[0]!)?.coordinate).toEqual(NAGOYA);
    // 実在の施設・計画上の点は、確認できた開始日の前日には存在せず当日に出る。
    // 未確定の営業線の年はこの確認に含めない。
    for (const [ids, beforeDate, startDate] of [
      [['shinagawa'], timePointYearMonthDay(1872, 6, 11), timePointYearMonthDay(1872, 6, 12)],
      [['nagoya'], timePointYearMonthDay(1886, 4, 30), timePointYearMonthDay(1886, 5, 1)],
      [['osaka'], timePointYearMonthDay(1973, 11, 14), timePointYearMonthDay(1973, 11, 15)],
      [['test-core'], timePointYearMonthDay(1997, 4, 2), timePointYearMonthDay(1997, 4, 3)],
      [['test-west', 'test-east'], timePointYearMonthDay(2013, 8, 28), timePointYearMonthDay(2013, 8, 29)],
      [['kanagawa', 'yamanashi', 'nagano', 'gifu'], timePointYearMonthDay(2014, 10, 16), timePointYearMonthDay(2014, 10, 17)],
    ] as const) {
      for (const id of ids) {
        expect(anchorSpans(saved, id)).toEqual([[whenText(startDate), null]]);
        expect(featuresAtTime(saved, beforeDate).map((f) => String(f.id))).not.toContain(id);
        expect(featuresAtTime(saved, startDate).map((f) => String(f.id))).toContain(id);
      }
    }
    // ほかの地物は始まりのファイルと同じ。
    const rest = (p: DomainProject) => JSON.stringify(p.histories.filter((h) => ![TOKYO_NAGOYA.id, String(osaka.id)].includes(String(h.featureId))));
    expect(rest(saved)).toBe(rest(pristine));
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
