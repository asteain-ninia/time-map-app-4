// マニュアルの見本 08「日本の都の移り変わり（藤原京から平安京まで）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/08-japan-capitals/sample.json` を替えた後も同じ）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/08-japan-capitals.spec.ts
// 出力は `manual/dist/videos/08-japan-capitals.webm` と動画の記録 `08-japan-capitals.json`、前後のファイル
// `manual/out/08-japan-capitals.gimoza` と `08-japan-capitals-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 筋書き（`manual/samples/08-japan-capitals/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを開き、700 年を表示し、地図を奈良と京都の辺りに寄せる（定義の
//         「最大ズーム倍率」は 1000 倍。既定の 50 倍では日本の全体より寄れない）。一覧の高さを縮める。
//   録画: 700 年の姿 → 745 年へ → 鍵を開ける → 平城京を選んで［745年に錨を作る］→［歴史の錨］の 710 年の行を
//         選び、［存続期間を編集］で終わりを 740 年にする → 742 年（平城京が無く恭仁京がある）→ 745 年（平城京が
//         再び現れる）→ 784 年で平城京を終わらせる → 1869 年へ、地図を東京まで引いて見せ、点の道具で東京を置く
//         → 平安京を 1869 年で終わらせる → 1868 年と行き来 → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、平城京の錨が 710〜740 年と 745〜784 年、平安京が 794〜1869 年、
//         東京が 1869 年から皇居の近く、ほかの 4 つは始まりのファイルと同じで、データ整合性チェックの食い違いが 0。

import { expect, test } from '@playwright/test';

import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYear } from '../../src/domain/time/time-point';
import { verticesAt } from '../../src/ui/live-lookup';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { recordScenario } from './recorder';
import {
  expectSampleFileClean,
  featuresAtYear,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
} from './sample';
import { jumpYear, saveAsFromMenu, stepYear, unlockEditing, yearText } from './steps';

const SAMPLE_ID = '08-japan-capitals';
const SAVED_FILE = '08-japan-capitals-after.gimoza';
/** `sample.json` の点の id と位置（Wikipedia の記事の座標）。 */
const HEIJO = { id: 'heijo', name: '平城京', at: { lon: 135.795556, lat: 34.691111 } } as const;
const HEIAN = { id: 'heian', name: '平安京', at: { lon: 135.740069, lat: 35.017961 } } as const;
/** 録画で置く東京の点（皇居の座標）。 */
const TOKYO_AT = { lon: 139.7527, lat: 35.6824 } as const;
const TOKYO_NAME = '東京';
const CAPITAL_KIND = '都';
/** 始まりのファイルのまま変わらないはずの点。 */
const UNCHANGED = ['fujiwara', 'kuni', 'naniwa', 'nagaoka'] as const;
/** 録画を始める年と、平城京が途切れる・戻る・終わる年、東京へ移る年。 */
const START = 700;
const BREAK = 740;
const RETURN = 745;
const MID_BREAK = 742;
const HEIJO_END = 784;
const TOKYO_YEAR = 1869;
/** 奈良と京都の辺り（藤原京から平安京まで）を地図の真ん中に置く縮尺。1 度あたりの画素。 */
const KANSAI = { lon: 135.75, lat: 34.8 } as const;
const KANSAI_PX_PER_DEG = 250;
/** 1869 年に地図の真ん中へ引いてくる所（京都と東京の間）。 */
const KYOTO_TOKYO_MIDDLE = { lon: 137.75, lat: 35.35 } as const;

/** その地物の歴史の錨の [始まりの年, 終わりの年（続くなら null）] の並び。 */
function spans(project: DomainProject, id: string): [number, number | null][] {
  const history = project.histories.find((h) => String(h.featureId) === id);
  if (history === undefined) throw new Error(`${id} の歴史が無い`);
  return history.series.entries.map((e) => [e.start.year, e.end === null ? null : e.end.year]);
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: START });
    await frameMapAt(page, KANSAI, KANSAI_PX_PER_DEG);
    // 一覧は 7 行あれば足りる。「選んだ地物」の欄を広くしておく（欄の下に［歴史の錨］がある）。
    await setListHeight(page, 175);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const selectOnMap = async (point: { id: string; at: { lon: number; lat: number } }, label: string) => {
      await ctx.click(await ctx.mapPoint(point.at), { label });
      await expect(active).toHaveText(point.id);
    };

    // 1. 700 年の姿（藤原京だけ）。
    ctx.mark(`${yearText(START)}の姿`);
    await expect(row('fujiwara')).toBeVisible();
    await ctx.pause(1500);

    // 2. 745 年へ。鍵を開け、平城京を選んで、この年に錨を作る。
    await jumpYear(ctx, RETURN, { label: `${yearText(RETURN)}へ` });
    await ctx.pause(1000);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(500);
    await selectOnMap(HEIJO, '地図で平城京を選ぶ');
    await ctx.pause(800);
    const createAnchor = page.getByTestId('create-anchor-here');
    await expect(createAnchor).toHaveText(`${yearText(RETURN)}に錨を作る`);
    await ctx.click(createAnchor, { label: `${yearText(RETURN)}に錨を作る` });
    await expect(page.getByTestId('ledger-anchors-heijo')).toHaveText('2本');
    await ctx.pause(1200);

    // 3. ［歴史の錨］を開いて 710 年の行を選び、［存続期間を編集］で終わりを 740 年にする。
    const anchorSummary = page.getByTestId('anchor-section-summary');
    await ctx.scrollUntilVisible(anchorSummary, panelBody, { label: '選んだ地物の欄を巻く' });
    await ctx.click(anchorSummary, { label: '歴史の錨を開く' });
    const firstRow = page.getByTestId('anchor-row-a-heijo-710');
    await ctx.scrollUntilVisible(firstRow, panelBody);
    await ctx.pause(800);
    await ctx.click(firstRow, { label: '710 年の錨を選ぶ' });
    await expect(page.getByTestId('timeline-current')).toHaveText(yearText(710));
    const interval = (part: string) => page.getByTestId(`anchor-interval-${part}a-heijo-710`);
    await ctx.scrollUntilVisible(interval('summary-'), panelBody);
    await ctx.click(interval('summary-'), { label: '存続期間を編集を開く' });
    const endPart = (suffix: string) => page.getByTestId(`anchor-interval-end-a-heijo-710-${suffix}`);
    await ctx.scrollUntilVisible(endPart('specify'), panelBody);
    await ctx.pause(600);
    await ctx.click(endPart('specify'), { label: '終了を指定' });
    await ctx.scrollUntilVisible(endPart('year'), panelBody);
    await ctx.type(endPart('year'), String(BREAK), { label: `終わりに ${String(BREAK)} を入れる` });
    await ctx.click(endPart('confirm'), { label: '反映' });
    await expect(firstRow).toContainText(`〜${yearText(BREAK)}`);
    await ctx.pause(1500);

    // 4. 742 年: 平城京が無く、恭仁京がある。745 年: 平城京が再び現れる。
    await jumpYear(ctx, MID_BREAK, { label: `${yearText(MID_BREAK)}へ` });
    await expect(row('kuni')).toBeVisible();
    await expect(row(HEIJO.id)).toHaveCount(0);
    await ctx.pause(2000);
    await jumpYear(ctx, RETURN, { label: `${yearText(RETURN)}へ戻る` });
    await expect(row(HEIJO.id)).toBeVisible();
    await ctx.pause(2000);

    // 5. 784 年で平城京を終わらせる（下位領域が無いので確認の板は出ず、押した時に終わる）。
    await jumpYear(ctx, HEIJO_END, { label: `${yearText(HEIJO_END)}へ` });
    await ctx.pause(800);
    await selectOnMap(HEIJO, '地図で平城京を選ぶ（784 年）');
    const endHere = page.getByTestId('end-here');
    await ctx.scrollUntilVisible(endHere, panelBody);
    await expect(endHere).toHaveText(PROPERTY_STRINGS.endHereLabel(yearText(HEIJO_END)));
    await ctx.pause(600);
    await ctx.click(endHere, { label: `${yearText(HEIJO_END)}に終わったことにする` });
    await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.endHereDone(HEIJO.name, yearText(HEIJO_END)));
    await expect(row(HEIJO.id)).toHaveCount(0);
    await ctx.pause(1800);
    await ctx.press('Escape');

    // 6. 1869 年へ。地図を東京まで引いて見せ、点の道具で東京を置く。
    await jumpYear(ctx, TOKYO_YEAR, { label: `${yearText(TOKYO_YEAR)}へ` });
    await ctx.pause(800);
    // 京都の上でホイールを回して離れ、東京が地図の右の端から 80 画素の内に入るまで続ける（京都は動かない）。
    await ctx.glide(await ctx.mapPoint(HEIAN.at), { label: '地図を離して東京まで見せる' });
    const map = await page.getByTestId('map-input-layer').boundingBox();
    if (map === null) throw new Error('地図が無い');
    for (let turn = 0; (await ctx.mapPoint(TOKYO_AT)).x > map.x + map.width - 80; turn += 1) {
      if (turn >= 20) throw new Error('20 回回しても東京が地図に入らない');
      await page.mouse.wheel(0, 120);
      await ctx.pause(350);
    }
    // 京都と東京の間を地図の真ん中へ引く（「選択」の道具のまま、地図を引けば地図が動く）。
    const middle = await ctx.mapPoint(KYOTO_TOKYO_MIDDLE);
    await ctx.drag(middle, { x: map.x + map.width / 2, y: map.y + map.height / 2 }, { label: '京都と東京の間を真ん中へ引く', ms: 1200 });
    await ctx.pause(800);
    await ctx.click(page.getByTestId('tool-add.point'), { label: '点の道具' });
    await ctx.click(await ctx.mapPoint(TOKYO_AT), { label: '皇居の所を押す' });
    await ctx.click(page.getByTestId('add-complete'), { label: '点を確定' });
    const form = page.getByTestId('add-property-form');
    await expect(form).toBeVisible();
    await ctx.type(page.getByTestId('add-name'), TOKYO_NAME, { label: '名前に東京' });
    await ctx.type(page.getByTestId('add-kind-label'), CAPITAL_KIND, { label: '種別に都' });
    await ctx.click(page.getByTestId('add-save'), { label: '保存' });
    await expect(form).toHaveCount(0);
    await ctx.pause(1500);

    // 7. 平安京を 1869 年で終わらせる。
    await ctx.click(page.getByTestId('tool-edit.select'), { label: '選択の道具' });
    await selectOnMap(HEIAN, '地図で平安京を選ぶ');
    await ctx.scrollUntilVisible(endHere, panelBody);
    await expect(endHere).toHaveText(PROPERTY_STRINGS.endHereLabel(yearText(TOKYO_YEAR)));
    await ctx.pause(600);
    await ctx.click(endHere, { label: `${yearText(TOKYO_YEAR)}に終わったことにする（平安京）` });
    await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.endHereDone(HEIAN.name, yearText(TOKYO_YEAR)));
    await ctx.pause(1500);
    await ctx.press('Escape');
    await expect(active).toHaveText('');

    // 8. 1868 年と 1869 年を行き来して、都が京都から東京へ移ったのを見せる。
    await stepYear(ctx, -1, TOKYO_YEAR - 1, { label: `${yearText(TOKYO_YEAR - 1)}へ戻る` });
    await expect(row(HEIAN.id)).toBeVisible();
    await ctx.pause(1800);
    await stepYear(ctx, 1, TOKYO_YEAR, { label: `${yearText(TOKYO_YEAR)}へ進む` });
    await expect(row(HEIAN.id)).toHaveCount(0);
    await ctx.pause(1800);

    // 9. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(yearText(TOKYO_YEAR));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    expectSampleFileClean(report);
    // 地物は 7 つ（始まりの 6 つと東京）。
    expect(saved.histories).toHaveLength(7);
    // 平城京は 710〜740 年と 745〜784 年（740〜745 年は途切れる）。平安京は 794〜1869 年。
    expect(spans(saved, HEIJO.id)).toEqual([
      [710, BREAK],
      [RETURN, HEIJO_END],
    ]);
    expect(spans(saved, HEIAN.id)).toEqual([[794, TOKYO_YEAR]]);
    for (const [year, present] of [
      [739, true],
      [BREAK, false],
      [MID_BREAK, false],
      [RETURN, true],
      [HEIJO_END - 1, true],
      [HEIJO_END, false],
    ] as const) {
      expect(featuresAtYear(saved, year).some((f) => String(f.id) === HEIJO.id), `${yearText(year)}に平城京が居るか`).toBe(present);
    }
    // 東京は 1869 年からで終わりなし、皇居の座標（押す位置は経度・緯度から計算するので、ほぼその座標ちょうどになる）。
    const tokyo = featuresAtYear(saved, TOKYO_YEAR).find((f) => f.attributes.name === TOKYO_NAME);
    expect(tokyo, '東京の点').toBeDefined();
    expect(tokyo!.kindLabel).toBe(CAPITAL_KIND);
    expect(tokyo!.parentId).toBeUndefined();
    expect(spans(saved, String(tokyo!.id))).toEqual([[TOKYO_YEAR, null]]);
    expect(featuresAtYear(saved, TOKYO_YEAR - 1).some((f) => f.id === tokyo!.id)).toBe(false);
    if (tokyo!.kind !== 'point') throw new Error('東京が点情報ではない');
    const at = verticesAt(saved, timePointYear(TOKYO_YEAR)).byId.get(tokyo!.vertexId)?.coordinate;
    expect(at, '東京の点の座標').toBeDefined();
    expect(Math.abs(at!.lon - TOKYO_AT.lon)).toBeLessThan(0.05);
    expect(Math.abs(at!.lat - TOKYO_AT.lat)).toBeLessThan(0.05);
    // ほかの 4 つは始まりのファイルと同じ。
    for (const id of UNCHANGED) {
      const of = (p: DomainProject) => JSON.stringify(p.histories.find((h) => String(h.featureId) === id));
      expect(of(saved), `${id} は始まりのファイルと同じ`).toBe(of(pristine));
    }
    test.info().annotations.push({ type: '東京の点', description: `${at!.lon.toFixed(5)}, ${at!.lat.toFixed(5)}` });
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
