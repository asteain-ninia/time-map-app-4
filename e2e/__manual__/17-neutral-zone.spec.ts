// マニュアルの見本 17「サウジアラビアとクウェートの中立地帯の分割（1969 年 12 月 18 日）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/17-neutral-zone/sample.json`・`clicks.json` を替えた後も同じ。始まりの
// ファイルは録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/17-neutral-zone.spec.ts
// 出力は `manual/dist/videos/17-neutral-zone.webm` と動画の記録 `17-neutral-zone.json`、前後のファイル
// `manual/out/17-neutral-zone.gimoza` と `17-neutral-zone-after.gimoza`。サイトは続けて `npm run manual:site`。
// 検査は、分割の後の面積（地球の上）と、切り口と協定の点のずれを標準出力に書く（見本のページに書く数）。
//
// 分断線の点: `clicks.json` の 52 点（海の中の点・協定の点 G・D-1〜D-48・西の端・面の外の点）を、
// `manual/tools/thin.ts`（Douglas-Peucker。残すのは元の点だけ）で間引いて打つ。協定の点はほぼ一直線に並ぶので、
// 間引いても線は 1 m ほどしか動かない。両端は面の外の点のまま残る。準備で、入る線・出る線が中立地帯の外周の辺を
// ちょうど 1 本横切り、外周の頂点から 100 m 以上離れていること（見本 09 の注釈）と、間の線が外周と交わらない
// こと、クウェートの面に触れないことを、始まりのファイルに照らして確かめる。
//
// 筋書き（`manual/samples/17-neutral-zone/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを開き、1969 年を表示し、クウェートと中立地帯が入る縮尺にする（定義の
//         「最大ズーム倍率」は 1000 倍）。鍵を開ける。
//   録画: 1969 年に地図で中立地帯を選び、名前・種別・上位領域を見せる → 1969 年 12 月 18 日へ、中立地帯を分割して南の片を
//         「分割地帯の南半分」にする（北の片が中立地帯として残る）→ クウェートと北の片を結ぶ（クウェートの値を
//         引き継ぐ）→ 南の片に印を付け、所属変更で新しい上位領域「サウジアラビア」を作って入れる → 1969 年と
//         1969 年 12 月 18 日を見比べる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、1969 年は始まりのファイルと同じ、1969 年 12 月 18 日はクウェートと南の片の
//         2 つの面で、南の片はサウジアラビアの下、切り口を 2 つの面が共有し、協定の点のそばを通る、
//         データ整合性チェックの食い違いが 0。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from '@playwright/test';

import { readSourceText } from '../../src/test-support/read-source-text';
import { FEATURE_KIND, type Feature } from '../../src/domain/feature';
import { asFeatureId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { createGeoParams } from '../../src/domain/geo/geo-params';
import { shapeAreaKm2 } from '../../src/domain/world-ring/recorded-shape';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { verticesAt } from '../../src/ui/live-lookup';
import { segmentsCross, thinPath, type LonLat } from '../../manual/tools/thin';
import { leaveViewMode, type WorldPos } from '../helpers';
import {
  confirmReparent,
  featureIdInLedger,
  markInLedger,
  mergeOnMap,
  openReparentOptions,
  pickTool,
  propertyField,
  splitFace,
} from './edit-steps';
import { recordScenario } from './recorder';
import {
  anchorSpans,
  childIdsAtTime,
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
  timeDigest,
} from './sample';
import { jumpDay, saveAsFromMenu } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '17-neutral-zone';
const SAVED_FILE = '17-neutral-zone-after.gimoza';
/** `sample.json` の地物。 */
const KUWAIT = 'kuwait';
const KUWAIT_NAME = 'クウェート';
const KUWAIT_KIND = '首長国';
const ZONE = 'neutral-zone';
const ZONE_NAME = '中立地帯';
const ZONE_KIND = '共同統治の中立地帯';
/** 録画の中で付ける名前と種別。 */
const SOUTH = { name: '分割地帯の南半分', kind: 'サウジアラビアの領土' } as const;
const SAUDI = { name: 'サウジアラビア', kind: '王国' } as const;
const BEFORE = timePointYearMonthDay(1969, 12, 17);
const SPLIT = timePointYearMonthDay(1969, 12, 18);
const START = timePointYearMonthDay(1922, 12, 2);
/** 地図の真ん中（クウェートと中立地帯の全体。東経 46.5〜48.6 度・北緯 28.2〜30.1 度）。 */
const VIEW_CENTER = { lon: 47.58, lat: 29.16 } as const;
/** 打った点の位置のずれとして許す距離（度。押した位置が画面の 1 画素ほどずれる）。 */
const CLICK_TOLERANCE_DEG = 0.01;

const CLICKS = JSON.parse(
  readSourceText(join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'manual', 'samples', SAMPLE_ID, 'clicks.json')),
) as {
  readonly points: LonLat[];
  readonly northHalfAt: LonLat;
  readonly southHalfAt: LonLat;
  readonly areaKm2Approx: { readonly neutralZone: number; readonly northHalf: number; readonly southHalf: number };
};
/** 分断線: 30 点まで。隣の点とは 1 km 以上離す。 */
const CUT = thinPath(CLICKS.points, { maxPoints: 30, minSpacingM: 1000 });
/** 分断線の入る線・出る線と、面の外周の頂点の間に置く距離（m）。 */
const CUT_VERTEX_CLEARANCE_M = 100;

const asWorld = (p: LonLat): WorldPos => ({ lon: p[0], lat: p[1] });
/** 地図で押す所（どれも面の内側で、境や分断線から離れた所）。 */
const PICK = {
  /** 中立地帯の南の片の内側（`clicks.json` の southHalfAt）。分割で面を選ぶのにも使う。 */
  zoneSouth: asWorld(CLICKS.southHalfAt),
  /** 北の片の内側（northHalfAt）。 */
  zoneNorth: asWorld(CLICKS.northHalfAt),
  /** クウェートの内陸（クウェートの町の西）。 */
  kuwait: { lon: 47.55, lat: 29.3 },
} as const;

/** 面の輪（領域も穴も）の座標。 */
function ringsOf(project: DomainProject, year: When, feature: Feature): LonLat[][] {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  const store = verticesAt(project, toTimePoint(year)).byId;
  return feature.shape.rings.map((r) =>
    r.vertexIds.map((id): LonLat => {
      const c = store.get(id)?.coordinate;
      if (c === undefined) throw new Error(`頂点 ${String(id)} が無い`);
      return [c.lon, c.lat];
    }),
  );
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

/** 点 q と線分 a-b の距離（m。緯度で経度を縮めた平らな座標）。 */
function distanceToSegmentM(q: LonLat, a: LonLat, b: LonLat): number {
  const k = (Math.PI / 180) * 6_371_008.8;
  const c = Math.cos((q[1] * Math.PI) / 180);
  const [ax, ay, bx, by, qx, qy] = [a[0] * k * c, a[1] * k, b[0] * k * c, b[1] * k, q[0] * k * c, q[1] * k];
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((qx - ax) * dx + (qy - ay) * dy) / len2));
  return Math.hypot(qx - (ax + t * dx), qy - (ay + t * dy));
}

/** 点と折れ線の距離（度。経度と緯度の平らな座標）。 */
function distanceToPathDeg(q: LonLat, path: readonly LonLat[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < path.length; i += 1) {
    const a = path[i]!;
    const b = path[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len2));
    best = Math.min(best, Math.hypot(q[0] - (a[0] + t * dx), q[1] - (a[1] + t * dy)));
  }
  return best;
}

/** 面の地球の上の面積（km²。アプリの面積の欄と同じ関数・同じ設定の楕円体）。 */
function areaKm2(project: DomainProject, year: When, feature: Feature): number {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  const settings = project.uiSettings.project;
  if (settings === undefined) throw new Error('設定が無い');
  const store = verticesAt(project, toTimePoint(year)).byId;
  return shapeAreaKm2(feature.shape, (id) => store.get(id)?.coordinate, createGeoParams(settings.equatorLengthKm, settings.flattening));
}

/** その年の、その名前の地物（1 つに決まること）。 */
function byName(project: DomainProject, year: When, name: string): Feature {
  const found = featuresAtTime(project, year).filter((f) => f.attributes.name === name);
  expect(found, `${whenText(year)}の ${name}`).toHaveLength(1);
  return found[0]!;
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: BEFORE.year });
    // 間引いた分断線と押す所を、始まりのファイルに照らして確かめる。
    const pristine = readProjectFile(sampleStartIn(files, SAMPLE_ID).pristinePath);
    const zone = ringsOf(pristine, BEFORE, featureAtTime(pristine, BEFORE, ZONE));
    const kuwait = ringsOf(pristine, BEFORE, featureAtTime(pristine, BEFORE, KUWAIT));
    const pts = CUT.points;
    expect(pts.length, '分断線の点の数').toBeLessThanOrEqual(30);
    expect(zone.some((r) => insideRing(pts[0]!, r)) || zone.some((r) => insideRing(pts[pts.length - 1]!, r)), '分断線の両端が面の外').toBe(false);
    for (let i = 0; i + 1 < pts.length; i += 1) {
      const crossed = zone.reduce((n, r) => n + r.filter((p, j) => segmentsCross(pts[i]!, pts[i + 1]!, p, r[(j + 1) % r.length]!)).length, 0);
      const outer = i === 0 || i + 2 === pts.length;
      expect(crossed, `分断線の辺 ${String(i)} が中立地帯の外周を横切る数`).toBe(outer ? 1 : 0);
      const touchesKuwait = kuwait.some((r) => r.some((p, j) => segmentsCross(pts[i]!, pts[i + 1]!, p, r[(j + 1) % r.length]!)));
      expect(touchesKuwait, `分断線の辺 ${String(i)} がクウェートに触れない`).toBe(false);
      if (outer) {
        const nearest = Math.min(...zone.flat().map((q) => distanceToSegmentM(q, pts[i]!, pts[i + 1]!)));
        expect(nearest, `分断線の辺 ${String(i)} と外周の頂点の距離（m）`).toBeGreaterThan(CUT_VERTEX_CLEARANCE_M);
      }
    }
    const pickPoint = (p: WorldPos): LonLat => [p.lon, p.lat];
    expect(zone.some((r) => insideRing(pickPoint(PICK.zoneSouth), r)), '南の片を押す所が中立地帯の内側').toBe(true);
    expect(zone.some((r) => insideRing(pickPoint(PICK.zoneNorth), r)), '北の片を押す所が中立地帯の内側').toBe(true);
    expect(kuwait.some((r) => insideRing(pickPoint(PICK.kuwait), r)), 'クウェートを押す所がクウェートの内側').toBe(true);
    // クウェートと中立地帯の全体（東経 46.5〜48.6 度・北緯 28.2〜30.1 度に余白を足す）が地図に入る縮尺。
    const map = await page.getByTestId('map-input-layer').boundingBox();
    if (map === null) throw new Error('地図が無い');
    await frameMapAt(page, VIEW_CENTER, Math.min(map.width / 2.3, map.height / 2.1));
    // 一覧は 3 行（クウェート・サウジアラビアとその下の南の片）が見えれば足りる。「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 250);
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const ledger = page.getByTestId('ledger-scroller');

    // 1. 1969 年 12 月 17 日の姿。地図で中立地帯を選び、名前・種別・上位領域（最上位）を見せる。
    await jumpDay(ctx, BEFORE, { label: `${whenText(BEFORE)}へ` });
    ctx.mark(`${whenText(BEFORE)}の姿`);
    await ctx.pause(2000);
    await ctx.click(await ctx.mapPoint(PICK.zoneSouth), { label: '地図で中立地帯を選ぶ' });
    await expect(active).toHaveText(ZONE);
    await ctx.scrollUntilVisible(propertyField(ctx, 'kindLabel'), panelBody, { label: '名前と種別を見せる' });
    await expect(propertyField(ctx, 'name')).toHaveValue(ZONE_NAME);
    await expect(propertyField(ctx, 'kindLabel')).toHaveValue(ZONE_KIND);
    await ctx.pause(1800);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(1800);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(600);

    // 2. 1969 年 12 月 18 日: 協定の線で中立地帯を分割する。板が既定で選ぶ北の片（大きい方。札の方角は「北西」）が中立地帯として残る。
    await jumpDay(ctx, SPLIT, { label: `${whenText(SPLIT)}へ` });
    await ctx.pause(1200);
    await splitFace(ctx, { pick: PICK.zoneSouth, points: CUT.points.map(asWorld), keep: 'default', value: SOUTH });
    const southId = await featureIdInLedger(ctx, SOUTH.name);
    await ctx.pause(1500);

    // 3. 北の片をクウェートと結ぶ（クウェートを先に押して、クウェートの値を引き継ぐ）。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await ctx.press('Escape');
    await mergeOnMap(ctx, {
      picks: [
        { at: PICK.kuwait, label: '地図でクウェートを押す' },
        { at: PICK.zoneNorth, label: '地図で北の片を押す' },
      ],
      inheritFromName: KUWAIT_NAME,
    });
    await expect(page.getByTestId('statusbar-result')).toContainText(COMMAND_LABEL_TEXT.merge);
    await expect(ledger.getByText(ZONE_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(2000);

    // 4. 南の片に印を付け、所属変更で新しい上位領域「サウジアラビア」を作って、その下へ入れる（置き場所は既定の
    //    「最上位に置く」のまま）。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（所属）' });
    await ctx.press('Escape');
    await markInLedger(ctx, southId, 1, { label: '南の片に印を付ける' });
    await ctx.pause(600);
    await pickTool(ctx, 'edit.reparent', { label: '所属の道具' });
    await ctx.pause(600);
    await openReparentOptions(ctx, { label: '所属変更を確定' });
    await expect(page.getByTestId('reparent-options-title')).toHaveText(REPARENT_STRINGS.optionsTitleWithCount(1));
    await ctx.pause(1000);
    await ctx.click(page.getByTestId('reparent-parent-create'), { label: '新しい上位領域を作る' });
    await ctx.type(page.getByTestId('reparent-parent-create-name'), SAUDI.name, { label: '名前を打つ' });
    await ctx.type(page.getByTestId('reparent-parent-create-kind'), SAUDI.kind, { label: '種別を打つ' });
    await expect(page.getByTestId('reparent-create-terminal-top')).toBeChecked();
    await confirmReparent(ctx, [REPARENT_STRINGS.previewCreate(1, SAUDI.name)], { label: '下見を読んで確定' });
    await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation));
    await expect(ledger.getByText(SAUDI.name, { exact: true })).toBeVisible();
    // 移した南の片が選ばれたままなので、右の欄の［上位領域］が「サウジアラビア」になったことを見せる。
    await expect(active).toHaveText(southId);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '南の片の上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(SAUDI.name);
    await ctx.pause(2500);

    // 5. 1969 年 12 月 17 日と 18 日を見比べる。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（見比べ）' });
    await ctx.press('Escape');
    await expect(active).toHaveText('');
    await jumpDay(ctx, BEFORE, { label: `${whenText(BEFORE)}へ戻る` });
    await expect(ledger.getByText(ZONE_NAME, { exact: true })).toBeVisible();
    await ctx.pause(2500);
    await jumpDay(ctx, SPLIT, { label: `${whenText(SPLIT)}へ進む` });
    await expect(ledger.getByText(SAUDI.name, { exact: true })).toBeVisible();
    await ctx.pause(2500);

    // 6. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(SPLIT));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0 ほか。
    expectSampleFileClean(report);
    // サンプルの二つの面は協定による境界の成立日から。前日は両方未収録。
    for (const id of [KUWAIT, ZONE]) {
      expect(anchorSpans(pristine, id)).toEqual([[whenText(START), null]]);
    }
    expect(featuresAtTime(pristine, timePointYearMonthDay(1922, 12, 1))).toHaveLength(0);
    expect(topLevelIdsAtTime(pristine, START)).toEqual([KUWAIT, ZONE].sort());
    // 1969 年は始まりのファイルと同じ（クウェートと中立地帯がどちらも最上位で、境の 45 点を同じ頂点で引く）。
    expect(timeDigest(saved, BEFORE), `${whenText(BEFORE)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, BEFORE));
    expect(topLevelIdsAtTime(saved, BEFORE)).toEqual([KUWAIT, ZONE].sort());
    const kuwaitBeforeFeature = featureAtTime(saved, BEFORE, KUWAIT);
    const zoneBeforeFeature = featureAtTime(saved, BEFORE, ZONE);
    if (kuwaitBeforeFeature.kind !== FEATURE_KIND.Leaf || zoneBeforeFeature.kind !== FEATURE_KIND.Leaf) throw new Error('面ではない');
    const zoneIds = new Set(zoneBeforeFeature.shape.rings.flatMap((r) => r.vertexIds));
    expect(kuwaitBeforeFeature.shape.rings.flatMap((r) => r.vertexIds).filter((id) => zoneIds.has(id)), '1969 年 12 月 17 日の北の境の共有頂点').toHaveLength(45);
    // 1969 年 12 月 18 日: 面はクウェートと南の片の 2 つ。中立地帯は無い。
    const leavesAfter = featuresAtTime(saved, SPLIT).filter((f) => f.kind === FEATURE_KIND.Leaf);
    expect(leavesAfter.map((f) => f.attributes.name).sort()).toEqual([KUWAIT_NAME, SOUTH.name].sort());
    expect(featuresAtTime(saved, SPLIT).map((f) => f.attributes.name)).not.toContain(ZONE_NAME);
    const kuwaitAfterFeature = byName(saved, SPLIT, KUWAIT_NAME);
    const south = byName(saved, SPLIT, SOUTH.name);
    const saudi = byName(saved, SPLIT, SAUDI.name);
    expect(kuwaitAfterFeature.kindLabel).toBe(KUWAIT_KIND);
    // クウェートは最上位。南の片はサウジアラビアの下で、サウジアラビアは 1969 年 12 月 18 日からの集約地物（最上位）。
    expect(topLevelIdsAtTime(saved, SPLIT)).toEqual([String(kuwaitAfterFeature.id), String(saudi.id)].sort());
    expect(saudi.kind).toBe(FEATURE_KIND.Aggregate);
    expect(saudi.kindLabel).toBe(SAUDI.kind);
    expect(anchorSpans(saved, String(saudi.id)), 'サウジアラビアの錨').toEqual([[whenText(SPLIT), null]]);
    expect(childIdsAtTime(saved, SPLIT, asFeatureId(String(saudi.id)))).toEqual([String(south.id)]);
    expect(south.kindLabel).toBe(SOUTH.kind);
    expect(anchorSpans(saved, String(south.id)), '南の片の錨').toEqual([[whenText(SPLIT), null]]);
    // 残ったのは北の片（新しい地物の南の片は、分割の線より南）。
    const southRing = ringsOf(saved, SPLIT, south)[0]!;
    expect(southRing.reduce((s, p) => s + p[1], 0) / southRing.length, '南の片の頂点の緯度の平均').toBeLessThan(28.53);
    // 切り口: クウェートと南の片が共有する頂点は、どれも北緯 28.52〜28.54 度にあり、協定の点を結ぶ線のそば。
    if (kuwaitAfterFeature.kind !== FEATURE_KIND.Leaf || south.kind !== FEATURE_KIND.Leaf) throw new Error('面ではない');
    const southIds = new Set(south.shape.rings.flatMap((r) => r.vertexIds));
    const seamIds = [...new Set(kuwaitAfterFeature.shape.rings.flatMap((r) => r.vertexIds).filter((id) => southIds.has(id)))];
    const store = verticesAt(saved, toTimePoint(SPLIT)).byId;
    const seam = seamIds.map((id): LonLat => {
      const c = store.get(id)!.coordinate;
      return [c.lon, c.lat];
    });
    expect(seam.length, '切り口の共有頂点の数').toBeGreaterThanOrEqual(CUT.points.length - 2);
    const agreement = CLICKS.points.slice(1, -1);
    let seamDeviation = 0;
    for (const p of seam) {
      expect(p[1], '切り口の緯度').toBeGreaterThanOrEqual(28.52);
      expect(p[1], '切り口の緯度').toBeLessThanOrEqual(28.54);
      seamDeviation = Math.max(seamDeviation, distanceToPathDeg(p, CLICKS.points));
    }
    expect(seamDeviation, '切り口と協定の線のずれ（度）').toBeLessThan(CLICK_TOLERANCE_DEG);
    // 面積（地球上）: 1969 年の 2 つの和は 1969 年 12 月 18 日の 2 つの和と同じ。南側の部分と、クウェートが増えた
    // 分は、生成器の担当が shapely で測った値（clicks.json の areaKm2Approx）とおおよそ一致する。
    const kuwaitBefore = areaKm2(saved, BEFORE, kuwaitBeforeFeature);
    const zoneBefore = areaKm2(saved, BEFORE, zoneBeforeFeature);
    const kuwaitAfter = areaKm2(saved, SPLIT, kuwaitAfterFeature);
    const southAfter = areaKm2(saved, SPLIT, south);
    expect(Math.abs(kuwaitAfter + southAfter - (kuwaitBefore + zoneBefore)) / (kuwaitBefore + zoneBefore), '面積の和').toBeLessThan(0.001);
    expect(Math.abs(southAfter - CLICKS.areaKm2Approx.southHalf) / CLICKS.areaKm2Approx.southHalf, '南の片の面積').toBeLessThan(0.02);
    expect(Math.abs(kuwaitAfter - kuwaitBefore - CLICKS.areaKm2Approx.northHalf) / CLICKS.areaKm2Approx.northHalf, '北の片の面積').toBeLessThan(0.02);
    console.log(
      `[17-neutral-zone] 打った点 ${String(CUT.points.length)}（${String(CLICKS.points.length)} から間引き。間引きのずれ ${CUT.maxDeviationM.toFixed(1)} m）、` +
        `切り口と協定の線のずれの最大 ${(seamDeviation * 111).toFixed(2)} km ほど（${seamDeviation.toFixed(4)} 度）、協定の点 ${String(agreement.length)}、` +
        `地球の上の面積: 1969 年 12 月 17 日 クウェート ${kuwaitBefore.toFixed(0)} km²・中立地帯 ${zoneBefore.toFixed(0)} km²、` +
        `1969 年 12 月 18 日 クウェート ${kuwaitAfter.toFixed(0)} km²（増えた分 ${(kuwaitAfter - kuwaitBefore).toFixed(0)} km²）・南の片 ${southAfter.toFixed(0)} km²、` +
        `地物 ${String(saved.histories.length)}（id: ${saved.histories.map((h) => String(h.featureId)).join(' ')}）`,
    );
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
