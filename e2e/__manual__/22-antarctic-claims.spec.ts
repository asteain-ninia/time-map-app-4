// マニュアルの見本 22「南極の重なる領有の主張（1939 年・1940 年・1946 年・1961 年）」の録画（手本は
// `14-poland-partitions.spec.ts`）。
//
// 録り直しは 2 行（`manual/samples/22-antarctic-claims/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/22-antarctic-claims.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/22-antarctic-claims.webm` と動画の記録 `22-antarctic-claims.json`、前後のファイル
// `manual/out/22-antarctic-claims.gimoza` と `22-antarctic-claims-after.gimoza`。サイトは続けて `npm run manual:site`。
//
// 係争地の書き方の型のうち、この見本が見せるのは 1 つ: 主張の範囲は重なるが面は重なれないので、範囲の全体を
// 主張する国の組み合わせごとの区画に分け、全体を上位領域にする。主張が増えた年に区画を分割する。
//
// 筋書き（`manual/samples/22-antarctic-claims/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って開き、1939 年を表示する。地図は世界の全体、鍵は閉じたまま。
//   録画: 深さ 0 で全体を選ぶ → 深さ 1 で 7 つの区画 → 主張の無い区画と英国の区画の種別・作業メモ → 鍵を開け、
//         南極半島の側へ寄る → 1940 年に 2 回、1946 年に 2 回、極まで分割し、新しい区画に種別と作業メモ → 1961 年に
//         全体の作業メモへ条約の文 → チリの主張を含む種別を強調 → 年を見比べる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、年ごとの区画の経度・種別・作業メモ・上位領域を確かめる。
//
// 分断線は、南緯 60 度の北の点と、地図の下の端（南緯 90 度）より外の点の 2 つで引く。どちらも面の外なので、区画は
// 経線に沿って極まで分かれる。同じ操作は `src/ui/manual-antarctic.test.tsx` が jsdom で通している。
// 分割の点には吸着が無いので、境の経度は押した画素の分だけ出典の値からずれる（検査が実測の値を標準出力に書く）。

import { expect, test } from '@playwright/test';

import { FEATURE_KIND } from '../../src/domain/feature';
import { asFeatureId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { verticesAt } from '../../src/ui/live-lookup';
import type { WorldPos } from '../helpers';
import { pickTool, propertyField, revealInLedger, splitFace, type NewFeatureValue } from './edit-steps';
import { appendToMemo, closeDisplayMenu, openDisplayMenu, raiseDepthToOne, showMemo, toggleKindLabel } from './memo-display';
import { recordScenario, type ScenarioContext } from './recorder';
import {
  anchorSpans,
  childIdsAtTime,
  expectSampleFileClean,
  featureAtTime,
  featuresAtTime,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  timeDigest,
} from './sample';
import { jumpDay, moveMapTo, saveAsFromMenu, unlockEditing } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '22-antarctic-claims';
const SAVED_FILE = '22-antarctic-claims-after.gimoza';
/** `sample.json` の地物。 */
const REGION = asFeatureId('antarctic-region');
const REGION_NAME = '南緯 60 度より南の地域';
const UNCLAIMED = asFeatureId('unclaimed');
const BRITAIN = asFeatureId('britain');
const Y1940 = 1940;
const Y1946 = 1946;
const START = timePointYearMonthDay(1939, 1, 14);
const CHILE = timePointYearMonthDay(1940, 11, 6);
const ARGENTINA = timePointYearMonthDay(1946, 9, 2);
const TREATY = timePointYearMonthDay(1961, 6, 23);
const CUT_DATES = { [Y1940]: CHILE, [Y1946]: ARGENTINA } as const;
/** 1961 年に、全体の作業メモの末尾へ書き足す文。 */
const TREATY_ADDITION =
  '1961-06-23 に南極条約が発効し、主張は凍結された（新しい主張と、主張を広げることを認めない。今ある主張を認めることも否むこともしない）。';
/** 分割のときに地図を寄せる真ん中と、横に入れる経度の幅。 */
const PENINSULA = { lon: -57, lat: -72 } as const;
const PENINSULA_SPAN_LON = 110;
/** 区画を押す緯度と、分断線の 2 点の緯度（南緯 60 度の北と、地図の下の端の外）。 */
const PICK_LAT = -75;
const CUT_LATS = [-56, -93] as const;
/** 境の経度のずれとして許す幅（度。押した位置が 1 画素ほどずれる）。 */
const LON_TOLERANCE = 0.25;

interface Cut {
  /** 分断線の経度。 */
  readonly lon: number;
  /** 元の区画として残る側と、新しい区画の側の経度（押す所）。 */
  readonly keepLon: number;
  readonly newLon: number;
  readonly value: NewFeatureValue;
  readonly memo: string;
  /** できあがる新しい区画の西の端と東の端。 */
  readonly extent: readonly [number, number];
}
const CUTS: Readonly<Record<typeof Y1940 | typeof Y1946, readonly Cut[]>> = {
  [Y1940]: [
    {
      lon: -90,
      keepLon: -94,
      newLon: -85,
      value: { name: 'チリが主張する区画', kind: 'チリの主張' },
      memo: 'チリの主張: 西経 53 度から 90 度（1940-11-06 の布告 1747）。',
      extent: [-90, -80],
    },
    {
      lon: -53,
      keepLon: -40,
      newLon: -66,
      value: { name: '英国とチリが主張する区画', kind: '英国・チリの主張' },
      memo: '英国（西経 20 度から 80 度）と、チリ（西経 53 度から 90 度。1940-11-06 の布告 1747）の主張が重なる。',
      extent: [-80, -53],
    },
  ],
  [Y1946]: [
    {
      lon: -74,
      keepLon: -77,
      newLon: -63,
      value: { name: '英国・チリ・アルゼンチンが主張する区画', kind: '英国・チリ・アルゼンチンの主張' },
      memo: '英国（西経 20 度から 80 度）・チリ（西経 53 度から 90 度）・アルゼンチン（西経 25 度から 74 度。1946-09-02 の地図規定の法令 8944）の主張が重なる。',
      extent: [-74, -53],
    },
    {
      lon: -25,
      keepLon: -22.5,
      newLon: -40,
      value: { name: '英国とアルゼンチンが主張する区画', kind: '英国・アルゼンチンの主張' },
      memo: '英国（西経 20 度から 80 度）と、アルゼンチン（西経 25 度から 74 度。1946-09-02 の地図規定の法令 8944）の主張が重なる。',
      extent: [-53, -25],
    },
  ],
};
/** チリの主張を含む種別。 */
const CHILE_KINDS = [CUTS[Y1940][0]!, CUTS[Y1940][1]!, CUTS[Y1946][0]!].map((c) => c.value.kind);

const at = (lon: number): WorldPos => ({ lon, lat: PICK_LAT });

/** 分割を 1 回して、新しい区画の作業メモを入れ、その年の錨に保存する。 */
async function cutZone(ctx: ScenarioContext, year: When, cut: Cut): Promise<void> {
  const { page } = ctx;
  const active = page.getByTestId('app-active-feature');
  await splitFace(ctx, {
    pick: at(cut.keepLon),
    points: CUT_LATS.map((lat) => ({ lon: cut.lon, lat })),
    keep: { contains: at(cut.keepLon) },
    value: cut.value,
  });
  await ctx.pause(1000);
  await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
  await ctx.press('Escape');
  await expect(active).toHaveText('');
  await ctx.click(await ctx.mapPoint(at(cut.newLon)), { label: `地図で${cut.value.name}を選ぶ` });
  await expect(propertyField(ctx, 'name')).toHaveValue(cut.value.name);
  await appendToMemo(ctx, cut.memo, { label: `${cut.value.name}の作業メモを打つ`, delayMs: 30 });
  await ctx.pause(500);
  const save = page.getByTestId('save-button');
  await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(year)));
  await ctx.click(save, { label: '作業メモを保存' });
  await expect(save).toBeDisabled();
  await ctx.pause(800);
  await ctx.press('Escape');
  await expect(active).toHaveText('');
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    // 分割が 4 回あるので、録画の project の上限（5 分）を広げる。
    test.setTimeout(900_000);
    await openSample(page, files, { sampleId: SAMPLE_ID, year: START });
    // 一覧は 3 行ほどでよい。「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 190);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const nameField = propertyField(ctx, 'name');
    const kindField = propertyField(ctx, 'kindLabel');
    const save = page.getByTestId('save-button');

    // 1. 1939 年の姿。深さ 0 では、南緯 60 度より南の全体が 1 つの範囲に見える。
    ctx.mark(`${whenText(START)}の姿`);
    await ctx.pause(1500);
    await ctx.click(await ctx.mapPoint(at(-115)), { label: '地図で範囲の全体を選ぶ' });
    await expect(active).toHaveText(REGION);
    await expect(nameField).toHaveValue(REGION_NAME);
    await ctx.pause(2000);
    await ctx.press('Escape');
    await expect(active).toHaveText('');

    // 2. 深さを 1 にして、7 つの区画に分けて見せる。主張の無い区画と、英国の区画を選ぶ。
    await raiseDepthToOne(ctx);
    await ctx.pause(2000);
    await ctx.click(await ctx.mapPoint(at(-115)), { label: '地図で主張の無い区画を選ぶ' });
    await expect(active).toHaveText(UNCLAIMED);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(kindField).toHaveValue('主張なし');
    await ctx.pause(2000);
    await ctx.click(await ctx.mapPoint(at(-50)), { label: '地図で英国の区画を選ぶ' });
    await expect(active).toHaveText(BRITAIN);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(kindField).toHaveValue('英国の主張');
    await ctx.pause(1200);
    await showMemo(ctx, { label: '作業メモを開く' });
    await expect(page.getByTestId('detail-doc-text')).toContainText('西経 20 度から 80 度');
    await ctx.pause(3000);
    await ctx.press('Escape');
    await expect(active).toHaveText('');

    // 3. 鍵を開け、南極半島の側へ寄る。
    await unlockEditing(ctx, { label: '鍵を開ける' });
    const map = (await page.getByTestId('map-input-layer').boundingBox())!;
    await moveMapTo(ctx, PENINSULA, map.width / PENINSULA_SPAN_LON, '南極半島の側へ寄る');

    // 4. 1940 年と 1946 年に、増えた主張の範囲の縁の経線で区画を分割する。
    for (const year of [Y1940, Y1946] as const) {
      await jumpDay(ctx, CUT_DATES[year], { label: `${whenText(CUT_DATES[year])}へ` });
      await ctx.pause(800);
      for (const cut of CUTS[year]) await cutZone(ctx, CUT_DATES[year], cut);
      await ctx.pause(1500);
    }

    // 5. 1961 年: 一覧で範囲の全体（上位領域）を選び、条約の文を 1 回だけ書き足す。選ぶと地図が全体に寄る。
    await jumpDay(ctx, TREATY, { label: `${whenText(TREATY)}へ` });
    await revealInLedger(ctx, REGION);
    await ctx.click(page.getByTestId(`feature-list-item-${REGION}`), { label: '一覧で範囲の全体を選ぶ' });
    await expect(active).toHaveText(REGION);
    await appendToMemo(ctx, TREATY_ADDITION, { label: '全体の作業メモに書き足す', delayMs: 30 });
    await ctx.pause(600);
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(TREATY)));
    await ctx.click(save, { label: '1961年6月23日に錨を作成して保存' });
    await expect(save).toBeDisabled();
    await ctx.pause(1200);
    // 選んだ地物は表示の条件から外れても描かれるので、見え方を変える前に選びを外す。
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');

    // 6. ［表示 ▾］で、チリの主張を含む 3 つの種別を強調し、1 か国の主張の範囲を見せて戻す。
    await openDisplayMenu(ctx, { label: '表示を開く' });
    for (const [i, kind] of CHILE_KINDS.entries()) {
      await toggleKindLabel(ctx, kind, 'emphasize', true, i === 0 ? { label: 'チリの主張を含む種別を強調する' } : undefined);
    }
    await ctx.pause(3500);
    for (const [i, kind] of CHILE_KINDS.entries()) {
      await toggleKindLabel(ctx, kind, 'emphasize', false, i === 0 ? { label: '強調を戻す' } : undefined);
    }
    await closeDisplayMenu(ctx);
    await ctx.pause(600);

    // 7. 区画が増えていく年を見比べる。
    for (const year of [START, CHILE, ARGENTINA]) {
      await jumpDay(ctx, year, { label: `${whenText(year)}を見る` });
      await ctx.pause(2200);
    }

    // 8. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(ARGENTINA));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    expectSampleFileClean(report);
    // 1939 年は始まりのファイルと同じ。
    expect(timeDigest(saved, START), `${whenText(START)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, START));
    // 年ごとの面の数。どの区画も「南緯 60 度より南の地域」の下にある。
    for (const [year, count] of [[START, 7], [CHILE, 9], [ARGENTINA, 11], [TREATY, 11]] as const) {
      const leaves = featuresAtTime(saved, year).filter((f) => f.kind === FEATURE_KIND.Leaf).map((f) => String(f.id)).sort();
      expect(leaves, `${whenText(year)}の区画の数`).toHaveLength(count);
      expect(childIdsAtTime(saved, year, REGION), `${whenText(year)}の下位領域`).toEqual(leaves);
    }
    expect(featuresAtTime(saved, timePointYearMonthDay(1939, 1, 13))).toHaveLength(0);
    for (const history of pristine.histories) expect(anchorSpans(pristine, String(history.featureId))).toEqual([[whenText(START), null]]);
    // 分割の前日には新しい区画はまだ存在しない。
    for (const [beforeDate, count] of [[timePointYearMonthDay(1940, 11, 5), 7], [timePointYearMonthDay(1946, 9, 1), 9]] as const) {
      expect(featuresAtTime(saved, beforeDate).filter((f) => f.kind === FEATURE_KIND.Leaf)).toHaveLength(count);
    }
    const measured: string[] = [];
    const expectExtent = (year: When, name: string, extent: readonly [number, number]): void => {
      const got = extentOf(saved, year, name);
      measured.push(`${whenText(year)} ${name} ${got.map((x) => x.toFixed(2)).join('〜')}`);
      for (const i of [0, 1] as const) expect(Math.abs(got[i] - extent[i]), `${name}の端 ${String(extent[i])} 度`).toBeLessThan(LON_TOLERANCE);
    };
    for (const year of [Y1940, Y1946] as const) {
      for (const cut of CUTS[year]) {
        const at = CUT_DATES[year];
        const zone = featuresAtTime(saved, at).find((f) => f.attributes.name === cut.value.name);
        if (zone === undefined) throw new Error(`${whenText(at)}に ${cut.value.name} が無い`);
        expect([zone.kindLabel, zone.detailDocument]).toEqual([cut.value.kind, cut.memo]);
        expect(anchorSpans(saved, String(zone.id))[0]?.[0], `${cut.value.name}の始まり`).toBe(whenText(at));
        expectExtent(at, cut.value.name, cut.extent);
      }
    }
    // 元の区画は、主張する国の組み合わせが変わらない側に残る。
    expectExtent(ARGENTINA, 'どの国も主張していない区画', [-150, -90]);
    expectExtent(ARGENTINA, '英国とチリが主張する区画', [-80, -74]);
    expectExtent(ARGENTINA, '英国が主張する区画', [-25, -20]);
    // 条約の文は、全体の 1961 年の錨にだけある。
    expect(anchorSpans(saved, REGION).map(([s]) => s)).toContain(whenText(TREATY));
    const memo = featureAtTime(pristine, START, REGION).detailDocument ?? '';
    expect(featureAtTime(saved, ARGENTINA, REGION).detailDocument).toBe(memo);
    expect(featureAtTime(saved, timePointYearMonthDay(1961, 6, 22), REGION).detailDocument).toBe(memo);
    expect(featureAtTime(saved, TREATY, REGION).detailDocument).toBe(memo + TREATY_ADDITION);
    console.log(`[22-antarctic-claims] 区画の西の端と東の端（度）: ${measured.join('、')}`);
  },
  // 通った回だけ、前後のファイルを manual/out/22-antarctic-claims.gimoza と 22-antarctic-claims-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});

/** その年の、その名前の面の西の端と東の端（経度。180 度をまたぐ面には使わない）。 */
function extentOf(project: DomainProject, year: When, name: string): readonly [number, number] {
  const f = featuresAtTime(project, year).find((x) => x.attributes.name === name);
  if (f?.kind !== FEATURE_KIND.Leaf) throw new Error(`${whenText(year)}に面 ${name} が無い`);
  const { byId } = verticesAt(project, toTimePoint(year));
  const lons = f.shape.rings.flatMap((r) => r.vertexIds.map((id) => byId.get(id)!.coordinate.lon));
  return [Math.min(...lons), Math.max(...lons)];
}
