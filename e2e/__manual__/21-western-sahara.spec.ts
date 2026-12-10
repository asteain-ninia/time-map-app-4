// マニュアルの見本 21「西サハラの停戦（1991 年）と、停戦が破れた年（2020 年）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/21-western-sahara/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/21-western-sahara.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/21-western-sahara.webm` と動画の記録 `21-western-sahara.json`、前後のファイル
// `manual/out/21-western-sahara.gimoza` と `21-western-sahara-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 係争地の書き方の型のうち、この見本が見せるのは 2 つ:
//   - 係争地そのもの（西サハラ）を上位領域にし、下を実効支配の区域で分ける。
//   - 停戦線（砂の壁）を線情報で境の上に重ね、種別で見え方を切り替える。種別が年で変わる。
//
// 筋書き（`manual/samples/21-western-sahara/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き、1991 年を表示し、地図を西サハラに寄せる。鍵は閉じたまま。
//   録画: ［深さ ▾］で深さを 1 → 一覧で西サハラの下を開く → 地図で砂の壁の東を選び、名前・種別・上位領域・作業メモ
//         → 地図で砂の壁を選び、名前・種別・作業メモ → ［表示 ▾］で種別「停戦線」を隠して戻す → 2020 年へ → 鍵を開ける
//         → 一覧で砂の壁を選び、種別を「対峙の線」に、作業メモに書き足して［2020年に錨を作って保存］→ 1991 年へ戻り、一覧で選んだ
//         砂の壁の種別が「停戦線」のままであることを見せる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、筋書きの「保存したファイルで確かめること」の 5 つ。

import { expect, type Page } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { DISPLAY_CONTROL_STRINGS } from '../../src/ui/shell/strings';
import { worldToClient } from '../helpers';
import { propertyField, typeIntoProperty } from './edit-steps';
import { appendToMemo, clearLinePoint, closeDisplayMenu, openDisplayMenu, toggleKindLabel } from './line-memo';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  childIdsAtYear,
  expectSampleFileClean,
  featureAtYear,
  openSample,
  publishSampleFiles,
  readProjectFile,
  readSavedSample,
  sampleStartIn,
  setListHeight,
  vertexDigest,
  yearDigest,
} from './sample';
import { jumpYear, saveAsFromMenu, unlockEditing, yearText } from './steps';

const SAMPLE_ID = '21-western-sahara';
const SAVED_FILE = '21-western-sahara-after.gimoza';
/** `sample.json` の地物の id と名前・種別。 */
const WESTERN_SAHARA = asFeatureId('western-sahara');
const WESTERN_SAHARA_NAME = '西サハラ';
const WEST = asFeatureId('west-of-berm');
const EAST = asFeatureId('east-of-berm');
const EAST_NAME = '砂の壁の東';
const ZONE_KIND = '実効支配の区域';
const BERM = asFeatureId('berm');
const BERM_NAME = '砂の壁';
const CEASEFIRE_KIND = '停戦線';
const STANDOFF_KIND = '対峙の線';
const CEASEFIRE = 1991;
const BREAKDOWN = 2020;
/** 作業メモの末尾に書き足す文（`scenario.md` の 3-4）。 */
const MEMO_ADDITION = '2020 年、1991 年の停戦が破れ、戦闘が始まった。';
/** 地図で押す、砂の壁の東の中の点（ティファリティの辺り。境から離れた内側）。 */
const IN_EAST = { lon: -10.3, lat: 26.4 } as const;
/** 砂の壁を押す点を探す範囲（西サハラの全体）。 */
const SAHARA_BOX = { west: -17.5, east: -8.5, south: 20.5, north: 28 } as const;

/**
 * 準備で選んだ、地図で砂の壁を押す点。砂の壁は 2 つの区域の境と同じ座標に重ねてあり、頂点の間が 0.2 度ほどしか
 * ないので、鍵を開けた「選択」の道具では、どこを押しても近くの区域の頂点を先に掴む（2026-12-11 の実測: 頂点から
 * 最も離れた点でも 4 画素）。そこで地図で押すのは鍵を閉じている間（頂点を掴まない）だけにし、鍵を開けた後は一覧の
 * 行で選ぶ。
 */
let bermPoint = { lon: 0, lat: 0 };

async function pickBermPoint(page: Page, pristinePath: string): Promise<void> {
  const pick = clearLinePoint(readProjectFile(pristinePath), CEASEFIRE, BERM, SAHARA_BOX);
  const box = (await page.getByTestId('map-input-layer').boundingBox())!;
  const at = await worldToClient(page, pick.at);
  expect(at.x > box.x + 40 && at.x < box.x + box.width - 40 && at.y > box.y + 40 && at.y < box.y + box.height - 40, '押す点が地図に入っている').toBe(true);
  bermPoint = pick.at;
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: CEASEFIRE, frame: WESTERN_SAHARA });
    // 一覧は 4 行が見えれば足りる。「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 200);
    await pickBermPoint(page, sampleStartIn(files, SAMPLE_ID).pristinePath);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const nameField = propertyField(ctx, 'name');
    const kindField = propertyField(ctx, 'kindLabel');

    // 1. 1991 年の姿。深さ 0 では西サハラが 1 つの灰色の面に見えるので、［深さ ▾］で深さを 1 にして 2 つの区域を分けて見せる。
    ctx.mark(`${yearText(CEASEFIRE)}の姿`);
    await ctx.pause(1500);
    const depthButton = page.getByTestId('option-depth-button');
    await ctx.click(depthButton, { label: '深さを開く' });
    await expect(depthButton).toHaveAttribute('aria-expanded', 'true');
    await ctx.pause(500);
    await ctx.click(page.getByRole('button', { name: DISPLAY_CONTROL_STRINGS.globalDepthUpLabel, exact: true }), { label: '深さを 1 に' });
    await expect(page.getByTestId('global-depth-readout')).toContainText(`${DISPLAY_CONTROL_STRINGS.globalDepthLabel}: 1`);
    await ctx.pause(800);
    await ctx.click(depthButton);
    await expect(depthButton).toHaveAttribute('aria-expanded', 'false');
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
    await expect(kindField).toHaveValue(ZONE_KIND);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(WESTERN_SAHARA_NAME);
    await ctx.pause(1500);
    const summary = page.getByTestId('detail-document-summary');
    await ctx.scrollUntilVisible(summary, panelBody);
    await ctx.click(summary, { label: '作業メモを開く' });
    await ctx.scrollUntilVisible(page.getByTestId('detail-doc-text'), panelBody);
    await expect(page.getByTestId('detail-doc-text')).toContainText('実効支配: ポリサリオ戦線');
    await ctx.pause(3000);

    // 3. 地図で砂の壁（線情報）を選び、名前・種別・作業メモを見せる。
    await ctx.click(await ctx.mapPoint(bermPoint), { label: '地図で砂の壁を選ぶ' });
    await expect(active).toHaveText(BERM);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(BERM_NAME);
    await expect(kindField).toHaveValue(CEASEFIRE_KIND);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('detail-doc-text'), panelBody, { label: '作業メモを見せる' });
    await expect(page.getByTestId('detail-doc-text')).toContainText('1987-04-16');
    await ctx.pause(2500);
    // 選んだ地物は表示の条件から外れても描かれるので、隠す前に選びを外す。
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 4. ［表示 ▾］で種別「停戦線」を隠す。線が消えても、2 つの区域の境が同じ所に残る。戻して閉じる。
    await openDisplayMenu(ctx, { label: '表示を開く' });
    await ctx.pause(800);
    await toggleKindLabel(ctx, CEASEFIRE_KIND, 'hide', true, { label: '停戦線を隠す' });
    await ctx.pause(3000);
    await toggleKindLabel(ctx, CEASEFIRE_KIND, 'hide', false, { label: '停戦線を戻す' });
    await ctx.pause(1500);
    await closeDisplayMenu(ctx);
    await ctx.pause(600);

    // 5. 2020 年: 鍵を開け、砂の壁の種別を「対峙の線」に書き換え、作業メモに書き足して、2020 年に錨を作って保存する。
    await jumpYear(ctx, BREAKDOWN, { label: `${yearText(BREAKDOWN)}へ` });
    await ctx.pause(1000);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    // 鍵を開けた後は、地図で押すと区域の頂点を掴むので、一覧の行で選ぶ（`bermPoint` の注記）。
    await ctx.scrollUntilVisible(row(BERM), page.getByTestId('ledger-scroller'));
    await ctx.click(row(BERM), { label: '一覧で砂の壁を選ぶ（2020 年）' });
    await expect(active).toHaveText(BERM);
    await ctx.pause(800);
    await typeIntoProperty(ctx, 'kindLabel', STANDOFF_KIND, { label: '種別を対峙の線に' });
    await ctx.pause(500);
    await appendToMemo(ctx, MEMO_ADDITION, { label: '作業メモに書き足す' });
    await ctx.pause(800);
    const save = page.getByTestId('save-button');
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(yearText(BREAKDOWN)));
    await ctx.click(save, { label: '2020 年に錨を作って保存' });
    await expect(save).toBeDisabled();
    await ctx.pause(1500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 6. 1991 年へ戻り、砂の壁の種別が「停戦線」のままであることを見せる。
    await jumpYear(ctx, CEASEFIRE, { label: `${yearText(CEASEFIRE)}へ戻る` });
    await ctx.pause(800);
    await ctx.scrollUntilVisible(row(BERM), page.getByTestId('ledger-scroller'));
    await ctx.click(row(BERM), { label: '一覧で砂の壁を選ぶ（1991 年）' });
    await expect(active).toHaveText(BERM);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(kindField).toHaveValue(CEASEFIRE_KIND);
    await ctx.pause(2500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 7. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(yearText(CEASEFIRE));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 1. データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査。形の検査も 0 件）。
    expectSampleFileClean(report);
    // 2. 地物は 4 つのまま。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([WESTERN_SAHARA, WEST, EAST, BERM].sort());
    // 3. 砂の壁の錨は 1991 年と 2020 年。1991 年は種別「停戦線」で作業メモは元のまま、2020 年は「対峙の線」で
    //    作業メモは元の文に書き足した文。頂点の並びは同じ（138 個）。
    expect(anchorSpans(saved, BERM).map(([start]) => start), '砂の壁の錨の開始の年').toEqual([CEASEFIRE, BREAKDOWN]);
    const original = featureAtYear(pristine, CEASEFIRE, BERM);
    const before = featureAtYear(saved, CEASEFIRE, BERM);
    const after = featureAtYear(saved, BREAKDOWN, BERM);
    expect(before.kindLabel).toBe(CEASEFIRE_KIND);
    expect(before.detailDocument).toBe(original.detailDocument);
    expect(after.kindLabel).toBe(STANDOFF_KIND);
    expect(after.attributes.name).toBe(BERM_NAME);
    expect(after.detailDocument, '作業メモは元の文＋書き足した文').toBe(`${original.detailDocument ?? ''}${MEMO_ADDITION}`);
    if (before.kind !== 'line' || after.kind !== 'line') throw new Error('砂の壁が線情報ではない');
    expect(after.vertexIds).toEqual(before.vertexIds);
    expect(after.vertexIds).toHaveLength(138);
    // 4. 西サハラの下位領域は 2 つの区域のまま。2 つの区域は境の 133 頂点を共有する。
    for (const year of [CEASEFIRE, BREAKDOWN]) {
      expect(childIdsAtYear(saved, year, WESTERN_SAHARA), `${String(year)} 年の下位領域`).toEqual([EAST, WEST].sort());
    }
    const ringIds = (id: string) => {
      const f = featureAtYear(saved, BREAKDOWN, id);
      if (f.kind !== 'leaf') throw new Error(`${id} が面ではない`);
      return new Set(f.shape.rings.flatMap((r) => r.vertexIds.map(String)));
    };
    const westIds = ringIds(WEST);
    expect([...ringIds(EAST)].filter((id) => westIds.has(id)), '2 つの区域が共有する頂点').toHaveLength(133);
    // 1991 年の姿は始まりのファイルと同じ。2020 年の頂点も始まりのファイルと同じ。
    expect(yearDigest(saved, CEASEFIRE), `${yearText(CEASEFIRE)}の姿が始まりのファイルと同じ`).toBe(yearDigest(pristine, CEASEFIRE));
    expect(vertexDigest(saved, BREAKDOWN), `${yearText(BREAKDOWN)}の頂点が始まりのファイルと同じ`).toBe(vertexDigest(pristine, BREAKDOWN));
  },
  // 通った回だけ、前後のファイルを manual/out/21-western-sahara.gimoza と 21-western-sahara-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
