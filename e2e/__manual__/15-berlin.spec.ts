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
//   録画: 1949 年 10 月 7 日（東ドイツの成立）へ、地図で東ドイツを選んで名前と上位領域を見せる → ベルリンへ寄り、
//         穴あけで西ベルリンを作る → 全体へ戻る → 1957 年 1 月 1 日へ、連邦共和国とザールを結ぶ → 1961 年 8 月 13 日へ、
//         ベルリンへ寄って壁を見せ、前日へ戻って壁が無いことを見せる → 1990 年 6 月 13 日（取り壊しの始まり）へ、
//         壁を選んでその日に終わったことにする → 1990 年 10 月 3 日（再統一）へ、全体へ戻り、連邦共和国・
//         東ドイツ・西ベルリンを結ぶ → 1956 年 12 月 31 日・1957 年 1 月 1 日・1961 年 8 月 13 日・1989 年 11 月 9 日・
//         1990 年 10 月 3 日を見比べる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、歴上点ごとの面と上位領域、東ドイツの穴と西ベルリンの外周が同じ
//         頂点の輪（穴あけは穴の縁を共有頂点にする）、再統一の日は 1 つの面で穴が無い、壁は 1961 年 8 月 13 日から
//         1990 年 6 月 12 日まで、データ整合性チェックの食い違いが 0。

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
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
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
import { jumpDay, moveMapTo, saveAsFromMenu } from './steps';
import { toTimePoint, whenText, type When } from './when';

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
/** 東ドイツができた日。西ベルリンの穴あけもこの日にする（西ベルリン自体は 1948 年からある）。 */
const FOUNDED = timePointYearMonthDay(1949, 10, 7);
/** ザールが連邦共和国に加わった日。 */
const SAAR_JOINS = timePointYearMonthDay(1957, 1, 1);
/** 壁の建設が始まった日。線情報の始まりもこの日（`sample.json`）。 */
const WALL_BUILT = timePointYearMonthDay(1961, 8, 13);
/** 壁の取り壊しが始まった日。この日に線情報を終わらせる。 */
const WALL_DEMOLISHED = timePointYearMonthDay(1990, 6, 13);
/** 再統一の日。 */
const REUNIFIED = timePointYearMonthDay(1990, 10, 3);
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
function ringsOf(project: DomainProject, at: When, feature: Feature, kind?: (typeof RING_KIND)[keyof typeof RING_KIND]): LonLat[][] {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  const store = verticesAt(project, toTimePoint(at)).byId;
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
function lineOf(project: DomainProject, at: When, id: string): LonLat[] {
  const f = featureAtTime(project, at, id);
  if (f.kind !== FEATURE_KIND.Line) throw new Error(`${id} が線ではない`);
  const store = verticesAt(project, toTimePoint(at)).byId;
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
function insideFace(project: DomainProject, at: When, id: string, p: WorldPos): boolean {
  const f = featureAtTime(project, at, id);
  const q = asLonLat(p);
  return ringsOf(project, at, f, RING_KIND.Territory).some((r) => insideRing(q, r)) && !ringsOf(project, at, f, RING_KIND.Hole).some((r) => insideRing(q, r));
}

/** 地図の大きさに合わせて、`span` の範囲が入る 1 度あたりの画素。 */
function fitPxPerDeg(map: { width: number; height: number }, view: { spanLon: number; spanLat: number }): number {
  return Math.min(map.width / view.spanLon, map.height / view.spanLat);
}

/** 面の地球の上の面積（km²。アプリの面積の欄と同じ関数・同じ設定の楕円体）。 */
function areaKm2(project: DomainProject, at: When, feature: Feature): number {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  const settings = project.uiSettings.project;
  if (settings === undefined) throw new Error('設定が無い');
  const store = verticesAt(project, toTimePoint(at)).byId;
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
function byName(project: DomainProject, at: When, name: string): Feature {
  const found = featuresAtTime(project, at).filter((f) => f.attributes.name === name);
  expect(found, `${whenText(at)}の ${name}`).toHaveLength(1);
  return found[0]!;
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: FOUNDED.year });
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

    // 1. 東ドイツができた日へ。地図で東ドイツを選び、名前と上位領域（最上位）を見せる。
    await jumpDay(ctx, FOUNDED, { label: `${whenText(FOUNDED)}へ` });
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

    // 3. 1957 年 1 月 1 日: 連邦共和国とザール保護領を結ぶ（連邦共和国を先に押して、その値を引き継ぐ）。
    await jumpDay(ctx, SAAR_JOINS, { label: `${whenText(SAAR_JOINS)}へ` });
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

    // 4. 1961 年 8 月 13 日: ベルリンへ寄って壁を見せ、前日へ戻って壁が無いことを見せる。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（1961 年 8 月 13 日）' });
    await ctx.press('Escape');
    await jumpDay(ctx, WALL_BUILT, { label: `${whenText(WALL_BUILT)}へ` });
    await expect(ledger.getByText(WALL_NAME, { exact: true })).toBeVisible();
    await moveMapTo(ctx, VIEW.berlin.center, berlinZoom, 'ベルリンへ寄って壁を見せる');
    await ctx.pause(2500);
    await jumpDay(ctx, timePointYearMonthDay(1961, 8, 12), { label: '1961 年 8 月 12 日へ戻る' });
    await expect(ledger.getByText(WALL_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(2500);

    // 5. 1990 年 6 月 13 日: 壁を選んで、取り壊しが始まった日に終わったことにする。
    await jumpDay(ctx, WALL_DEMOLISHED, { label: `${whenText(WALL_DEMOLISHED)}へ` });
    await ctx.pause(1000);
    await ctx.click(await ctx.mapPoint(wallPick), { label: '地図で壁を選ぶ' });
    await expect(active).toHaveText(WALL);
    const endHere = page.getByTestId('end-here');
    await ctx.scrollUntilVisible(endHere, panelBody, { label: '選んだ地物の欄を巻く' });
    await expect(endHere).toHaveText(PROPERTY_STRINGS.endHereLabel(whenText(WALL_DEMOLISHED)));
    await ctx.pause(800);
    // 下位領域を持たない線は、確認の板を出さずにすぐ終わる（筋書きの「確認の画面」は出ない）。
    await ctx.click(endHere, { label: '終わったことにする' });
    await expect(page.getByTestId('end-here-impact')).toHaveCount(0);
    await expect(status).toContainText(PROPERTY_STRINGS.endHereDone(WALL_NAME, whenText(WALL_DEMOLISHED)));
    await ctx.pause(2500);
    await ctx.press('Escape');
    await expect(ledger.getByText(WALL_NAME, { exact: true })).toHaveCount(0);

    // 6. 再統一の日へ進み、全体へ戻って連邦共和国・東ドイツ・西ベルリンを結ぶ（連邦共和国の値を引き継ぐ）。
    await jumpDay(ctx, REUNIFIED, { label: `${whenText(REUNIFIED)}へ` });
    await moveMapTo(ctx, VIEW.whole.center, wholeZoom, '全体へ戻る（1990 年 10 月 3 日）');
    await mergeOnMap(ctx, {
      picks: [
        { at: PICK.frg, label: '地図で連邦共和国を押す（1990 年 10 月 3 日）' },
        { at: PICK.gdr, label: '地図で東ドイツを押す' },
        { at: PICK.westBerlin, label: '地図で西ベルリンを押す' },
      ],
      inheritFromName: FRG_NAME,
    });
    await expect(status).toContainText(COMMAND_LABEL_TEXT.merge);
    await expect(ledger.getByText(GDR_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(2000);

    // 7. ザールの結合の前日と当日、壁の建設の日、壁が開いた日、再統一の日を見比べる。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（見比べ）' });
    await ctx.press('Escape');
    for (const at of [
      timePointYearMonthDay(1956, 12, 31),
      SAAR_JOINS,
      WALL_BUILT,
      timePointYearMonthDay(1989, 11, 9),
      REUNIFIED,
    ]) {
      await jumpDay(ctx, at, { label: `${whenText(at)}を見る` });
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
    const leafNames = (at: When) =>
      featuresAtTime(saved, at)
        .filter((f) => f.kind === FEATURE_KIND.Leaf)
        .map((f) => f.attributes.name)
        .sort();
    // 東ドイツの成立の日からザールの結合の前日まで: 面は 4 つで、どれも最上位。
    for (const at of [FOUNDED, timePointYearMonthDay(1956, 12, 31)]) {
      expect(leafNames(at), `${whenText(at)}の面`).toEqual([FRG_NAME, GDR_NAME, SAAR_NAME, WEST_BERLIN.name].sort());
      expect(topLevelIdsAtTime(saved, at).length, `${whenText(at)}の最上位の数`).toBe(featuresAtTime(saved, at).filter((f) => f.kind === FEATURE_KIND.Leaf).length);
    }
    // 西ベルリン: 穴あけの日（東ドイツの成立の日）から、輪は 1 本で頂点は打った点の数、種別は「連合国の占領地区」。
    expect(anchorSpans(saved, wb)[0]?.[0]).toBe(whenText(FOUNDED));
    expect(westBerlin.kindLabel).toBe(WEST_BERLIN.kind);
    const wbRings = ringsOf(saved, FOUNDED, westBerlin);
    expect(wbRings).toHaveLength(1);
    expect(wbRings[0]).toHaveLength(RING.points.length);
    // 東ドイツの成立の日と再統一の前日の姿に穴が 1 つあり、西ベルリンの外周と同じ頂点の輪。西ベルリンの頂点は打った点のそば。
    for (const at of [FOUNDED, timePointYearMonthDay(1990, 10, 2)]) {
      expect(expectDrilledHoleShared(saved, at, GDR, wb), `${whenText(at)}の穴の頂点`).toBe(RING.points.length);
    }
    for (const [i, p] of RING.points.entries()) {
      const nearest = Math.min(...wbRings[0]!.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
      expect(nearest, `打った点 ${String(i)} と西ベルリンの頂点の距離（度）`).toBeLessThan(CLICK_TOLERANCE_DEG);
    }
    // ザールの結合の日から再統一の前日まで: 面は連邦共和国（ザールを含む）・東ドイツ・西ベルリンの 3 つ。ザールは無い。
    for (const at of [SAAR_JOINS, timePointYearMonthDay(1990, 10, 2)]) {
      expect(leafNames(at), `${whenText(at)}の面`).toEqual([FRG_NAME, GDR_NAME, WEST_BERLIN.name].sort());
      expect(insideFace(saved, at, String(byName(saved, at, FRG_NAME).id), PICK.saar), `${whenText(at)}の連邦共和国にザールが入る`).toBe(true);
    }
    expect(featuresAtTime(saved, SAAR_JOINS).map((f) => String(f.id))).not.toContain(SAAR);
    // 再統一の日: 面は「ドイツ連邦共和国」の 1 つだけで、穴が無い。種別は「連邦共和国」。
    expect(leafNames(REUNIFIED)).toEqual([FRG_NAME]);
    const germany = byName(saved, REUNIFIED, FRG_NAME);
    expect(germany.kindLabel).toBe(FRG_KIND);
    expect(ringsOf(saved, REUNIFIED, germany, RING_KIND.Hole), '再統一の日の穴').toHaveLength(0);
    expect(topLevelIdsAtTime(saved, REUNIFIED)).toEqual([String(germany.id)]);
    // 壁: 建設の日から取り壊しの始まる前日まで（前日と取り壊しの日には無い）。頂点は 569。
    expect(featuresAtTime(saved, timePointYearMonthDay(1961, 8, 12)).map((f) => String(f.id))).not.toContain(WALL);
    expect(lineOf(saved, WALL_BUILT, WALL)).toHaveLength(569);
    expect(lineOf(saved, timePointYearMonthDay(1990, 6, 12), WALL)).toHaveLength(569);
    expect(featuresAtTime(saved, WALL_DEMOLISHED).map((f) => String(f.id))).not.toContain(WALL);
    // 面積（地球の上）: 再統一の前日の 3 つの和と再統一の日の 1 つは同じ。
    const dayBefore = timePointYearMonthDay(1990, 10, 2);
    const sumBefore = [FRG_NAME, GDR_NAME, WEST_BERLIN.name].reduce((s, n) => s + areaKm2(saved, dayBefore, byName(saved, dayBefore, n)), 0);
    const area1990 = areaKm2(saved, REUNIFIED, germany);
    expect(Math.abs(area1990 - sumBefore) / sumBefore, '再統一の前日の和と再統一の日の面積').toBeLessThan(0.001);
    const wbArea = areaKm2(saved, FOUNDED, westBerlin);
    const wall = lineOf(saved, WALL_BUILT, WALL);
    console.log(
      `[15-berlin] 打った点 ${String(RING.points.length)}（${String(CLICKS.points.length)} から間引き。間引きのずれ ${(RING.maxDeviationM / 1000).toFixed(2)} km）、` +
        `打った外周と壁の線のずれの最大 ${(Math.max(maxDeviationM(wall, wbRings[0]!, true), maxDeviationM(wbRings[0]!, wall, true)) / 1000).toFixed(2)} km、` +
        `地球の上の面積: 西ベルリン ${wbArea.toFixed(1)} km²（元の 129 点の外周は同じ測り方で ${ringOnPlanetKm2(saved, CLICKS.points).toFixed(1)} km²。clicks.json の値は ${String(CLICKS.areaKm2)} km²）、再統一の日のドイツ ${area1990.toFixed(0)} km²、` +
        `壁を押した所 ${JSON.stringify(wallPick)}`,
    );
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
