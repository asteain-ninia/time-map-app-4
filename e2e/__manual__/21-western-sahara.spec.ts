// マニュアルの見本 21「西サハラの停戦（1991 年 9 月 6 日）と、停戦が破れた日（2020 年 11 月 13 日）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/21-western-sahara/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/21-western-sahara.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/21-western-sahara.webm` と動画の記録 `21-western-sahara.json`、前後のファイル
// `manual/out/21-western-sahara.gimoza` と `21-western-sahara-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 係争地の書き方の型のうち、この見本が見せるのは 1 つ: 係争地そのもの（西サハラ）を上位領域にし、下を実効支配の区域で
// 分ける。砂の壁は線情報で描かない。2 つの区域の境（共有頂点）がそのまま砂の壁で、停戦と停戦の破れは、2 つの区域の
// 種別と作業メモに書く。
//
// 筋書き（`manual/samples/21-western-sahara/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き、1991 年 9 月 6 日を表示し、地図を西サハラに寄せる。鍵は閉じたまま。
//   録画: 1991 年 9 月 6 日（停戦）の姿 → ［深さ ▾］で深さを 1 → 一覧で西サハラの下を開く → 地図で砂の壁の東を選び、名前・種別・上位領域・作業メモ
//         → 砂の壁の西の作業メモ → 2020 年 11 月 13 日へ → 鍵を開ける → 一覧で 2 つの区域を順に選び、種別を変え、作業メモに
//         書き足して［2020年11月13日に錨を作って保存］→ 1991 年 9 月 6 日へ戻り、種別が元のままであることを見せる → ファイル →
//         名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、筋書きの「保存したファイルで確かめること」を確かめる。

import { expect } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { propertyField, revealInLedger, typeIntoProperty } from './edit-steps';
import { appendToMemo, raiseDepthToOne, showMemo } from './memo-display';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  childIdsAtTime,
  expectSampleFileClean,
  featureAtTime,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  vertexDigest,
  timeDigest,
} from './sample';
import { jumpDay, saveAsFromMenu, unlockEditing } from './steps';
import { whenText } from './when';

const SAMPLE_ID = '21-western-sahara';
const SAVED_FILE = '21-western-sahara-after.gimoza';
/** `sample.json` の地物の id と名前・種別。 */
const WESTERN_SAHARA = asFeatureId('western-sahara');
const WESTERN_SAHARA_NAME = '西サハラ';
const WEST = asFeatureId('west-of-berm');
const EAST = asFeatureId('east-of-berm');
const EAST_NAME = '砂の壁の東';
const WEST_NAME = '砂の壁の西';
const ZONES = [
  { id: WEST, name: WEST_NAME },
  { id: EAST, name: EAST_NAME },
] as const;
const CEASEFIRE_KIND = '停戦中の実効支配の区域';
const BROKEN_KIND = '停戦が破れた後の実効支配の区域';
/** 停戦が効力を持った日。地物の始まりもこの日（`sample.json`）。 */
const CEASEFIRE = timePointYearMonthDay(1991, 9, 6);
/** モロッコ軍がゲルゲラートの緩衝地帯に入り、戦闘が始まった日。 */
const BREAKDOWN = timePointYearMonthDay(2020, 11, 13);
/** 2 つの区域の作業メモの末尾に書き足す文（`scenario.md`）。 */
const MEMO_ADDITION = '2020 年 11 月 13 日、1991 年の停戦が破れ、戦闘が始まった。';
/** 地図上で押す、砂の壁の東側内の点（ティファリティ付近）と、砂の壁の西側内の点（ブジュドゥールの南東）。 */
const IN_EAST = { lon: -10.3, lat: 26.4 } as const;
const IN_WEST = { lon: -13.8, lat: 25.6 } as const;

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: CEASEFIRE, frame: WESTERN_SAHARA });
    // 一覧は 3 行が見えれば足りる。「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 200);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const nameField = propertyField(ctx, 'name');
    const kindField = propertyField(ctx, 'kindLabel');

    // 1. 停戦の日の姿（準備でその日へ進めてある。地物がこの日から始まるため）。深さ 0 では西サハラが
    //    1 つの灰色の面に見えるので、［深さ ▾］で深さを 1 にして 2 つの区域を分けて見せる。
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(CEASEFIRE));
    ctx.mark(`${whenText(CEASEFIRE)}の姿`);
    await ctx.pause(1500);
    await raiseDepthToOne(ctx);
    await ctx.pause(1000);
    // 一覧で西サハラの下を開き、2 つの区域が並ぶのを見せる。
    await ctx.click(page.getByTestId(`ledger-expand-${WESTERN_SAHARA}`), { label: '一覧で下位領域を開く' });
    await expect(row(WEST)).toBeVisible();
    await expect(row(EAST)).toBeVisible();
    await ctx.pause(1500);

    // 2. 地図で砂の壁の東を選び、名前・種別・上位領域・作業メモを見せる（鍵は閉じたまま。読むだけでも選べる）。
    await ctx.click(await ctx.mapPoint(IN_EAST), { label: '地図で砂の壁の東を選ぶ' });
    await expect(active).toHaveText(EAST);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(EAST_NAME);
    await expect(kindField).toHaveValue(CEASEFIRE_KIND);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(WESTERN_SAHARA_NAME);
    await ctx.pause(1500);
    await showMemo(ctx, { label: '作業メモを開く' });
    await expect(page.getByTestId('detail-doc-text')).toContainText('実効支配: ポリサリオ戦線');
    await ctx.pause(3000);

    // 3. 地図で砂の壁の西を選び、作業メモを見せる（境が砂の壁であること、築いた年、停戦の年）。
    await ctx.click(await ctx.mapPoint(IN_WEST), { label: '地図で砂の壁の西を選ぶ' });
    await expect(active).toHaveText(WEST);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(WEST_NAME);
    await expect(kindField).toHaveValue(CEASEFIRE_KIND);
    await ctx.pause(1200);
    await showMemo(ctx, { label: '西の作業メモを見せる' });
    await expect(page.getByTestId('detail-doc-text')).toContainText('1987-04-16');
    await ctx.pause(3000);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 4. 2020 年 11 月 13 日: 鍵を開け、2 つの区域の種別を変え、作業メモに書き足して、それぞれその日に錨を作って保存する。
    await jumpDay(ctx, BREAKDOWN, { label: `${whenText(BREAKDOWN)}へ` });
    await ctx.pause(1000);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    const save = page.getByTestId('save-button');
    for (const { id, name } of ZONES) {
      await revealInLedger(ctx, id);
      await ctx.click(row(id), { label: `一覧で${name}を選ぶ（2020 年 11 月 13 日）` });
      await expect(active).toHaveText(id);
      await ctx.pause(600);
      await typeIntoProperty(ctx, 'kindLabel', BROKEN_KIND, { label: `${name}の種別を変える` });
      await ctx.pause(400);
      await appendToMemo(ctx, MEMO_ADDITION, { label: `${name}の作業メモに書き足す` });
      await ctx.pause(600);
      await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(BREAKDOWN)));
      await ctx.click(save, { label: '2020 年 11 月 13 日に錨を作成して保存' });
      await expect(save).toBeDisabled();
      await ctx.pause(1200);
      await ctx.press('Escape');
      await expect(active).toHaveText('');
      await ctx.pause(400);
    }

    // 5. 停戦の日へ戻り、種別が元のままであることを見せる。
    await jumpDay(ctx, CEASEFIRE, { label: `${whenText(CEASEFIRE)}へ戻る` });
    await ctx.pause(800);
    await revealInLedger(ctx, EAST);
    await ctx.click(row(EAST), { label: '一覧で砂の壁の東を選ぶ（1991 年 9 月 6 日）' });
    await expect(active).toHaveText(EAST);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(kindField).toHaveValue(CEASEFIRE_KIND);
    await ctx.pause(2500);
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 6. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(CEASEFIRE));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 1. データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査。形の検査も 0 件）。
    expectSampleFileClean(report);
    // 2. 地物は 3 つのまま。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([WESTERN_SAHARA, WEST, EAST].sort());
    // 3. 2 つの区域の錨は停戦の日と停戦が破れた日。後者は種別が変わり、作業メモは元の文に書き足した文。前日はまだ停戦中の種別。
    for (const { id, name } of ZONES) {
      expect(anchorSpans(saved, id).map(([start]) => start), `${name}の錨の開始`).toEqual([whenText(CEASEFIRE), whenText(BREAKDOWN)]);
      const before = featureAtTime(saved, CEASEFIRE, id);
      const after = featureAtTime(saved, BREAKDOWN, id);
      const original = featureAtTime(pristine, CEASEFIRE, id).detailDocument;
      expect([before.kindLabel, before.detailDocument]).toEqual([CEASEFIRE_KIND, original]);
      expect([after.attributes.name, after.kindLabel, after.detailDocument]).toEqual([name, BROKEN_KIND, `${original ?? ''}${MEMO_ADDITION}`]);
      expect(featureAtTime(saved, timePointYearMonthDay(2020, 11, 12), id).kindLabel, `${name}の前日の種別`).toBe(CEASEFIRE_KIND);
    }
    // 4. 西サハラの下位領域は 2 つの区域のまま。2 つの区域は境の 133 頂点を共有する。
    for (const at of [CEASEFIRE, BREAKDOWN]) {
      expect(childIdsAtTime(saved, at, WESTERN_SAHARA), `${whenText(at)}の下位領域`).toEqual([EAST, WEST].sort());
    }
    const ringIds = (id: string) => {
      const f = featureAtTime(saved, BREAKDOWN, id);
      if (f.kind !== 'leaf') throw new Error(`${id} が面ではない`);
      return new Set(f.shape.rings.flatMap((r) => r.vertexIds.map(String)));
    };
    const westIds = ringIds(WEST);
    expect([...ringIds(EAST)].filter((id) => westIds.has(id)), '2 つの区域が共有する頂点').toHaveLength(133);
    // 停戦の日の姿は始まりのファイルと同じ。停戦が破れた日の頂点も始まりのファイルと同じ。
    expect(timeDigest(saved, CEASEFIRE), `${whenText(CEASEFIRE)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, CEASEFIRE));
    expect(vertexDigest(saved, BREAKDOWN), `${whenText(BREAKDOWN)}の頂点が始まりのファイルと同じ`).toBe(vertexDigest(pristine, BREAKDOWN));
  },
  // 通った回だけ、前後のファイルを manual/out/21-western-sahara.gimoza と 21-western-sahara-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
