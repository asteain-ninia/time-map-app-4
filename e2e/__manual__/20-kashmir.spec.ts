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
// 係争地の書き方の型のうち、この見本が見せるのは 2 つ:
//   - 係争地の片を独立した面情報にし、上位領域を実効支配している国にする（5 片）。争っている国は種別に書く。
//   - どの上位領域にも入れず、最上位に置く（シアチェン氷河）。
// 停戦線（実効支配線）は線情報で描かない。2 つの面の境（共有頂点）がそのまま停戦線で、境を動かせば両側の面が一緒に
// 変わる。1972 年の改称は、境を挟む 3 つの面の作業メモに書く。
//
// 筋書き（`manual/samples/20-kashmir/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き、1963 年を表示し、地図を 6 片に寄せる。鍵は閉じたまま。
//   録画: ［深さ ▾］で深さを 1 → 地図でアーザード・カシミールを選び、種別・上位領域・作業メモ → シアチェン氷河の
//         上位領域が最上位 → ［表示 ▾］で種別ごとに強調 → 鍵を開け、停戦線へ寄り、［◇ 頂点］で境の頂点を動かして
//         元に戻す → 1972 年へ → 境を挟む 3 つの面の作業メモに改称を書き足して保存 → 1984 年へ → シアチェン氷河の
//         作業メモに書き足して保存 → 1963 年と 1984 年で作業メモを見比べる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、筋書きの「保存したファイルで確かめること」を確かめる。
//
// 境の頂点を動かして元に戻す操作と作業メモの保存は、`src/ui/manual-kashmir-memo.test.tsx` が jsdom で通している。

import { expect, type Page } from '@playwright/test';

import { asFeatureId } from '../../src/domain/ids';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { COMMAND_LABEL_TEXT } from '../../src/ui/shell/command-result-strings';
import { worldToClient, type WorldPos } from '../helpers';
import { expandInLedger, pickTool, propertyField, revealInLedger } from './edit-steps';
import {
  appendToMemo,
  closeDisplayMenu,
  deepInsidePoint,
  openDisplayMenu,
  raiseDepthToOne,
  showMemo,
  toggleKindLabel,
  type InsidePick,
} from './memo-display';
import { featureVertexIds, vertexIdNear } from './ops';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  expectSampleFileClean,
  featureAtTime,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readProjectFile,
  readSavedSample,
  sampleStartIn,
  setListHeight,
  topLevelIdsAtTime,
  vertexDigest,
  timeDigest,
} from './sample';
import { jumpYear, moveMapTo, saveAsFromMenu, unlockEditing } from './steps';
import { whenText } from './when';

const SAMPLE_ID = '20-kashmir';
const SAVED_FILE = '20-kashmir-after.gimoza';
/** `sample.json` の地物の id と名前・種別。 */
const JAMMU_KASHMIR = asFeatureId('jammu-kashmir');
const AZAD_KASHMIR = asFeatureId('azad-kashmir');
const AZAD_KASHMIR_NAME = 'アーザード・カシミール';
const GILGIT_BALTISTAN = asFeatureId('gilgit-baltistan');
const PAKISTAN_NAME = 'パキスタン';
const SIACHEN = asFeatureId('siachen');
const SIACHEN_NAME = 'シアチェン氷河';
const INDIA_PAKISTAN_KIND = 'インドとパキスタンの係争地';
const INDIA_CHINA_KIND = 'インドと中国の係争地';
/** 停戦線（実効支配線）を境に持つ 3 つの面と、一覧でその上位領域。 */
const ALONG_THE_LINE = [
  { id: JAMMU_KASHMIR, parent: 'india', name: 'ジャンムー・カシミール州' },
  { id: AZAD_KASHMIR, parent: 'pakistan', name: AZAD_KASHMIR_NAME },
  { id: GILGIT_BALTISTAN, parent: 'pakistan', name: 'ギルギット・バルティスタン' },
] as const;
const ALL_IDS = ['india', 'pakistan', 'china', 'jammu-kashmir', 'azad-kashmir', 'gilgit-baltistan', 'aksai-chin', 'shaksgam', 'siachen'] as const;
const Y1963 = 1963;
const Y1972 = 1972;
const Y1984 = 1984;
/** 作業メモの末尾に書き足す文（`scenario.md`）。 */
const RENAME_MEMO_ADDITION = '1972-07-02 のシムラ協定で、停戦線は実効支配線に改称された。';
const SIACHEN_MEMO_ADDITION =
  '1984 年 4 月から、インド軍が氷河とサルトロ山脈の峠と高みを、パキスタン軍がサルトロ山脈のすぐ西の谷を押さえる。境は引かれていない。';
/** 地図を寄せる真ん中（6 片が入る。東経 72〜81 度・北緯 32〜37.5 度の真ん中）。 */
const VIEW_CENTER = { lon: 76.5, lat: 34.8 } as const;
const VIEW_SPAN = { lon: 10, lat: 6.5 } as const;
/**
 * 録画で動かす停戦線の頂点（ジャンムー・カシミール州とアーザード・カシミールの共有頂点のうち、隣の頂点から最も
 * 離れている点。0.26 度）と、移動先・拡大する縮尺（1 度あたりの画素数。定義の「最大ズーム倍率」400 以内）。
 */
const LINE_VERTEX = { lon: 74.66493, lat: 34.688323 } as const;
const LINE_VERTEX_TO = { lon: 74.68, lat: 34.8 } as const;
const LINE_PX_PER_DEG = 300;
/** 上の縮尺の地図で、ジャンムー・カシミール州を押す点（頂点の南）。 */
const IN_JAMMU_NEAR_LINE = { lon: 74.85, lat: 34.45 } as const;

/** 準備で選んだ、地図で押す点。 */
const picks: { azad?: InsidePick; siachen?: InsidePick } = {};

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
    await frameMapAt(page, VIEW_CENTER, Math.min(box.width / VIEW_SPAN.lon, box.height / VIEW_SPAN.lat));
    // 一覧は、鍵を開けた後に 3 つの面とシアチェン氷河の行を選ぶ。「選んだ地物」の欄も要るので、半分ずつにする。
    await setListHeight(page, 230);
    const pristine = readProjectFile(sampleStartIn(files, SAMPLE_ID).pristinePath);
    picks.azad = deepInsidePoint(pristine, Y1963, AZAD_KASHMIR);
    picks.siachen = deepInsidePoint(pristine, Y1963, SIACHEN);
    for (const name of ['azad', 'siachen'] as const) await expectOnMap(page, pickOf(name), name);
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
    ctx.mark(`${whenText(Y1963)}の姿`);
    await ctx.pause(1500);
    await raiseDepthToOne(ctx);
    await ctx.pause(1500);

    // 2. 地図でアーザード・カシミールを選び、名前・種別・上位領域・作業メモを見せる（鍵は閉じたまま）。
    await ctx.click(await ctx.mapPoint(pickOf('azad')), { label: '地図でアーザード・カシミールを選ぶ' });
    await expect(active).toHaveText(AZAD_KASHMIR);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(AZAD_KASHMIR_NAME);
    await expect(kindField).toHaveValue(INDIA_PAKISTAN_KIND);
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

    // 選んだ地物は表示の条件から外れても描かれるので、見え方を変える前に選びを外す。
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 4. ［表示 ▾］で、争っている国の組み合わせ（種別）ごとに強調する。
    await openDisplayMenu(ctx, { label: '表示を開く' });
    await ctx.pause(800);
    await toggleKindLabel(ctx, INDIA_PAKISTAN_KIND, 'emphasize', true, { label: 'インドとパキスタンの係争地を強調する' });
    await ctx.pause(3000);
    await toggleKindLabel(ctx, INDIA_PAKISTAN_KIND, 'emphasize', false);
    await toggleKindLabel(ctx, INDIA_CHINA_KIND, 'emphasize', true, { label: 'インドと中国の係争地を強調する' });
    await ctx.pause(3000);
    await toggleKindLabel(ctx, INDIA_CHINA_KIND, 'emphasize', false, { label: '強調を戻す' });
    await closeDisplayMenu(ctx);
    await ctx.pause(600);

    // 5. 停戦線は 2 つの面の境。鍵を開けて寄り、境の頂点を動かすと両側の面が一緒に変わる。元に戻す。
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await moveMapTo(ctx, LINE_VERTEX, LINE_PX_PER_DEG, '停戦線へ寄る');
    await ctx.click(await ctx.mapPoint(IN_JAMMU_NEAR_LINE), { label: '地図でジャンムー・カシミール州を選ぶ' });
    await expect(active).toHaveText(JAMMU_KASHMIR);
    await ctx.pause(800);
    await pickTool(ctx, 'edit.vertex', { label: '頂点の道具' });
    await ctx.pause(1200);
    await ctx.drag(await ctx.mapPoint(LINE_VERTEX), await ctx.mapPoint(LINE_VERTEX_TO), { label: '停戦線の頂点を動かす' });
    await expect(page.getByTestId('statusbar-result')).toContainText(COMMAND_LABEL_TEXT.vertexMove);
    await ctx.pause(3000);
    // 停戦線の形は変えないので、元に戻す。
    await ctx.press('Control+z', { label: '元に戻す' });
    await ctx.pause(2000);
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await ctx.press('Escape');
    await expect(active).toHaveText('');

    // 6. 1972 年: 停戦線を境に持つ 3 つの面の作業メモに、改称を書き足して保存する。一覧で選ぶと地図が面に寄る。
    await jumpYear(ctx, Y1972, { label: `${whenText(Y1972)}へ` });
    await ctx.pause(1000);
    for (const { id, parent, name } of ALONG_THE_LINE) {
      await expandInLedger(ctx, parent);
      await revealInLedger(ctx, id);
      await ctx.click(row(id), { label: `一覧で${name}を選ぶ` });
      await expect(active).toHaveText(id);
      await ctx.pause(600);
      await appendToMemo(ctx, RENAME_MEMO_ADDITION, { label: `${name}の作業メモに書き足す`, delayMs: 30 });
      await ctx.pause(600);
      await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(Y1972)));
      await ctx.click(save, { label: '1972 年に錨を作成して保存' });
      await expect(save).toBeDisabled();
      await ctx.pause(1000);
      await ctx.press('Escape');
      await expect(active).toHaveText('');
      await ctx.pause(400);
    }

    // 7. 1984 年: 一覧でシアチェン氷河を選び、作業メモに書き足して、錨を作って保存する（上位領域は変えない）。
    await jumpYear(ctx, Y1984, { label: `${whenText(Y1984)}へ` });
    await ctx.pause(1000);
    await revealInLedger(ctx, SIACHEN);
    await ctx.click(row(SIACHEN), { label: '一覧でシアチェン氷河を選ぶ（1984 年）' });
    await expect(active).toHaveText(SIACHEN);
    await ctx.pause(800);
    await appendToMemo(ctx, SIACHEN_MEMO_ADDITION, { label: '作業メモに書き足す（1984 年）', delayMs: 35 });
    await ctx.pause(800);
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(Y1984)));
    await ctx.click(save, { label: '1984 年に錨を作成して保存' });
    await expect(save).toBeDisabled();
    await ctx.pause(1200);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域は最上位のまま' });
    await expect(parentValue).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(1500);
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 8. 1963 年と 1984 年で、アーザード・カシミールの作業メモを見比べる（選んだまま年を動かす）。
    await jumpYear(ctx, Y1963, { label: `${whenText(Y1963)}へ戻る` });
    await ctx.pause(800);
    await revealInLedger(ctx, AZAD_KASHMIR);
    await ctx.click(row(AZAD_KASHMIR), { label: '一覧でアーザード・カシミールを選ぶ（1963 年）' });
    await expect(active).toHaveText(AZAD_KASHMIR);
    await showMemo(ctx);
    const memo = page.getByTestId('detail-doc-textarea');
    await expect(memo).not.toHaveValue(new RegExp(RENAME_MEMO_ADDITION));
    await ctx.pause(2500);
    await jumpYear(ctx, Y1984, { label: `${whenText(Y1984)}へ進む` });
    await expect(active).toHaveText(AZAD_KASHMIR);
    await showMemo(ctx);
    await expect(memo).toHaveValue(new RegExp(RENAME_MEMO_ADDITION));
    await ctx.pause(2500);
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 9. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(Y1984));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 1. データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査。形の検査も 0 件）。
    expectSampleFileClean(report);
    // 2. 地物は 9 つのまま。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([...ALL_IDS].sort());
    // 3. 停戦線を境に持つ 3 つの面の錨は 1963 年と 1972 年。1972 年の作業メモは元の文＋書き足した文。
    for (const { id } of ALONG_THE_LINE) {
      expect(anchorSpans(saved, id).map(([start]) => start), `${id} の錨の開始の年`).toEqual([Y1963, Y1972]);
      const original = featureAtTime(pristine, Y1963, id).detailDocument ?? '';
      expect(featureAtTime(saved, Y1963, id).detailDocument).toBe(original);
      expect(featureAtTime(saved, Y1972, id).detailDocument, `${id} の作業メモは元の文＋書き足した文`).toBe(original + RENAME_MEMO_ADDITION);
    }
    // 録画で動かした頂点は元の所にあり、両側の面が同じ頂点を引く。
    for (const year of [Y1963, Y1984]) {
      const vertex = vertexIdNear(saved, year, LINE_VERTEX);
      for (const id of [JAMMU_KASHMIR, AZAD_KASHMIR]) expect(featureVertexIds(saved, year, id), `${id} の境の頂点`).toContain(vertex);
    }
    // 4. シアチェン氷河の錨は 1963 年と 1984 年で、どちらも最上位。1984 年の作業メモは元の文＋書き足した文。
    expect(anchorSpans(saved, SIACHEN).map(([start]) => start), 'シアチェン氷河の錨の開始の年').toEqual([Y1963, Y1984]);
    for (const year of [Y1963, Y1984]) expect(topLevelIdsAtTime(saved, year), `${String(year)} 年に最上位`).toContain(SIACHEN);
    const siachenOriginal = featureAtTime(pristine, Y1963, SIACHEN);
    expect(featureAtTime(saved, Y1963, SIACHEN).detailDocument).toBe(siachenOriginal.detailDocument);
    expect(featureAtTime(saved, Y1984, SIACHEN).detailDocument, 'シアチェン氷河の作業メモは元の文＋書き足した文').toBe(
      `${siachenOriginal.detailDocument ?? ''}${SIACHEN_MEMO_ADDITION}`,
    );
    // 5. ほかの地物の錨は 1963 年の 1 本のまま。
    for (const id of ALL_IDS.filter((x) => x !== SIACHEN && !ALONG_THE_LINE.some((a) => a.id === x))) {
      expect(anchorSpans(saved, id).map(([start]) => start), `${id} の錨`).toEqual([Y1963]);
    }
    // 1963 年の姿は始まりのファイルと同じ。1972 年・1984 年の頂点も同じ（形は変えていない）。
    expect(timeDigest(saved, Y1963), `${whenText(Y1963)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, Y1963));
    for (const year of [Y1972, Y1984]) {
      expect(vertexDigest(saved, year), `${whenText(year)}の頂点が始まりのファイルと同じ`).toBe(vertexDigest(pristine, year));
    }
    // 6. 種別ごとの見え方（強調）はファイルに入らない（FR-113）。入れる欄が無いので、地物の値だけを見た。
  },
  // 通った回だけ、前後のファイルを manual/out/20-kashmir.gimoza と 20-kashmir-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
