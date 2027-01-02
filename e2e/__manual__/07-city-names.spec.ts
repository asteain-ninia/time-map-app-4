// マニュアルの見本 07「都市の名前の移り変わり（ビザンティオンとサンクトペテルブルク）」の録画
// （型は `01-czechoslovakia.spec.ts`）。
//
// 録り直しの手順と出力の置き場は `01-czechoslovakia.spec.ts` と同じ（名前だけが違う）。
//
// 筋書きは `manual/samples/07-city-names/scenario.md`。

import { expect } from '@playwright/test';

import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { asFeatureId, type FeatureId } from '../../src/domain/ids';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { propertyField } from './edit-steps';
import { recordScenario, type ScenarioContext } from './recorder';
import {
  expectSampleFileClean,
  featureAtTime,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  vertexDigest,
} from './sample';
import { jumpDay, jumpYear, saveAsFromMenu, unlockEditing } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '07-city-names';
const SAVED_FILE = '07-city-names-after.gimoza';
/** `sample.json` の地物の id。 */
const BYZANTION = asFeatureId('byzantion');
const PETERSBURG = asFeatureId('st-petersburg');
/** 始まりの年（ビザンティオンの建設。紀元前 667 年）。 */
const FIRST = -667;
/** 名前を書き換える順（年の早い順）。 */
const RENAMES: readonly { readonly year: When; readonly id: FeatureId; readonly name: string }[] = [
  { year: 330, id: BYZANTION, name: 'コンスタンティノープル' },
  { year: timePointYearMonthDay(1914, 8, 31), id: PETERSBURG, name: 'ペトログラード' },
  { year: timePointYearMonthDay(1924, 1, 26), id: PETERSBURG, name: 'レニングラード' },
  { year: timePointYearMonthDay(1930, 3, 28), id: BYZANTION, name: 'イスタンブール' },
  { year: timePointYearMonthDay(1991, 9, 6), id: PETERSBURG, name: 'サンクトペテルブルク' },
];
/** 最後に名前と歴史の錨を見せる年。 */
const REVIEW = 1950;
/** 保存した後の錨（始まりの年と名前）。 */
const EXPECTED_ANCHORS: Readonly<Record<string, readonly (readonly [When, string])[]>> = {
  [BYZANTION]: [
    [FIRST, 'ビザンティオン'],
    [330, 'コンスタンティノープル'],
    [timePointYearMonthDay(1930, 3, 28), 'イスタンブール'],
  ],
  [PETERSBURG]: [
    [1703, 'サンクトペテルブルク'],
    [timePointYearMonthDay(1914, 8, 31), 'ペトログラード'],
    [timePointYearMonthDay(1924, 1, 26), 'レニングラード'],
    [timePointYearMonthDay(1991, 9, 6), 'サンクトペテルブルク'],
  ],
};
/** 点の位置（Natural Earth の都市の点。地図で押す所）。 */
const AT: Readonly<Record<string, { readonly lon: number; readonly lat: number }>> = {
  [BYZANTION]: { lon: 28.974277, lat: 41.017602 },
  [PETERSBURG]: { lon: 30.314074, lat: 59.94096 },
};
/** 地図を表示する中心と縮尺（1 度あたりの画素）。2 つの都市が上下に収まる。 */
const VIEW_CENTER = { lon: 29.6, lat: 50.5 } as const;
const VIEW_ZOOM = 14;
/** 選択を解除するために押す、何もない場所（黒海の北の陸の上。どちらの点からも 5 度以上離れている）。 */
const EMPTY = { lon: 36, lat: 48 } as const;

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
    // 地図を `VIEW_CENTER` に寄せ、縮尺を `VIEW_ZOOM` ほどにする（ホイールで寄り、引いて真ん中へ）。
    await frameMapAt(page, VIEW_CENTER, VIEW_ZOOM);
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    // 一覧は 2 行が見えれば足りる。鍵を開けた後の「選んだ地物」の欄を広くして、歴史の錨の並びが収まるようにする。
    await setListHeight(page, 210);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const name = propertyField(ctx, 'name');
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
      if (typeof step.year === 'number') {
        await jumpYear(ctx, step.year, { label: `${String(step.year)} 年へ` });
      } else {
        await jumpDay(ctx, step.year, { label: `${whenText(step.year)}へ` });
      }
      await ctx.pause(800);
      await selectPoint(ctx, step.id, `${step.name}にする点を選ぶ`);
      await ctx.scrollUntilVisible(name, panelBody);
      await ctx.pause(600);
      await ctx.type(name, step.name, { label: `${step.name}と打つ` });
      await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(step.year)));
      await ctx.click(save, { label: `${whenText(step.year)}に錨を作成して保存` });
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
    // 保存の列が広くなって欄の中に収まらないので開かない）。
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
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(REVIEW));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    expectSampleFileClean(report);
    // 地物は 2 つのまま。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([BYZANTION, PETERSBURG].sort());
    for (const history of saved.histories) {
      const entries = history.series.entries;
      // 錨の始まりの年と名前。
      const got = entries.map((e) => {
        const f = e.anchor.snapshot.features.find((x) => x.id === history.featureId);
        return [e.start, f?.attributes.name] as const;
      });
      expect(got, `${String(history.featureId)} の錨`).toEqual(EXPECTED_ANCHORS[history.featureId]!.map(([at, name]) => [toTimePoint(at), name]));
      // どの錨にも終わりは無い（最後の錨は継続中）。
      expect(
        entries.map((e) => e.end),
        `${String(history.featureId)} の錨の終わり`,
      ).toEqual(entries.map(() => null));
    }
    // 改名の前日には旧名が残る。新しい日には新しい名が出る。
    for (const [id, before, at, oldName, newName] of [
      [PETERSBURG, timePointYearMonthDay(1914, 8, 30), timePointYearMonthDay(1914, 8, 31), 'サンクトペテルブルク', 'ペトログラード'],
      [PETERSBURG, timePointYearMonthDay(1924, 1, 25), timePointYearMonthDay(1924, 1, 26), 'ペトログラード', 'レニングラード'],
      [BYZANTION, timePointYearMonthDay(1930, 3, 27), timePointYearMonthDay(1930, 3, 28), 'コンスタンティノープル', 'イスタンブール'],
      [PETERSBURG, timePointYearMonthDay(1991, 9, 5), timePointYearMonthDay(1991, 9, 6), 'レニングラード', 'サンクトペテルブルク'],
    ] as const) {
      expect(featureAtTime(saved, before, id).attributes.name).toBe(oldName);
      expect(featureAtTime(saved, at, id).attributes.name).toBe(newName);
      expect(vertexDigest(saved, before)).toBe(vertexDigest(pristine, before));
      expect(vertexDigest(saved, at)).toBe(vertexDigest(pristine, at));
    }
    // 点の位置は始まりのファイルと同じ。
    for (const year of [FIRST, 1703, REVIEW, 2000]) {
      expect(vertexDigest(saved, year), `${whenText(year)}の点の位置`).toBe(vertexDigest(pristine, year));
    }
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
