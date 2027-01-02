// マニュアルの見本 01「チェコスロバキアの分離（1993 年）」の録画。**見本の録画の手本**（次の見本はこれを写す）。
//
// 録り直しは 2 行（下絵や `manual/samples/01-czechoslovakia/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/01-czechoslovakia.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/01-czechoslovakia.webm` と、動画の記録 `01-czechoslovakia.json`（録画したコミット・日時・
// 操作ごとの時刻）、前後のファイル `manual/out/01-czechoslovakia.gimoza` と `01-czechoslovakia-after.gimoza`。
// サイトは続けて `npm run manual:site`。
//
// 筋書き:
//   準備（録画の外）: 始まりのファイルを作って一時の置き場で開き、1992 年を表示し、地図をチェコスロバキアに寄せる。
//   録画: 1992 年の姿と一覧 → ［次へ ▶］で 1993 年 → 鍵を開ける → チェコスロバキアを選び
//         ［1993年に終わったことにする］→ 確認の板で答える → 1993 年の姿（一覧と地図）→ 1992 年と行き来
//         → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、チェコスロバキアが 1993 年に終わり、チェコとスロバキアが
//         1993 年に最上位で、1992 年は始まりのファイルと同じで、データ整合性チェックの食い違いが 0。

import { expect } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { recordScenario } from './recorder';
import {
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
import { saveAsFromMenu, stepYear, unlockEditing } from './steps';
import { whenText } from './when';

const SAMPLE_ID = '01-czechoslovakia';
const SAVED_FILE = '01-czechoslovakia-1993.gimoza';
/** `sample.json` の地物の id と名前。 */
const CZECHOSLOVAKIA = asFeatureId('czechoslovakia');
const CZECHOSLOVAKIA_NAME = 'チェコスロバキア';
const CZECH = asFeatureId('czech');
const CZECH_NAME = 'チェコ';
const SLOVAKIA = asFeatureId('slovakia');
const SLOVAKIA_NAME = 'スロバキア';
const BEFORE = 1992;
const AFTER = 1993;
/** 地図で押す点（プラハの辺りと、バンスカー・ビストリツァの辺り。どちらも国境から十分に内側）。 */
const IN_CZECH = { lon: 14.4, lat: 50.0 } as const;
const IN_SLOVAKIA = { lon: 19.2, lat: 48.7 } as const;

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: BEFORE, frame: CZECHOSLOVAKIA });
    // 一覧は 3 行あれば足りる。鍵を開けた後の「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 225);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const active = page.getByTestId('app-active-feature');

    // 操作の名前（`label`）は動画の記録（`01-czechoslovakia.json`）に残り、見本のページ
    // （`manual/samples/01-czechoslovakia/page.json`）の手順の時刻はそこから取る。

    // 1. 1992 年の姿。一覧でチェコスロバキアの下を開き、チェコとスロバキアを順に選んで見せる。
    ctx.mark('1992 年の姿');
    await ctx.pause(1500);
    await ctx.click(page.getByTestId(`ledger-expand-${CZECHOSLOVAKIA}`), { label: '一覧で下位領域を開く' });
    await expect(row(CZECH)).toBeVisible();
    await expect(row(SLOVAKIA)).toBeVisible();
    await ctx.pause(800);
    await ctx.click(row(CZECH), { label: '一覧でチェコを選ぶ' });
    await expect(active).toHaveText(CZECH);
    await ctx.pause(1200);
    await ctx.click(row(SLOVAKIA), { label: '一覧でスロバキアを選ぶ' });
    await expect(active).toHaveText(SLOVAKIA);
    await ctx.pause(1200);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 2. 時間軸の［次へ ▶］で 1993 年へ。まだ何も変えていないので、姿は 1992 年と同じ。
    await stepYear(ctx, 1, AFTER, { label: '1993 年へ' });
    await ctx.pause(1500);

    // 3. 鍵を開け、チェコスロバキアを選んで、［1993年に終わったことにする］。確認の板で答える。
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.click(row(CZECHOSLOVAKIA), { label: '一覧でチェコスロバキアを選ぶ' });
    await expect(active).toHaveText(CZECHOSLOVAKIA);
    await ctx.pause(1000);
    const endHere = page.getByTestId('end-here');
    await ctx.scrollUntilVisible(endHere, page.getByTestId('property-panel-body'), { label: '選んだ地物の欄を巻く' });
    await expect(endHere).toHaveText(PROPERTY_STRINGS.endHereLabel(whenText(AFTER)));
    await ctx.pause(600);
    await ctx.click(endHere, { label: '終わったことにする' });
    const board = page.getByTestId('end-here-impact');
    await expect(board).toContainText(PROPERTY_STRINGS.endHereImpactTitle(CZECHOSLOVAKIA_NAME, whenText(AFTER)));
    await expect(page.getByTestId('end-here-impact-promoted')).toContainText(
      PROPERTY_STRINGS.endHereImpactPromoted(2, `${CZECH_NAME}・${SLOVAKIA_NAME}`, 'この年'),
    );
    await ctx.pause(3500);
    await ctx.click(page.getByTestId('end-here-impact-confirm'), { label: '確認の板で答える' });
    await expect(board).toHaveCount(0);
    await expect(page.getByTestId('statusbar-result')).toContainText(
      PROPERTY_STRINGS.endHereDone(CZECHOSLOVAKIA_NAME, whenText(AFTER)),
    );
    await ctx.pause(1500);

    // 4. 1993 年の姿。一覧にはチェコとスロバキアだけが最上位で並び、地図では 2 つの面に分かれる。
    await ctx.press('Escape', { label: '1993 年の姿' });
    await expect(active).toHaveText('');
    await expect(row(CZECHOSLOVAKIA)).toHaveCount(0);
    await expect(row(CZECH)).toBeVisible();
    await expect(row(SLOVAKIA)).toBeVisible();
    await ctx.pause(1500);
    // 地図で選び、右の欄の「上位領域」が「最上位」であることを見せる。
    const panelBody = page.getByTestId('property-panel-body');
    for (const [id, at, label] of [
      [CZECH, IN_CZECH, '地図でチェコを選ぶ'],
      [SLOVAKIA, IN_SLOVAKIA, '地図でスロバキアを選ぶ'],
    ] as const) {
      await ctx.click(await ctx.mapPoint(at), { label });
      await expect(active).toHaveText(id);
      await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody);
      await expect(page.getByTestId('parent-value')).toHaveText(PROPERTY_STRINGS.parentNone);
      await ctx.pause(1800);
    }
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 5. 1992 年と 1993 年を 2 回行き来して、前後の違いを見せる。
    for (let i = 0; i < 2; i += 1) {
      await stepYear(ctx, -1, BEFORE, { label: '1992 年へ戻る' });
      await expect(row(CZECHOSLOVAKIA)).toBeVisible();
      await ctx.pause(1800);
      await stepYear(ctx, 1, AFTER, { label: '1993 年へ進む' });
      await expect(row(CZECHOSLOVAKIA)).toHaveCount(0);
      await ctx.pause(1800);
    }

    // 6. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(AFTER));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査）。
    expectSampleFileClean(report);
    // チェコスロバキアは 1992 年に居て、1993 年から居ない（1993 年に終わった）。
    const ids = (year: number) => featuresAtTime(saved, year).map((f) => String(f.id));
    expect(ids(BEFORE)).toContain(CZECHOSLOVAKIA);
    expect(ids(AFTER)).not.toContain(CZECHOSLOVAKIA);
    expect(ids(2000), '終わった後に戻っていない').not.toContain(CZECHOSLOVAKIA);
    // 1993 年はチェコとスロバキアが最上位。
    expect(topLevelIdsAtTime(saved, AFTER)).toEqual([CZECH, SLOVAKIA].sort());
    // 1992 年は元のまま（2 つはチェコスロバキアの下にあり、その年の状態が初期ファイルと同じ）。
    expect(childIdsAtTime(saved, BEFORE, CZECHOSLOVAKIA)).toEqual([CZECH, SLOVAKIA].sort());
    expect(timeDigest(saved, BEFORE), `${whenText(BEFORE)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, BEFORE));
  },
  // 通った回だけ、前後のファイルを manual/out/01-czechoslovakia.gimoza と 01-czechoslovakia-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
