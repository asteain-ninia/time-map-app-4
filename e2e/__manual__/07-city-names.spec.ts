// マニュアルの見本 07「都市の名前の移り変わり（ビザンティオンとサンクトペテルブルク）」の録画
// （型は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/07-city-names/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/07-city-names.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/07-city-names.webm` と動画の記録 `07-city-names.json`、前後のファイル
// `manual/out/07-city-names.gimoza` と `07-city-names-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 筋書き（`manual/samples/07-city-names/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って一時の置き場で開き、紀元前 667 年を表示し、地図を 2 つの都市が
//         入る所に寄せる。時間軸の範囲（紀元前 700 年〜2000 年）は始まりのファイルの設定に入っていて、設定の画面で
//         広げる手順は要らない。
//   録画: 紀元前 667 年の姿 → 鍵を開ける → 年の早い順に、年へ移って点を選び、名前を書き換えて［N年に錨を作って
//         保存］（330 コンスタンティノープル → 1914 ペトログラード → 1924 レニングラード → 1930 イスタンブール
//         → 1991 サンクトペテルブルク）→ 1950 年で 2 つの点の名前と歴史の錨を見る → 選びを外す
//         → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、地物が 2 つのまま、錨の始まりの年と名前が筋書きのとおり、
//         どの錨にも終わりが無い、点の位置が始まりのファイルと同じ、データ整合性チェックの食い違いが 0。

import { expect, type Page } from '@playwright/test';

import { asFeatureId, type FeatureId } from '../../src/domain/ids';
import { timePointYear } from '../../src/domain/time/time-point';
import { verticesAt } from '../../src/ui/live-lookup';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { liveCamera, worldToClient } from '../helpers';
import { recordScenario, type ScenarioContext } from './recorder';
import { expectSampleFileClean, openSample, publishSampleFiles, readSavedSample, setListHeight } from './sample';
import { jumpYear, saveAsFromMenu, unlockEditing, yearText } from './steps';

import type { DomainProject } from '../../src/domain/persistence/index';

const SAMPLE_ID = '07-city-names';
const SAVED_FILE = '07-city-names-after.gimoza';
/** `sample.json` の地物の id。 */
const BYZANTION = asFeatureId('byzantion');
const PETERSBURG = asFeatureId('st-petersburg');
/** 始まりの年（ビザンティオンの建設。紀元前 667 年）。 */
const FIRST = -667;
/** 名前を書き換える順（年の早い順）。 */
const RENAMES: readonly { readonly year: number; readonly id: FeatureId; readonly name: string }[] = [
  { year: 330, id: BYZANTION, name: 'コンスタンティノープル' },
  { year: 1914, id: PETERSBURG, name: 'ペトログラード' },
  { year: 1924, id: PETERSBURG, name: 'レニングラード' },
  { year: 1930, id: BYZANTION, name: 'イスタンブール' },
  { year: 1991, id: PETERSBURG, name: 'サンクトペテルブルク' },
];
/** 最後に名前と歴史の錨を見せる年。 */
const REVIEW = 1950;
/** 保存した後の錨（始まりの年と名前）。 */
const EXPECTED_ANCHORS: Readonly<Record<string, readonly (readonly [number, string])[]>> = {
  [BYZANTION]: [
    [FIRST, 'ビザンティオン'],
    [330, 'コンスタンティノープル'],
    [1930, 'イスタンブール'],
  ],
  [PETERSBURG]: [
    [1703, 'サンクトペテルブルク'],
    [1914, 'ペトログラード'],
    [1924, 'レニングラード'],
    [1991, 'サンクトペテルブルク'],
  ],
};
/** 点の位置（Natural Earth の都市の点。地図で押す所）。 */
const AT: Readonly<Record<string, { readonly lon: number; readonly lat: number }>> = {
  [BYZANTION]: { lon: 28.974277, lat: 41.017602 },
  [PETERSBURG]: { lon: 30.314074, lat: 59.94096 },
};
/** 地図を寄せる真ん中と縮尺（1 度あたりの画素）。2 つの都市が上下に収まる。 */
const VIEW_CENTER = { lon: 29.6, lat: 50.5 } as const;
const VIEW_ZOOM = 14;
/** 選びを外すために押す、何も無い所（黒海の北の陸の上。どちらの点からも 5 度以上離れている）。 */
const EMPTY = { lon: 36, lat: 48 } as const;

/** 準備（録画の外）: 地図を `VIEW_CENTER` に寄せ、縮尺を `VIEW_ZOOM` ほどにする（ホイールで寄り、引いて真ん中へ）。 */
async function frameCities(page: Page): Promise<void> {
  for (let i = 0; i < 60 && (await liveCamera(page)).zoom < VIEW_ZOOM; i += 1) {
    const at = await worldToClient(page, VIEW_CENTER);
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(60);
  }
  const map = (await page.getByTestId('map-input-layer').boundingBox())!;
  const from = await worldToClient(page, VIEW_CENTER);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(map.x + map.width / 2, map.y + map.height / 2, { steps: 12 });
  await page.mouse.up();
  const cam = await liveCamera(page);
  expect(cam.zoom, '縮尺').toBeGreaterThanOrEqual(VIEW_ZOOM);
  expect(Math.abs(cam.centerLat - VIEW_CENTER.lat), '真ん中の緯度').toBeLessThan(1);
  expect(Math.abs(cam.centerLon - VIEW_CENTER.lon), '真ん中の経度').toBeLessThan(1);
}

/** その年の頂点の座標だけの要約（点の位置が変わっていないかを比べる）。 */
function vertexDigest(project: DomainProject, year: number): string {
  return JSON.stringify(
    [...verticesAt(project, timePointYear(year)).byId.values()]
      .map((v) => [String(v.id), v.coordinate.lon, v.coordinate.lat] as const)
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
}

/** 地図で点を押して選ぶ（もう選んであれば押さない）。 */
async function selectPoint(ctx: ScenarioContext, id: FeatureId, label: string): Promise<void> {
  const active = ctx.page.getByTestId('app-active-feature');
  if ((await active.textContent()) === id) return;
  await ctx.click(await ctx.mapPoint(AT[id]!), { label });
  await expect(active).toHaveText(id);
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: FIRST });
    await frameCities(page);
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    // 一覧は 2 行が見えれば足りる。鍵を開けた後の「選んだ地物」の欄を広くして、歴史の錨の並びが収まるようにする。
    await setListHeight(page, 210);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true });
    const save = page.getByTestId('save-button');

    // 1. 紀元前 667 年の姿。ビザンティオンの点だけがある（サンクトペテルブルクは 1703 年から）。
    ctx.mark('紀元前 667 年の姿');
    await expect(row(BYZANTION)).toBeVisible();
    await expect(row(PETERSBURG)).toHaveCount(0);
    await ctx.pause(2500);

    // 2. 鍵を開ける。
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);

    // 3. 年の早い順に、年へ移って点を選び、名前を書き換えて［N年に錨を作って保存］。
    for (const step of RENAMES) {
      await jumpYear(ctx, step.year, { label: `${String(step.year)} 年へ` });
      await ctx.pause(800);
      await selectPoint(ctx, step.id, `${step.name}にする点を選ぶ`);
      await ctx.scrollUntilVisible(name, panelBody);
      await ctx.pause(600);
      await ctx.type(name, step.name, { label: `${step.name}と打つ` });
      await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(yearText(step.year)));
      await ctx.click(save, { label: `${String(step.year)}年に錨を作って保存` });
      await expect(save).toBeDisabled();
      await expect(name).toHaveValue(step.name);
      await ctx.pause(1200);
    }

    // 4. 1950 年へ。2 つの点の名前（イスタンブール・レニングラード）と、選んだ点の歴史の錨を見せる。
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await jumpYear(ctx, REVIEW, { label: `${String(REVIEW)} 年へ` });
    await ctx.pause(2000);
    // 選んだ点の歴史の錨は、時間軸の上に印と名前で並ぶ（右の欄の「歴史の錨」は、1950 年のように錨の無い年では
    // 保存の列が広くなって欄の中に収まらないので開かない。2026-12-10 の試し録りで確かめた）。
    for (const id of [BYZANTION, PETERSBURG]) {
      await selectPoint(ctx, id, `${id === BYZANTION ? 'イスタンブール' : 'レニングラード'}の点を選ぶ`);
      await expect(page.getByTestId('anchor-section-summary')).toHaveText(
        `${PROPERTY_STRINGS.anchorSectionTitle} ${PROPERTY_STRINGS.anchorCount(EXPECTED_ANCHORS[id]!.length)}`,
      );
      await ctx.pause(3000);
    }

    // 5. 地図の何も無い所を押して選びを外し、保存する（ファイル → 名前を付けて保存）。
    await ctx.click(await ctx.mapPoint(EMPTY), { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(yearText(REVIEW));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査）。
    expectSampleFileClean(report);
    // 地物は 2 つのまま。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([BYZANTION, PETERSBURG].sort());
    for (const history of saved.histories) {
      const entries = history.series.entries;
      // 錨の始まりの年と名前。
      const got = entries.map((e) => {
        const f = e.anchor.snapshot.features.find((x) => x.id === history.featureId);
        return [e.start.year, f?.attributes.name] as const;
      });
      expect(got, `${String(history.featureId)} の錨`).toEqual(EXPECTED_ANCHORS[history.featureId]);
      // どの錨にも終わりは無い（最後の錨は継続中）。
      expect(
        entries.map((e) => e.end),
        `${String(history.featureId)} の錨の終わり`,
      ).toEqual(entries.map(() => null));
    }
    // 点の位置は始まりのファイルと同じ。
    for (const year of [FIRST, 1703, REVIEW, 2000]) {
      expect(vertexDigest(saved, year), `${yearText(year)}の点の位置`).toBe(vertexDigest(pristine, year));
    }
  },
  // 通った回だけ、前後のファイルを manual/out/07-city-names.gimoza と 07-city-names-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
