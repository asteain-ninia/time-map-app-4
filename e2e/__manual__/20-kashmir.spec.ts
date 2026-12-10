// マニュアルの見本 20「カシミールの係争地（1963 年・1972 年・1984 年）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/20-kashmir/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/20-kashmir.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/20-kashmir.webm` と動画の記録 `20-kashmir.json`、前後のファイル
// `manual/out/20-kashmir.gimoza` と `20-kashmir-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 係争地の書き方の型のうち、この見本が見せるのは 3 つ:
//   - 係争地の片を独立した面情報にし、上位領域を実効支配している国にする（5 片）。
//   - どの上位領域にも入れず、最上位に置く（シアチェン氷河）。
//   - 停戦線と各側の主張の線を線情報で境の上に重ね、種別で見え方を切り替える。線の名前と種別が年で変わる。
//
// 筋書き（`manual/samples/20-kashmir/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き、1963 年を表示し、地図を 6 片に寄せる。鍵は閉じたまま。
//   録画: ［深さ ▾］で深さを 1 → 地図でアーザード・カシミールを選び、種別・上位領域・作業メモ → シアチェン氷河の
//         上位領域が最上位 → 停戦線の名前と種別 → ［表示 ▾］で係争地を目立たせて戻す・パキスタンの主張とインドの主張を
//         交互に隠して戻す → 1972 年へ → 鍵を開ける → 一覧で停戦線を選び、名前と種別を「実効支配線」に、作業メモに
//         書き足して［1972年に錨を作って保存］→ 1984 年へ → 地図でシアチェン氷河を選び、作業メモに書き足して
//         ［1984年に錨を作って保存］→ 1963 年と 1984 年で線の名前を見比べる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、筋書きの「保存したファイルで確かめること」の 6 つ。

import { expect, type Page } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { DISPLAY_CONTROL_STRINGS } from '../../src/ui/shell/strings';
import { liveCamera, worldToClient, type WorldPos } from '../helpers';
import { propertyField, typeIntoProperty } from './edit-steps';
import {
  appendToMemo,
  clearLinePoint,
  closeDisplayMenu,
  deepInsidePoint,
  openDisplayMenu,
  showMemo,
  toggleKindLabel,
  type LinePick,
} from './line-memo';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  expectSampleFileClean,
  featureAtYear,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readProjectFile,
  readSavedSample,
  sampleStartIn,
  setListHeight,
  topLevelIdsAtYear,
  vertexDigest,
  yearDigest,
} from './sample';
import { jumpYear, saveAsFromMenu, unlockEditing, yearText } from './steps';

const SAMPLE_ID = '20-kashmir';
const SAVED_FILE = '20-kashmir-after.gimoza';
/** `sample.json` の地物の id と名前・種別。 */
const AZAD_KASHMIR = asFeatureId('azad-kashmir');
const AZAD_KASHMIR_NAME = 'アーザード・カシミール';
const PAKISTAN_NAME = 'パキスタン';
const SIACHEN = asFeatureId('siachen');
const SIACHEN_NAME = 'シアチェン氷河';
const LINE = asFeatureId('ceasefire-line');
const CEASEFIRE_NAME = '停戦線';
const LOC_NAME = '実効支配線';
const DISPUTED_KIND = '係争地';
const INDIA_CLAIM_KIND = 'インドの主張';
const PAKISTAN_CLAIM_KIND = 'パキスタンの主張';
const ALL_IDS = [
  'india',
  'pakistan',
  'china',
  'jammu-kashmir',
  'azad-kashmir',
  'gilgit-baltistan',
  'aksai-chin',
  'shaksgam',
  'siachen',
  'ceasefire-line',
  'india-claim-aksai-chin',
  'india-claim-shaksgam',
  'india-claim-azad-kashmir',
  'india-claim-gilgit-baltistan',
  'pakistan-claim',
] as const;
const Y1963 = 1963;
const Y1972 = 1972;
const Y1984 = 1984;
/** 作業メモの末尾に書き足す文（`scenario.md` の 4-4 と 5-3）。 */
const LINE_MEMO_ADDITION = '1972-07-02 のシムラ協定で、停戦線を実効支配線と呼び替えた。';
const SIACHEN_MEMO_ADDITION =
  '1984 年 4 月から、インド軍が氷河とサルトロ山脈の峠と高みを、パキスタン軍がサルトロ山脈のすぐ西の谷を押さえる。境は引かれていない。';
/** 地図を寄せる真ん中（6 片が入る。東経 72〜81 度・北緯 32〜37.5 度の真ん中）。 */
const VIEW_CENTER = { lon: 76.5, lat: 34.8 } as const;
const VIEW_SPAN = { lon: 10, lat: 6.5 } as const;
/** 停戦線を押す点を探す範囲。 */
const KASHMIR_BOX = { west: 72, east: 81, south: 32, north: 37.5 } as const;
/** 鍵を開けた後に地図で面を押すとき、押す点からいちばん近い辺までに要る画素（頂点を掴む半径より十分に大きく）。 */
const MIN_CLEARANCE_PX = 20;

/** 準備で選んだ、地図で押す点。 */
const picks: { azad?: LinePick; siachen?: LinePick; line?: LinePick } = {};

function pickOf(name: keyof typeof picks): WorldPos {
  const p = picks[name];
  if (p === undefined) throw new Error(`押す点 ${name} を準備で選んでいない`);
  return p.at;
}

async function expectOnMap(page: Page, at: WorldPos, what: string): Promise<void> {
  const box = (await page.getByTestId('map-input-layer').boundingBox())!;
  const p = await worldToClient(page, at);
  expect(p.x > box.x + 40 && p.x < box.x + box.width - 40 && p.y > box.y + 40 && p.y < box.y + box.height - 40, `${what}が地図に入っている`).toBe(true);
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: Y1963 });
    const box = (await page.getByTestId('map-input-layer').boundingBox())!;
    // 縮尺は設定の「最大ズーム倍率」の既定（1 度あたり 50 画素）で止まるので、その少し手前まで。
    await frameMapAt(page, VIEW_CENTER, Math.min(48, box.width / VIEW_SPAN.lon, box.height / VIEW_SPAN.lat));
    // 一覧は 10 行あり、鍵を開けた後に停戦線の行を選ぶ。「選んだ地物」の欄も要るので、半分ずつにする。
    await setListHeight(page, 230);
    const pristine = readProjectFile(sampleStartIn(files, SAMPLE_ID).pristinePath);
    picks.azad = deepInsidePoint(pristine, Y1963, AZAD_KASHMIR);
    picks.siachen = deepInsidePoint(pristine, Y1963, SIACHEN);
    picks.line = clearLinePoint(pristine, Y1963, LINE, KASHMIR_BOX);
    const { zoom } = await liveCamera(page);
    // シアチェン氷河は鍵を開けた後にも地図で押すので、頂点を掴まないほど辺から離れていること。
    expect(picks.siachen.clearanceDeg * zoom, 'シアチェン氷河を押す点と辺の間（画素）').toBeGreaterThan(MIN_CLEARANCE_PX);
    for (const name of ['azad', 'siachen', 'line'] as const) await expectOnMap(page, pickOf(name), name);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const nameField = propertyField(ctx, 'name');
    const kindField = propertyField(ctx, 'kindLabel');
    const parentValue = page.getByTestId('parent-value');
    const save = page.getByTestId('save-button');

    // 1. 1963 年の姿。深さ 0 では国ごとに 1 つの灰色の面に見えるので、［深さ ▾］で深さを 1 にして 6 片を分けて見せる。
    ctx.mark(`${yearText(Y1963)}の姿`);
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
    await ctx.pause(1500);

    // 2. 地図でアーザード・カシミールを選び、名前・種別・上位領域・作業メモを見せる（鍵は閉じたまま）。
    await ctx.click(await ctx.mapPoint(pickOf('azad')), { label: '地図でアーザード・カシミールを選ぶ' });
    await expect(active).toHaveText(AZAD_KASHMIR);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(AZAD_KASHMIR_NAME);
    await expect(kindField).toHaveValue(DISPUTED_KIND);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(parentValue).toHaveText(PAKISTAN_NAME);
    await ctx.pause(1500);
    await showMemo(ctx, { label: '作業メモを開く' });
    await expect(page.getByTestId('detail-doc-text')).toContainText('施政: パキスタン。主張: インド');
    await ctx.pause(3500);

    // 3. 地図でシアチェン氷河を選び、上位領域が［最上位］であることを見せる。
    await ctx.click(await ctx.mapPoint(pickOf('siachen')), { label: '地図でシアチェン氷河を選ぶ' });
    await expect(active).toHaveText(SIACHEN);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody);
    await expect(nameField).toHaveValue(SIACHEN_NAME);
    await expect(parentValue).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(2000);

    // 4. 地図で停戦線（線情報）を選び、名前と種別を見せる。
    await ctx.click(await ctx.mapPoint(pickOf('line')), { label: '地図で停戦線を選ぶ' });
    await expect(active).toHaveText(LINE);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(CEASEFIRE_NAME);
    await expect(kindField).toHaveValue(CEASEFIRE_NAME);
    await ctx.pause(2000);
    // 選んだ地物は表示の条件から外れても描かれるので、見え方を変える前に選びを外す。
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 5. ［表示 ▾］で係争地を目立たせ、戻す。次に各側の主張の線を交互に隠して、各側の見方を見せる。
    await openDisplayMenu(ctx, { label: '表示を開く' });
    await ctx.pause(800);
    await toggleKindLabel(ctx, DISPUTED_KIND, 'emphasize', true, { label: '係争地を目立たせる' });
    await ctx.pause(3000);
    await toggleKindLabel(ctx, DISPUTED_KIND, 'emphasize', false, { label: '目立たせるのを戻す' });
    await ctx.pause(1200);
    await toggleKindLabel(ctx, PAKISTAN_CLAIM_KIND, 'hide', true, { label: 'パキスタンの主張を隠す' });
    await ctx.pause(3000);
    await toggleKindLabel(ctx, PAKISTAN_CLAIM_KIND, 'hide', false, { label: 'パキスタンの主張を戻す' });
    await ctx.pause(600);
    await toggleKindLabel(ctx, INDIA_CLAIM_KIND, 'hide', true, { label: 'インドの主張を隠す' });
    await ctx.pause(3000);
    await toggleKindLabel(ctx, INDIA_CLAIM_KIND, 'hide', false, { label: 'インドの主張を戻す' });
    await ctx.pause(1200);
    await closeDisplayMenu(ctx);
    await ctx.pause(600);

    // 6. 1972 年: 鍵を開け、一覧で停戦線を選び、名前と種別を「実効支配線」に、作業メモに書き足して、錨を作って保存する。
    //    停戦線は面の境に重ねてあり頂点が細かいので、鍵を開けた後は地図で押すと面の頂点を掴む。一覧の行で選ぶ。
    await jumpYear(ctx, Y1972, { label: `${yearText(Y1972)}へ` });
    await ctx.pause(1000);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.scrollUntilVisible(row(LINE), page.getByTestId('ledger-scroller'));
    await ctx.click(row(LINE), { label: '一覧で停戦線を選ぶ' });
    await expect(active).toHaveText(LINE);
    await ctx.pause(800);
    await typeIntoProperty(ctx, 'name', LOC_NAME, { label: '名前を実効支配線に' });
    await typeIntoProperty(ctx, 'kindLabel', LOC_NAME, { label: '種別を実効支配線に' });
    await ctx.pause(500);
    await appendToMemo(ctx, LINE_MEMO_ADDITION, { label: '作業メモに書き足す（1972 年）' });
    await ctx.pause(800);
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(yearText(Y1972)));
    await ctx.click(save, { label: '1972 年に錨を作って保存' });
    await expect(save).toBeDisabled();
    await ctx.pause(1500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 7. 1984 年: 地図でシアチェン氷河を選び、作業メモに書き足して、錨を作って保存する（上位領域は変えない）。
    await jumpYear(ctx, Y1984, { label: `${yearText(Y1984)}へ` });
    await ctx.pause(1000);
    await ctx.click(await ctx.mapPoint(pickOf('siachen')), { label: '地図でシアチェン氷河を選ぶ（1984 年）' });
    await expect(active).toHaveText(SIACHEN);
    await expect(page.getByTestId('app-active-vertex')).toHaveText('');
    await ctx.pause(800);
    await appendToMemo(ctx, SIACHEN_MEMO_ADDITION, { label: '作業メモに書き足す（1984 年）', delayMs: 35 });
    await ctx.pause(800);
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(yearText(Y1984)));
    await ctx.click(save, { label: '1984 年に錨を作って保存' });
    await expect(save).toBeDisabled();
    await ctx.pause(1200);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域は最上位のまま' });
    await expect(parentValue).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(1500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 8. 1963 年と 1984 年で、同じ線の名前を見比べる（一覧で選び、選んだまま年を動かす）。
    await jumpYear(ctx, Y1963, { label: `${yearText(Y1963)}へ戻る` });
    await ctx.pause(800);
    await ctx.scrollUntilVisible(row(LINE), page.getByTestId('ledger-scroller'));
    await ctx.click(row(LINE), { label: '一覧で停戦線を選ぶ（1963 年）' });
    await expect(active).toHaveText(LINE);
    await ctx.scrollUntilVisible(nameField, panelBody);
    await expect(nameField).toHaveValue(CEASEFIRE_NAME);
    await ctx.pause(2500);
    await jumpYear(ctx, Y1984, { label: `${yearText(Y1984)}へ進む` });
    await expect(active).toHaveText(LINE);
    await expect(nameField).toHaveValue(LOC_NAME);
    await ctx.pause(2500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 9. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(yearText(Y1984));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 1. データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査。形の検査も 0 件）。
    expectSampleFileClean(report);
    // 2. 地物は 15 のまま。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([...ALL_IDS].sort());
    // 3. 停戦線の錨は 1963 年と 1972 年。1972 年は名前と種別が「実効支配線」、作業メモは元の文＋書き足した文。
    //    頂点の並びは同じ（153 個）。
    expect(anchorSpans(saved, LINE).map(([start]) => start), '停戦線の錨の開始の年').toEqual([Y1963, Y1972]);
    const lineOriginal = featureAtYear(pristine, Y1963, LINE);
    const line1963 = featureAtYear(saved, Y1963, LINE);
    const line1972 = featureAtYear(saved, Y1972, LINE);
    expect([line1963.attributes.name, line1963.kindLabel, line1963.detailDocument]).toEqual([
      CEASEFIRE_NAME,
      CEASEFIRE_NAME,
      lineOriginal.detailDocument,
    ]);
    expect([line1972.attributes.name, line1972.kindLabel]).toEqual([LOC_NAME, LOC_NAME]);
    expect(line1972.detailDocument, '停戦線の作業メモは元の文＋書き足した文').toBe(`${lineOriginal.detailDocument ?? ''}${LINE_MEMO_ADDITION}`);
    if (line1963.kind !== 'line' || line1972.kind !== 'line') throw new Error('停戦線が線情報ではない');
    expect(line1972.vertexIds).toEqual(line1963.vertexIds);
    expect(line1972.vertexIds).toHaveLength(153);
    // 4. シアチェン氷河の錨は 1963 年と 1984 年で、どちらも最上位。1984 年の作業メモは元の文＋書き足した文。
    expect(anchorSpans(saved, SIACHEN).map(([start]) => start), 'シアチェン氷河の錨の開始の年').toEqual([Y1963, Y1984]);
    for (const year of [Y1963, Y1984]) expect(topLevelIdsAtYear(saved, year), `${String(year)} 年に最上位`).toContain(SIACHEN);
    const siachenOriginal = featureAtYear(pristine, Y1963, SIACHEN);
    expect(featureAtYear(saved, Y1963, SIACHEN).detailDocument).toBe(siachenOriginal.detailDocument);
    expect(featureAtYear(saved, Y1984, SIACHEN).detailDocument, 'シアチェン氷河の作業メモは元の文＋書き足した文').toBe(
      `${siachenOriginal.detailDocument ?? ''}${SIACHEN_MEMO_ADDITION}`,
    );
    // 5. ほかの地物の錨は 1963 年の 1 本のまま。
    for (const id of ALL_IDS.filter((x) => x !== LINE && x !== SIACHEN)) {
      expect(anchorSpans(saved, id).map(([start]) => start), `${id} の錨`).toEqual([Y1963]);
    }
    // 1963 年の姿は始まりのファイルと同じ。1972 年・1984 年の頂点も同じ（形は変えていない）。
    expect(yearDigest(saved, Y1963), `${yearText(Y1963)}の姿が始まりのファイルと同じ`).toBe(yearDigest(pristine, Y1963));
    for (const year of [Y1972, Y1984]) {
      expect(vertexDigest(saved, year), `${yearText(year)}の頂点が始まりのファイルと同じ`).toBe(vertexDigest(pristine, year));
    }
    // 6. 種別ごとの見え方（目立たせる・隠す）はファイルに入らない（FR-113）。入れる欄が無いので、地物の値だけを見た。
  },
  // 通った回だけ、前後のファイルを manual/out/20-kashmir.gimoza と 20-kashmir-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
