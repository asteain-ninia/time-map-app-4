// マニュアルの見本 11「バチカン市国の成立（1929 年）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/11-vatican/sample.json`・`boundary.json` を替えた後も同じ）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/11-vatican.spec.ts
// 出力は `manual/dist/videos/11-vatican.webm` と動画の記録 `11-vatican.json`、前後のファイル
// `manual/out/11-vatican.gimoza` と `11-vatican-after.gimoza`。サイトは続けて `npm run manual:site`。
// 検査は、打った境と OpenStreetMap の境のずれの最大と、地球の上の面積を標準出力に書く（見本のページに書く数）。
//
// 境の点: OpenStreetMap の関係 36989 の外周（`manual/samples/11-vatican/boundary.json`。256 点、版と利用条件は
// `manual/元データ.md`）を、`manual/tools/thin.ts` で 30 点以下に間引いて打つ。Natural Earth のバチカンは 6 頂点の
// 簡略な形なので使わない。
//
// 筋書き（`manual/samples/11-vatican/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを開き、1928 年を表示し、地図の真ん中をバチカンにする（既定の「最大ズーム
//         倍率」50 倍のまま、イタリアの辺りが見える縮尺）。
//   録画: 1928 年のローマ県 → 鍵を開ける → ツール → 設定で、最大ズーム倍率 10000・赤道長・扁平率を地球の値に
//         → 1929 年へ → バチカンの上でホイールを回して上限まで寄る → 穴あけでローマ県を選び、境の点を打って確定
//         → 名前と種別を入れて保存 → 所属を最上位へ → 面積を見せる → 測るで東西の幅 → 1933 年へ、1934 年へ進んで
//         ローマ県が終わってもバチカン市国が続くのを見せる → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、バチカン市国が 1929 年から終わりなしで最上位、ローマ県は 1934 年に
//         終わり、1929 年の錨にバチカン市国の外周と同じ頂点の穴（穴あけは穴の縁を共有頂点にする）、1934 年は
//         バチカン市国だけ、設定の 3 つの値、1928 年は始まりのファイルと同じ、データ整合性チェックの食い違いが 0。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from '@playwright/test';

import { readSourceText } from '../../src/test-support/read-source-text';
import { FEATURE_KIND } from '../../src/domain/feature';
import { asFeatureId, type VertexId } from '../../src/domain/ids';
import { RING_KIND } from '../../src/domain/ring';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { createGeoParams } from '../../src/domain/geo/geo-params';
import { ringAreaKm2 } from '../../src/domain/geo/geodesy';
import { verticesAt } from '../../src/ui/live-lookup';
import { PROJECT_FIELD_STRINGS } from '../../src/ui/settings/strings';
import { maxDeviationM, ringSelfCrosses, thinRing, type LonLat } from '../../manual/tools/thin';
import { liveCamera } from '../helpers';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  expectDrilledHoleShared,
  expectSampleFileClean,
  featureAtTime,
  featuresAtTime,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readSavedSample,
  topLevelIdsAtTime,
  timeDigest,
} from './sample';
import { jumpDay, jumpYear, saveAsFromMenu, stepYear, unlockEditing } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '11-vatican';
const SAVED_FILE = '11-vatican-after.gimoza';
const ITALY = 'italy';
const ROME = 'rome-province';
const VATICAN_NAME = 'バチカン市国';
const VATICAN_KIND = '国';
const BEFORE = 1928;
const AFTER = timePointYearMonthDay(1929, 6, 7);
/** ローマ県の終了年（定義の `to`。1934 年にはもう居ない）。 */
const ROME_ENDS = 1934;
/** 設定の画面で入れる値（最大ズーム倍率は入れられる上限、赤道長と扁平率は地球の楕円体 GRS80/WGS84）。 */
const SETTINGS = { zoomMax: '10000', equatorLengthKm: '40075.017', flattening: '0.0033528' } as const;

/** OpenStreetMap のバチカンの外周（256 点）と、録画で打つ間引いた輪。 */
const BOUNDARY = JSON.parse(
  readSourceText(join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'manual', 'samples', SAMPLE_ID, 'boundary.json')),
) as { readonly ring: LonLat[]; readonly relationId: number; readonly version: number };
/** 30 点まで。隣の点とは 20 m（上限の縮尺で 2〜3 画素）以上離す。 */
const CLICKS = thinRing(BOUNDARY.ring, { maxPoints: 30, minSpacingM: 20 });
/** 地図の中央に置く地点（バチカンの中心付近）と、穴あけで押すローマ県内の地点（バチカンの西 1 km ほど）。 */
const VATICAN_CENTER = { lon: 12.452, lat: 41.9037 } as const;
const ROME_OUTSIDE_VATICAN = { lon: 12.437, lat: 41.9037 } as const;
/** 測る両端（間引いた輪のいちばん西の点と、いちばん東の点）。 */
const WEST = CLICKS.points.reduce((a, b) => (b[0] < a[0] ? b : a));
const EAST = CLICKS.points.reduce((a, b) => (b[0] > a[0] ? b : a));

/** 地球の上の面積（km²）。アプリの面積の欄と同じ関数（`ringAreaKm2`。B325 から惑星の上で測る）で、設定の楕円体で測る。 */
function groundAreaKm2(ring: readonly LonLat[]): number {
  const geo = createGeoParams(Number(SETTINGS.equatorLengthKm), Number(SETTINGS.flattening));
  return ringAreaKm2(
    ring.map((p) => ({ lon: p[0], lat: p[1] })),
    geo,
  );
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    expect(CLICKS.points.length, '打つ点の数').toBeLessThanOrEqual(30);
    expect(ringSelfCrosses(CLICKS.points), '間引いた輪が自分と交わらない').toBe(false);
    await openSample(page, files, { sampleId: SAMPLE_ID, year: BEFORE, frame: asFeatureId(ITALY) });
    // 縮尺は変えずに（既定の上限で止まっている）、バチカンを地図の真ん中へ。
    await frameMapAt(page, VATICAN_CENTER, (await liveCamera(page)).zoom);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');

    // 1. 1928 年のローマ県（イタリア王国の下）。
    ctx.mark(`${whenText(BEFORE)}の姿`);
    await ctx.pause(1500);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(500);

    // 2. ツール → 設定で、最大ズーム倍率と、地球の赤道長・扁平率を入れて保存する。
    await ctx.click(page.getByTestId('menu-tools'), { label: 'ツール → 設定' });
    await ctx.click(page.locator('[data-command="tools.settings"]'));
    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog).toBeVisible();
    await ctx.pause(800);
    await ctx.type(dialog.getByLabel(PROJECT_FIELD_STRINGS.zoomMax, { exact: true }), SETTINGS.zoomMax, { label: '最大ズーム倍率に 10000' });
    await ctx.type(dialog.getByLabel(PROJECT_FIELD_STRINGS.equatorLengthKm, { exact: true }), SETTINGS.equatorLengthKm, { label: '赤道長に地球の値' });
    await ctx.type(dialog.getByLabel(PROJECT_FIELD_STRINGS.flattening, { exact: true }), SETTINGS.flattening, { label: '扁平率に地球の値' });
    await ctx.pause(600);
    await ctx.click(page.getByTestId('settings-save'), { label: '設定を保存' });
    await expect(dialog).toHaveCount(0);
    await ctx.pause(800);

    // 3. 1929 年へ。バチカンの上でホイールを回し、拡大の上限まで寄る（ポインタの下の所は動かない）。
    await jumpDay(ctx, AFTER, { label: `${whenText(AFTER)}へ` });
    await ctx.pause(1000);
    await ctx.glide(await ctx.mapPoint(VATICAN_CENTER), { label: 'バチカンの上で拡大の上限まで寄る' });
    const layer = page.getByTestId('map-input-layer');
    for (let turn = 0; ; turn += 1) {
      if (turn >= 80) throw new Error('80 回回しても拡大の上限に届かない');
      const before = await layer.getAttribute('data-zoom');
      await page.mouse.wheel(0, -240);
      await ctx.pause(180);
      if ((await layer.getAttribute('data-zoom')) === before) break;
    }
    await ctx.pause(1500);

    // 4. 穴あけ: ローマ県を押して選び、境の点を順に打って確定する。
    await ctx.click(page.getByTestId('tool-edit.drill'), { label: '穴あけの道具' });
    await ctx.click(await ctx.mapPoint(ROME_OUTSIDE_VATICAN), { label: 'ローマ県を選ぶ' });
    await expect(page.getByTestId('option-bar-stage')).toHaveText('手順 2/3');
    await ctx.pause(600);
    for (const [i, p] of CLICKS.points.entries()) {
      await ctx.click(await ctx.mapPoint({ lon: p[0], lat: p[1] }), i === 0 ? { label: '境の点を順に打つ', ms: 300 } : { ms: 250 });
    }
    await ctx.pause(800);
    await ctx.click(page.getByTestId('drill-confirm'), { label: '穴あけを確定' });
    await expect(page.getByTestId('add-property-form')).toBeVisible();
    await ctx.type(page.getByTestId('add-name'), VATICAN_NAME, { label: '名前にバチカン市国' });
    await ctx.type(page.getByTestId('add-kind-label'), VATICAN_KIND, { label: '種別に国' });
    await ctx.click(page.getByTestId('add-save'), { label: '保存' });
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    await ctx.pause(1200);

    // 5. バチカン市国を選び、所属を最上位にする（穴あけの新しい地物は、元の面の上位領域イタリア王国を受け継ぐ）。
    await ctx.click(page.getByTestId('tool-edit.select'), { label: '選択の道具' });
    await ctx.click(await ctx.mapPoint(VATICAN_CENTER), { label: '地図でバチカン市国を選ぶ' });
    const vaticanId = (await active.textContent())?.trim() ?? '';
    expect(vaticanId, 'バチカン市国を選んだ').not.toBe('');
    expect(vaticanId).not.toBe(ROME);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '選んだ地物の欄を巻く' });
    await expect(page.getByTestId('parent-value')).toHaveText('イタリア王国');
    await ctx.pause(800);
    await ctx.click(page.getByTestId('parent-clear'), { label: '最上位へ' });
    const options = page.getByTestId('reparent-options-dialog');
    await expect(options).toBeVisible();
    await expect(page.getByTestId('reparent-parent-none')).toBeChecked();
    await ctx.pause(2500);
    await ctx.click(page.getByTestId('reparent-options-confirm'), { label: '所属を変更' });
    await expect(options).toHaveCount(0);
    await ctx.pause(800);

    // 6. 面積を見せる（地球の上の値。B325 から、アプリの面積の欄は惑星の上で測る）。
    await ctx.click(page.getByTestId('tool-edit.select'));
    await ctx.click(await ctx.mapPoint(VATICAN_CENTER), { label: '面積を見せる' });
    await expect(active).toHaveText(vaticanId);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody);
    await expect(page.getByTestId('parent-value')).toHaveText('最上位');
    await ctx.scrollUntilVisible(page.getByTestId('area-row'), panelBody);
    await expect(page.getByTestId('area-value')).toContainText('km²');
    await ctx.pause(2500);
    await ctx.press('Escape');

    // 7. 測る: 西の端と東の端を押して、大円距離を見せる。
    await ctx.click(page.getByTestId('survey-toggle'), { label: '測量' });
    await ctx.click(await ctx.mapPoint({ lon: WEST[0], lat: WEST[1] }), { label: '西の端を押す' });
    await ctx.click(await ctx.mapPoint({ lon: EAST[0], lat: EAST[1] }), { label: '東の端を押す' });
    await expect(page.getByTestId('survey-gc-distance')).toBeVisible();
    await ctx.pause(3500);
    await ctx.click(page.getByTestId('option-bar-commit-finish'), { label: '測量を終了' });
    await ctx.pause(800);

    // 8. 1933 年へ跳び、1934 年へ進む。ローマ県は 1934 年に終わるが、穴あけでできたバチカン市国は続く。
    await jumpYear(ctx, ROME_ENDS - 1, { label: `${whenText(ROME_ENDS - 1)}へ` });
    await ctx.pause(2000);
    await stepYear(ctx, 1, ROME_ENDS, { label: `${whenText(ROME_ENDS)}へ` });
    await ctx.pause(3000);

    // 9. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(ROME_ENDS));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 地物は 3 つ。バチカン市国は 1929 年から終わりなしで最上位。
    expect(saved.histories).toHaveLength(3);
    const vatican = featuresAtTime(saved, AFTER).find((f) => f.attributes.name === VATICAN_NAME);
    expect(vatican, 'バチカン市国').toBeDefined();
    // データ整合性チェックの食い違い 0 ほか（形の検査は、同じ座標に別の頂点があっても落とす）。
    expectSampleFileClean(report);
    expect(vatican!.kindLabel).toBe(VATICAN_KIND);
    expect(anchorSpans(saved, String(vatican!.id))).toEqual([[whenText(AFTER), null]]);
    expect(featuresAtTime(saved, timePointYearMonthDay(1929, 6, 6)).map(({ id }) => id)).not.toContain(vatican!.id);
    expect(topLevelIdsAtTime(saved, AFTER)).toEqual([ITALY, String(vatican!.id)].sort());
    // ローマ県の錨は 1928〜1928 年（穴なし）と 1929〜1933 年（穴あり。1934 年に終わる。定義の `to`）。穴あけでできた
    // バチカン市国は、ローマ県の終了年を引き継がない。
    expect(anchorSpans(saved, ROME)).toEqual([
      [BEFORE, whenText(AFTER)],
      [whenText(AFTER), ROME_ENDS],
    ]);
    // 1929 年と 1933 年: ローマ県の穴は、バチカン市国の外周と同じ頂点の輪（穴あけは穴の縁を共有頂点にする）。
    for (const year of [AFTER, ROME_ENDS - 1]) {
      expect(expectDrilledHoleShared(saved, year, ROME, String(vatican!.id)), `${whenText(year)}の穴の頂点`).toBe(CLICKS.points.length);
    }
    // 1934 年: ローマ県は終わる。イタリア王国の記録は続くが、下位領域が無いので存在せず、最上位のバチカン市国だけが表示される。
    expect(anchorSpans(saved, ITALY)).toEqual([[BEFORE, null]]);
    expect(featuresAtTime(saved, ROME_ENDS).map((f) => String(f.id)), `${whenText(ROME_ENDS)}に居る地物`).toEqual([String(vatican!.id)]);
    expect(topLevelIdsAtTime(saved, ROME_ENDS)).toEqual([String(vatican!.id)]);
    if (vatican!.kind !== FEATURE_KIND.Leaf) throw new Error('バチカン市国が面ではない');
    const outer = vatican!.shape.rings.filter((r) => r.kind === RING_KIND.Territory);
    const coordinatesAt = (year: When, ids: readonly VertexId[]): LonLat[] => {
      const store = verticesAt(saved, toTimePoint(year)).byId;
      return ids.map((id): LonLat => {
        const c = store.get(id)?.coordinate;
        if (c === undefined) throw new Error(`${whenText(year)}に頂点 ${String(id)} が無い`);
        return [c.lon, c.lat];
      });
    };
    const drawn = coordinatesAt(AFTER, outer[0]!.vertexIds);
    // 1934 年のバチカン市国は 1929 年と同じ地物・同じ形。
    expect(featureAtTime(saved, ROME_ENDS, String(vatican!.id)), `${whenText(ROME_ENDS)}のバチカン市国`).toEqual(vatican);
    expect(coordinatesAt(ROME_ENDS, outer[0]!.vertexIds), `${whenText(ROME_ENDS)}のバチカン市国の頂点の位置`).toEqual(drawn);
    // 設定の 3 つの値。
    expect(saved.uiSettings.project).toMatchObject({
      zoomMax: Number(SETTINGS.zoomMax),
      equatorLengthKm: Number(SETTINGS.equatorLengthKm),
      flattening: Number(SETTINGS.flattening),
    });
    // 1928 年は始まりのファイルと同じ。
    expect(timeDigest(saved, BEFORE), `${whenText(BEFORE)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, BEFORE));
    // 打った境と OpenStreetMap の境のずれ（ページに書く数）。
    const deviation = Math.max(maxDeviationM(BOUNDARY.ring, drawn, true), maxDeviationM(drawn, BOUNDARY.ring, true));
    expect(deviation, '打った境と OpenStreetMap の境のずれ（m）').toBeLessThan(60);
    // 面積の欄の値（地球の上）は、本当のバチカン市国（約 0.49 km²）に近い。
    expect(groundAreaKm2(drawn), '打った境の地球の上の面積（km²）').toBeGreaterThan(0.47);
    expect(groundAreaKm2(drawn)).toBeLessThan(0.51);
    console.log(
      `[11-vatican] 打った点 ${String(drawn.length)}（OpenStreetMap の関係 ${String(BOUNDARY.relationId)} 版 ${String(BOUNDARY.version)} の ${String(BOUNDARY.ring.length)} 点から間引き。間引きのずれ ${CLICKS.maxDeviationM.toFixed(1)} m）、` +
        `打った境と OpenStreetMap の境のずれの最大 ${deviation.toFixed(1)} m、` +
        `地球の上の面積 ${groundAreaKm2(drawn).toFixed(3)} km²（OpenStreetMap の輪は ${groundAreaKm2(BOUNDARY.ring).toFixed(3)} km²）`,
    );
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
