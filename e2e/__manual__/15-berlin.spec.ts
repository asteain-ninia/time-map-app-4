// マニュアルの見本 15「西ベルリンとドイツの再統一（1949〜1990 年）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/15-berlin/sample.json`・`clicks.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/15-berlin.spec.ts
// 出力は `manual/dist/videos/15-berlin.webm` と動画の記録 `15-berlin.json`、前後のファイル `manual/out/15-berlin.gimoza`
// と `15-berlin-after.gimoza`。サイトは続けて `npm run manual:site`。
// 検査は、打った西ベルリンの外周と元の外周（129 点）・壁の線のずれと、地球の上の面積を標準出力に書く（見本のページに書く数）。
//
// 穴あけの点: `clicks.json` の 129 点（1989 年の壁の位置から作った西ベルリンの外周）を、`manual/tools/thin.ts` で
// 間引いて打つ。見本 09・11 と同じく、進め役の方針で穴あけの輪は 30 点まで（間引いた輪は元の外周から最大 1.4 km ほど
// ずれる。壁の線は始まりのファイルにある 569 点のまま）。
//
// 穴あけの点は、近くにある面の頂点へ吸着する。ベルリンのまわりにある頂点は壁（線情報。1961 年から）のものだけで、面の頂点は
// 無いので、吸着を切らなくても、打った位置にそのまま配置される。
//
// 筋書き（`manual/samples/15-berlin/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを開き、1949 年を表示し、東西ドイツの全体が入る縮尺にする（定義の「最大ズーム
//         倍率」は 1000 倍）。鍵を開ける。
//   録画: 1949 年に地図で東ドイツを選んで名前と上位領域を見せる → ベルリンへ寄り、穴あけで西ベルリンを作る → 全体へ
//         戻る → 1957 年へ、連邦共和国とザールを結ぶ → 1961 年へ、ベルリンへ寄って壁を見せ、1960 年へ戻って壁が無い
//         ことを見せる → 1990 年へ、壁を選んで 1990 年に終わったことにする → 全体へ戻り、連邦共和国・東ドイツ・
//         西ベルリンを結ぶ → 1956・1957・1961・1989・1990 年を見比べる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、年ごとの面と上位領域、東ドイツの 1949 年の穴と西ベルリンの外周が同じ
//         頂点の輪（穴あけは穴の縁を共有頂点にする）、1990 年は 1 つの面で穴が無い、壁は 1961〜1989 年、
//         データ整合性チェックの食い違いが 0。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from '@playwright/test';

import { readSourceText } from '../../src/test-support/read-source-text';
import { FEATURE_KIND, type Feature } from '../../src/domain/feature';
import type { DomainProject } from '../../src/domain/persistence/index';
import { RING_KIND } from '../../src/domain/ring';
import { createGeoParams } from '../../src/domain/geo/geo-params';
import { ringAreaKm2 } from '../../src/domain/geo/geodesy';
import { shapeAreaKm2 } from '../../src/domain/world-ring/recorded-shape';
import { timePointYear } from '../../src/domain/time/time-point';
import { COMMAND_LABEL_TEXT } from '../../src/ui/shell/command-result-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { verticesAt } from '../../src/ui/live-lookup';
import { maxDeviationM, ringSelfCrosses, thinRing, type LonLat } from '../../manual/tools/thin';
import { leaveViewMode, type WorldPos } from '../helpers';
import { drillHole, mergeOnMap, nameNewFeature, pickTool, propertyField } from './edit-steps';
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
  readProjectFile,
  readSavedSample,
  sampleStartIn,
  setListHeight,
  topLevelIdsAtTime,
} from './sample';
import { jumpYear, moveMapTo, saveAsFromMenu } from './steps';
import { whenText } from './when';

const SAMPLE_ID = '15-berlin';
const SAVED_FILE = '15-berlin-after.gimoza';
/** `sample.json` の地物。 */
const FRG = 'frg';
const FRG_NAME = 'ドイツ連邦共和国';
const FRG_KIND = '連邦共和国';
const GDR = 'gdr';
const GDR_NAME = 'ドイツ民主共和国';
const SAAR = 'saar';
const SAAR_NAME = 'ザール保護領';
const WALL = 'wall';
const WALL_NAME = 'ベルリンの壁';
/** 録画の中で作る地物。 */
const WEST_BERLIN = { name: '西ベルリン', kind: '連合国の占領地区' } as const;
const FOUNDED = 1949;
const SAAR_JOINS = 1957;
const WALL_BUILT = 1961;
const REUNIFIED = 1990;
/** 地図の寄せ方（真ん中と、1 度あたりの画素の求め方）。全体は東経 5.9〜15.0 度・北緯 47.3〜55.1 度。 */
const VIEW = {
  whole: { center: { lon: 10.44, lat: 51.17 }, spanLon: 10.4, spanLat: 8.8 },
  berlin: { center: { lon: 13.31, lat: 52.52 }, spanLon: 0.62, spanLat: 0.42 },
} as const;
/** 地図で押す所（どれも面の内側で、境から離れた所）。 */
const PICK = {
  /** 東ドイツ（ザクセン＝アンハルトの東。全体の縮尺で押す）。 */
  gdr: { lon: 12.5, lat: 51.6 },
  /** 東ドイツ（ベルリンの東。ベルリンへ寄った縮尺で押す）。 */
  gdrNearBerlin: { lon: 13.62, lat: 52.45 },
  /** 連邦共和国（ヘッセン）。 */
  frg: { lon: 9.0, lat: 50.5 },
  /** ザール保護領。 */
  saar: { lon: 6.95, lat: 49.4 },
  /** 西ベルリン（外周から 7 km ほど内側）。 */
  westBerlin: { lon: 13.28, lat: 52.48 },
} as const;
/** 打った点の位置のずれとして許す距離（度。押した位置が画面の 1 画素ほどずれる）。 */
const CLICK_TOLERANCE_DEG = 0.005;

const CLICKS = JSON.parse(
  readSourceText(join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'manual', 'samples', SAMPLE_ID, 'clicks.json')),
) as { readonly points: LonLat[]; readonly areaKm2: number };
/** 穴あけの輪は 30 点まで。隣の点とは 300 m 以上離す。 */
const RING = thinRing(CLICKS.points, { maxPoints: 30, minSpacingM: 300 });

const asWorld = (p: LonLat): WorldPos => ({ lon: p[0], lat: p[1] });
const asLonLat = (p: WorldPos): LonLat => [p.lon, p.lat];

/**
 * 壁を地図上で押す地点（準備で、始まりのファイルの壁の頂点のうち、間引いた西ベルリンの輪郭から最も離れた
 * 点を選ぶ。輪郭の近くを押すと、面の方が選ばれる可能性がある）。
 */
let wallPick: WorldPos | undefined;

/** 面の輪（種類ごと）の座標。 */
function ringsOf(project: DomainProject, year: number, feature: Feature, kind?: (typeof RING_KIND)[keyof typeof RING_KIND]): LonLat[][] {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  const store = verticesAt(project, timePointYear(year)).byId;
  return feature.shape.rings
    .filter((r) => kind === undefined || r.kind === kind)
    .map((r) =>
      r.vertexIds.map((id): LonLat => {
        const c = store.get(id)?.coordinate;
        if (c === undefined) throw new Error(`頂点 ${String(id)} が無い`);
        return [c.lon, c.lat];
      }),
    );
}

/** 線の頂点の座標。 */
function lineOf(project: DomainProject, year: number, id: string): LonLat[] {
  const f = featureAtTime(project, year, id);
  if (f.kind !== FEATURE_KIND.Line) throw new Error(`${id} が線ではない`);
  const store = verticesAt(project, timePointYear(year)).byId;
  return f.vertexIds.map((v): LonLat => {
    const c = store.get(v)!.coordinate;
    return [c.lon, c.lat];
  });
}

/** 点が輪の内側か（偶奇の規則）。 */
function insideRing(p: LonLat, ring: readonly LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** 面の内側か（領域の輪のどれかの内側で、穴の内側でない）。 */
function insideFace(project: DomainProject, year: number, id: string, p: WorldPos): boolean {
  const f = featureAtTime(project, year, id);
  const q = asLonLat(p);
  return ringsOf(project, year, f, RING_KIND.Territory).some((r) => insideRing(q, r)) && !ringsOf(project, year, f, RING_KIND.Hole).some((r) => insideRing(q, r));
}

/** 地図の大きさに合わせて、`span` の範囲が入る 1 度あたりの画素。 */
function fitPxPerDeg(map: { width: number; height: number }, view: { spanLon: number; spanLat: number }): number {
  return Math.min(map.width / view.spanLon, map.height / view.spanLat);
}

/** 面の地球の上の面積（km²。アプリの面積の欄と同じ関数・同じ設定の楕円体）。 */
function areaKm2(project: DomainProject, year: number, feature: Feature): number {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  const settings = project.uiSettings.project;
  if (settings === undefined) throw new Error('設定が無い');
  const store = verticesAt(project, timePointYear(year)).byId;
  return shapeAreaKm2(feature.shape, (id) => store.get(id)?.coordinate, createGeoParams(settings.equatorLengthKm, settings.flattening));
}

/** 経度・緯度の輪の地球の上の面積（km²。保存したファイルの設定の楕円体で、アプリと同じ関数）。 */
function ringOnPlanetKm2(project: DomainProject, ring: readonly LonLat[]): number {
  const settings = project.uiSettings.project;
  if (settings === undefined) throw new Error('設定が無い');
  return ringAreaKm2(
    ring.map((p) => ({ lon: p[0], lat: p[1] })),
    createGeoParams(settings.equatorLengthKm, settings.flattening),
  );
}

/** その年の、その名前の地物（1 つに決まること）。 */
function byName(project: DomainProject, year: number, name: string): Feature {
  const found = featuresAtTime(project, year).filter((f) => f.attributes.name === name);
  expect(found, `${whenText(year)}の ${name}`).toHaveLength(1);
  return found[0]!;
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: FOUNDED });
    // 間引いた輪と押す所を、始まりのファイルに照らして確かめる。
    const pristine = readProjectFile(sampleStartIn(files, SAMPLE_ID).pristinePath);
    expect(RING.points.length, '穴あけの点の数').toBeLessThanOrEqual(30);
    expect(ringSelfCrosses(RING.points), '間引いた西ベルリンの輪が自分と交わらない').toBe(false);
    for (const [i, p] of RING.points.entries()) {
      expect(insideFace(pristine, FOUNDED, GDR, asWorld(p)), `穴あけの点 ${String(i)} が東ドイツの内側`).toBe(true);
    }
    expect(insideFace(pristine, FOUNDED, GDR, PICK.gdr), '東ドイツを押す所').toBe(true);
    expect(insideFace(pristine, FOUNDED, GDR, PICK.gdrNearBerlin), 'ベルリンの東で東ドイツを押す所').toBe(true);
    expect(insideRing(asLonLat(PICK.gdrNearBerlin), RING.points), 'ベルリンの東で押す所が西ベルリンの外').toBe(false);
    expect(insideRing(asLonLat(PICK.westBerlin), RING.points), '西ベルリンを押す所').toBe(true);
    expect(insideFace(pristine, FOUNDED, FRG, PICK.frg), '連邦共和国を押す所').toBe(true);
    expect(insideFace(pristine, FOUNDED, SAAR, PICK.saar), 'ザールを押す所').toBe(true);
    // 壁を押す所: 間引いた輪から最も離れた壁の頂点。
    const wall = lineOf(pristine, WALL_BUILT, WALL);
    const far = wall
      .map((p) => ({ p, d: maxDeviationM([p], RING.points, true) }))
      .reduce((a, b) => (b.d > a.d ? b : a));
    wallPick = asWorld(far.p);
    const map = await page.getByTestId('map-input-layer').boundingBox();
    if (map === null) throw new Error('地図が無い');
    await frameMapAt(page, VIEW.whole.center, fitPxPerDeg(map, VIEW.whole));
    // 一覧は 4〜5 行（連邦共和国・東ドイツ・ザール・西ベルリン・壁）が見えれば足りる。「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 280);
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const ledger = page.getByTestId('ledger-scroller');
    const status = page.getByTestId('statusbar-result');
    const mapBox = await page.getByTestId('map-input-layer').boundingBox();
    if (mapBox === null) throw new Error('地図が無い');
    // 拡大する縮尺は、定義の「最大ズーム倍率」（1000）より少し下に抑える（上限に達すると、状態行に「これ以上は
    // 拡大できません」と出る）。
    const berlinZoom = Math.min(fitPxPerDeg(mapBox, VIEW.berlin), 850);
    const wholeZoom = fitPxPerDeg(mapBox, VIEW.whole);
    if (wallPick === undefined) throw new Error('壁を押す所を準備で決めていない');

    // 1. 1949 年の姿。地図で東ドイツを選び、名前と上位領域（最上位）を見せる。
    ctx.mark(`${whenText(FOUNDED)}の姿`);
    await ctx.pause(2000);
    await ctx.click(await ctx.mapPoint(PICK.gdr), { label: '地図で東ドイツを選ぶ' });
    await expect(active).toHaveText(GDR);
    await ctx.scrollUntilVisible(propertyField(ctx, 'name'), panelBody, { label: '名前を見せる' });
    await expect(propertyField(ctx, 'name')).toHaveValue(GDR_NAME);
    await ctx.pause(1500);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(1500);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');

    // 2. ベルリンへ寄り、穴あけで東ドイツに西ベルリンを作る。上位領域は元の面から受け継いだ「最上位」のまま。
    await moveMapTo(ctx, VIEW.berlin.center, berlinZoom, 'ベルリンへ寄る');
    await drillHole(ctx, PICK.gdrNearBerlin, RING.points.map(asWorld), { pick: '東ドイツを選ぶ', points: '西ベルリンの境の点を順に打つ' });
    await nameNewFeature(ctx, WEST_BERLIN);
    await ctx.pause(1500);
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await ctx.click(await ctx.mapPoint(PICK.westBerlin), { label: '地図で西ベルリンを選ぶ' });
    await expect(propertyField(ctx, 'name')).toHaveValue(WEST_BERLIN.name);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '西ベルリンの上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(1800);
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await moveMapTo(ctx, VIEW.whole.center, wholeZoom, '全体へ戻る');

    // 3. 1957 年: 連邦共和国とザール保護領を結ぶ（連邦共和国を先に押して、その値を引き継ぐ）。
    await jumpYear(ctx, SAAR_JOINS, { label: `${whenText(SAAR_JOINS)}へ` });
    await ctx.pause(1200);
    await mergeOnMap(ctx, {
      picks: [
        { at: PICK.frg, label: '地図で連邦共和国を押す' },
        { at: PICK.saar, label: '地図でザールを押す' },
      ],
      inheritFromName: FRG_NAME,
    });
    await expect(status).toContainText(COMMAND_LABEL_TEXT.merge);
    await expect(ledger.getByText(SAAR_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(2000);

    // 4. 1961 年: ベルリンへ寄って壁を見せ、1960 年へ戻って壁が無いことを見せる。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（1961 年）' });
    await ctx.press('Escape');
    await jumpYear(ctx, WALL_BUILT, { label: `${whenText(WALL_BUILT)}へ` });
    await expect(ledger.getByText(WALL_NAME, { exact: true })).toBeVisible();
    await moveMapTo(ctx, VIEW.berlin.center, berlinZoom, 'ベルリンへ寄って壁を見せる');
    await ctx.pause(2500);
    await jumpYear(ctx, WALL_BUILT - 1, { label: `${whenText(WALL_BUILT - 1)}へ戻る` });
    await expect(ledger.getByText(WALL_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(2500);

    // 5. 1990 年: 壁を選んで、1990 年に終わったことにする。
    await jumpYear(ctx, REUNIFIED, { label: `${whenText(REUNIFIED)}へ` });
    await ctx.pause(1000);
    await ctx.click(await ctx.mapPoint(wallPick), { label: '地図で壁を選ぶ' });
    await expect(active).toHaveText(WALL);
    const endHere = page.getByTestId('end-here');
    await ctx.scrollUntilVisible(endHere, panelBody, { label: '選んだ地物の欄を巻く' });
    await expect(endHere).toHaveText(PROPERTY_STRINGS.endHereLabel(whenText(REUNIFIED)));
    await ctx.pause(800);
    // 下位領域を持たない線は、確認の板を出さずにすぐ終わる（筋書きの「確認の画面」は出ない）。
    await ctx.click(endHere, { label: '終わったことにする' });
    await expect(page.getByTestId('end-here-impact')).toHaveCount(0);
    await expect(status).toContainText(PROPERTY_STRINGS.endHereDone(WALL_NAME, whenText(REUNIFIED)));
    await ctx.pause(2500);
    await ctx.press('Escape');
    await expect(ledger.getByText(WALL_NAME, { exact: true })).toHaveCount(0);

    // 6. 全体へ戻り、連邦共和国・東ドイツ・西ベルリンを結ぶ（連邦共和国の値を引き継ぐ）。
    await moveMapTo(ctx, VIEW.whole.center, wholeZoom, '全体へ戻る（1990 年）');
    await mergeOnMap(ctx, {
      picks: [
        { at: PICK.frg, label: '地図で連邦共和国を押す（1990 年）' },
        { at: PICK.gdr, label: '地図で東ドイツを押す' },
        { at: PICK.westBerlin, label: '地図で西ベルリンを押す' },
      ],
      inheritFromName: FRG_NAME,
    });
    await expect(status).toContainText(COMMAND_LABEL_TEXT.merge);
    await expect(ledger.getByText(GDR_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(2000);

    // 7. 1956・1957・1961・1989・1990 年を見比べる。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（見比べ）' });
    await ctx.press('Escape');
    for (const year of [SAAR_JOINS - 1, SAAR_JOINS, WALL_BUILT, REUNIFIED - 1, REUNIFIED]) {
      await jumpYear(ctx, year, { label: `${whenText(year)}を見る` });
      await ctx.pause(2200);
    }

    // 8. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(REUNIFIED));
    const { report, saved } = readSavedSample(files, SAMPLE_ID);
    const westBerlin = byName(saved, FOUNDED, WEST_BERLIN.name);
    const wb = String(westBerlin.id);
    // データ整合性チェックの食い違い 0 ほか（形の検査は、同じ座標に別の頂点があっても落とす）。
    expectSampleFileClean(report);
    const leafNames = (year: number) =>
      featuresAtTime(saved, year)
        .filter((f) => f.kind === FEATURE_KIND.Leaf)
        .map((f) => f.attributes.name)
        .sort();
    // 1949〜1956 年: 面は 4 つで、どれも最上位。
    for (const year of [FOUNDED, SAAR_JOINS - 1]) {
      expect(leafNames(year), `${whenText(year)}の面`).toEqual([FRG_NAME, GDR_NAME, SAAR_NAME, WEST_BERLIN.name].sort());
      expect(topLevelIdsAtTime(saved, year).length, `${whenText(year)}の最上位の数`).toBe(featuresAtTime(saved, year).filter((f) => f.kind === FEATURE_KIND.Leaf).length);
    }
    // 西ベルリン: 1949 年から、輪は 1 本で頂点は打った点の数、種別は「連合国の占領地区」。
    expect(anchorSpans(saved, wb)[0]?.[0]).toBe(FOUNDED);
    expect(westBerlin.kindLabel).toBe(WEST_BERLIN.kind);
    const wbRings = ringsOf(saved, FOUNDED, westBerlin);
    expect(wbRings).toHaveLength(1);
    expect(wbRings[0]).toHaveLength(RING.points.length);
    // 東ドイツの 1949 年と 1989 年の姿に穴が 1 つあり、西ベルリンの外周と同じ頂点の輪。西ベルリンの頂点は打った点のそば。
    for (const year of [FOUNDED, REUNIFIED - 1]) {
      expect(expectDrilledHoleShared(saved, year, GDR, wb), `${whenText(year)}の穴の頂点`).toBe(RING.points.length);
    }
    for (const [i, p] of RING.points.entries()) {
      const nearest = Math.min(...wbRings[0]!.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
      expect(nearest, `打った点 ${String(i)} と西ベルリンの頂点の距離（度）`).toBeLessThan(CLICK_TOLERANCE_DEG);
    }
    // 1957〜1989 年: 面は連邦共和国（ザールを含む）・東ドイツ・西ベルリンの 3 つ。ザールは無い。
    for (const year of [SAAR_JOINS, REUNIFIED - 1]) {
      expect(leafNames(year), `${whenText(year)}の面`).toEqual([FRG_NAME, GDR_NAME, WEST_BERLIN.name].sort());
      expect(insideFace(saved, year, String(byName(saved, year, FRG_NAME).id), PICK.saar), `${whenText(year)}の連邦共和国にザールが入る`).toBe(true);
    }
    expect(featuresAtTime(saved, SAAR_JOINS).map((f) => String(f.id))).not.toContain(SAAR);
    // 1990 年: 面は「ドイツ連邦共和国」の 1 つだけで、穴が無い。種別は「連邦共和国」。
    expect(leafNames(REUNIFIED)).toEqual([FRG_NAME]);
    const germany = byName(saved, REUNIFIED, FRG_NAME);
    expect(germany.kindLabel).toBe(FRG_KIND);
    expect(ringsOf(saved, REUNIFIED, germany, RING_KIND.Hole), '1990 年の穴').toHaveLength(0);
    expect(topLevelIdsAtTime(saved, REUNIFIED)).toEqual([String(germany.id)]);
    // 壁: 1961 年から 1989 年まで（1990 年には無い）。頂点は 569。
    expect(featuresAtTime(saved, WALL_BUILT - 1).map((f) => String(f.id))).not.toContain(WALL);
    expect(lineOf(saved, WALL_BUILT, WALL)).toHaveLength(569);
    expect(lineOf(saved, REUNIFIED - 1, WALL)).toHaveLength(569);
    expect(featuresAtTime(saved, REUNIFIED).map((f) => String(f.id))).not.toContain(WALL);
    // 面積（地球の上）: 1989 年の 3 つの和と 1990 年の 1 つは同じ。
    const sum1989 = [FRG_NAME, GDR_NAME, WEST_BERLIN.name].reduce((s, n) => s + areaKm2(saved, REUNIFIED - 1, byName(saved, REUNIFIED - 1, n)), 0);
    const area1990 = areaKm2(saved, REUNIFIED, germany);
    expect(Math.abs(area1990 - sum1989) / sum1989, '1989 年の和と 1990 年の面積').toBeLessThan(0.001);
    const wbArea = areaKm2(saved, FOUNDED, westBerlin);
    const wall = lineOf(saved, WALL_BUILT, WALL);
    console.log(
      `[15-berlin] 打った点 ${String(RING.points.length)}（${String(CLICKS.points.length)} から間引き。間引きのずれ ${(RING.maxDeviationM / 1000).toFixed(2)} km）、` +
        `打った外周と壁の線のずれの最大 ${(Math.max(maxDeviationM(wall, wbRings[0]!, true), maxDeviationM(wbRings[0]!, wall, true)) / 1000).toFixed(2)} km、` +
        `地球の上の面積: 西ベルリン ${wbArea.toFixed(1)} km²（元の 129 点の外周は同じ測り方で ${ringOnPlanetKm2(saved, CLICKS.points).toFixed(1)} km²。clicks.json の値は ${String(CLICKS.areaKm2)} km²）、1990 年のドイツ ${area1990.toFixed(0)} km²、` +
        `壁を押した所 ${JSON.stringify(wallPick)}`,
    );
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
