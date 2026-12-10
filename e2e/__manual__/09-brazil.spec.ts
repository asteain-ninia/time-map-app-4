// マニュアルの見本 09「ブラジルの州と首都（1960 年・1977 年・1988 年）」の録画（手本は `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/09-brazil/sample.json`・`clicks.json` を替えた後も同じ）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/09-brazil.spec.ts
// 出力は `manual/dist/videos/09-brazil.webm` と動画の記録 `09-brazil.json`、前後のファイル
// `manual/out/09-brazil.gimoza` と `09-brazil-after.gimoza`。サイトは続けて `npm run manual:site`。
// 検査は、分割の後の境・連邦直轄区の輪と Natural Earth の境のずれの最大を標準出力に書く（見本のページに書く数）。
//
// 打つ点: `manual/samples/09-brazil/clicks.json`（Natural Earth の州の境の頂点。穴あけ 84 点、分断線 287 点と
// 255 点）を、`manual/tools/thin.ts`（Douglas-Peucker。残すのは元の点だけなので、点は境の上にある）で間引く。
// 進め役の方針で、1 本の分断線は面の外の両端を含めて 30 点まで、穴あけの輪も 30 点まで。間引いた線が面の外へ
// はみ出さないこと（線分が面の輪と交わらないこと）は、準備で始まりのファイルに照らして確かめる。
// 分断線の端: 押す位置は経度・緯度から計算するので、点はほぼその座標ちょうどに打たれる。三つの州の境の点（面の
// 外周の頂点で、隣の面と共有）をちょうど通る分断線で分割すると、隣の面との重なりが出て「空間的な重なりの解決」の
// 画面が出た（アプリの不具合の疑い。報告に書いた）。そこで見本 03 と同じく、分断線は外周の頂点を通らず辺を横切る
// ようにする: 間引いた境の両端（三つの州の境の点と、国境・州境の点）は押さず、面の外の点から 2 番目の点へ直接
// つなぐ。切り口の端は三つの州の境の点から 0.2〜2.2 km ずれる（準備で、入る線・出る線が外周の辺をちょうど 1 本
// 横切り、外周の頂点から 100 m 以上離れていることを確かめる）。
//
// 筋書き（`manual/samples/09-brazil/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを開き、1950 年を表示し、ゴイアス・マットグロッソ・リオデジャネイロが
//         入る縮尺にする（定義の「最大ズーム倍率」は 1000 倍）。地図の［深さ］を 1 にし、一覧の高さを縮める。
//   録画: 1950 年の姿 → 鍵を開ける → 1960 年へ、首都の点をブラジリアへ動かす → 連邦直轄区へ寄り、穴あけで
//         ゴイアスに穴をあけて連邦直轄区を作る → 1977 年へ、マットグロッソを分割して南マットグロッソを作る
//         （北が元のまま）→ 1988 年へ、ゴイアスを分割してトカンチンスを作る（南が元のまま）→ 全体へ戻り、
//         1950 年と 1988 年を見比べる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、地物 7 つ、首都の点の 1950 年と 1960 年の位置、連邦直轄区と
//         ゴイアスの穴が同じ位置の輪（いまの穴あけは頂点を共有させない。B281）、2 本の切り口を両側の片が共有し、
//         端が三つの州の境の点のそば、1950 年は始まりのファイルと同じ、データ整合性チェックの食い違いが 0。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test, type Locator } from '@playwright/test';

import { readSourceText } from '../../src/test-support/read-source-text';
import { FEATURE_KIND, type Feature } from '../../src/domain/feature';
import { asFeatureId, type VertexId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { PIECE_DIRECTION, type PieceDirection } from '../../src/domain/knife/piece-summary';
import { RING_KIND } from '../../src/domain/ring';
import { timePointYear } from '../../src/domain/time/time-point';
import { KNIFE_DIRECTION_LABEL, KNIFE_STRINGS } from '../../src/ui/knife/strings';
import { verticesAt } from '../../src/ui/live-lookup';
import { maxDeviationM, ringSelfCrosses, segmentsCross, thinPath, thinRing, type LonLat } from '../../manual/tools/thin';
import { liveCamera, openDepthOptions, type WorldPos } from '../helpers';
import { recordScenario, type ScenarioContext } from './recorder';
import {
  childIdsAtYear,
  expectSampleFileClean,
  featuresAtYear,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readProjectFile,
  readSavedSample,
  sampleStartIn,
  setListHeight,
  yearDigest,
} from './sample';
import { jumpYear, saveAsFromMenu, unlockEditing, yearText } from './steps';

const SAMPLE_ID = '09-brazil';
const SAVED_FILE = '09-brazil-after.gimoza';
const BRAZIL = 'brazil';
const GOIAS = 'goias';
const MATO_GROSSO = 'mato-grosso';
const CAPITAL = 'capital';
const START = 1950;
const CAPITAL_MOVED = 1960;
const MS_SPLIT = 1977;
const TO_SPLIT = 1988;
const NEW_FEATURES = {
  federalDistrict: { name: '連邦直轄区', kind: '連邦直轄区' },
  matoGrossoDoSul: { name: '南マットグロッソ', kind: '州' },
  tocantins: { name: 'トカンチンス', kind: '州' },
} as const;
/** 首都の点の元の位置（リオデジャネイロ。Natural Earth の点）と、動かす先（ブラジリア。scenario.md）。 */
const RIO = { lon: -43.212117, lat: -22.907308 } as const;
const BRASILIA = { lon: -47.917998, lat: -15.781394 } as const;
/** 地図の縮尺（1 度あたりの画素）と真ん中。全体・連邦直轄区・2 本の分断線。 */
const VIEW = {
  whole: { center: { lon: -50.5, lat: -16.5 }, pxPerDeg: 36 },
  federalDistrict: { center: { lon: -47.8, lat: -15.78 }, pxPerDeg: 350 },
  cutMatoGrosso: { center: { lon: -55.4, lat: -18.0 }, pxPerDeg: 140 },
  cutGoias: { center: { lon: -48.35, lat: -12.85 }, pxPerDeg: 140 },
  /** 最後に見比べる全体（北のトカンチンスから南の南マットグロッソまで）。 */
  after: { center: { lon: -51.5, lat: -14.5 }, pxPerDeg: 30 },
} as const;
/** 分割・穴あけで最初に押して面を選ぶ所（どれも分断線や穴から離れた面の内側）。 */
const PICK = {
  goiasNearDf: { lon: -48.6, lat: -15.8 },
  matoGrosso: { lon: -55.4, lat: -17.0 },
  goiasNearCut: { lon: -48.35, lat: -13.9 },
} as const;
/** 切り口の端と、三つの州の境の点（`clicks.json` の分断線の端）の間に許す距離（度）。 */
const END_TOLERANCE_DEG = 0.05;

interface CutClicks {
  readonly points: LonLat[];
  readonly outsideStart: LonLat;
  readonly outsideEnd: LonLat;
}
const CLICKS = JSON.parse(
  readSourceText(join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'manual', 'samples', SAMPLE_ID, 'clicks.json')),
) as { readonly federalDistrict: { readonly points: LonLat[] }; readonly cuts: readonly [CutClicks, CutClicks] };
/** 穴あけの輪は 30 点まで。隣の点とは 1.5 km（寄った縮尺で 5 画素ほど）以上離す。 */
const DF_RING = thinRing(CLICKS.federalDistrict.points, { maxPoints: 30, minSpacingM: 1500 });
/** 分断線は両端の面の外の 2 点を足して 30 点まで。隣の点とは 6 km（8 画素ほど）以上離す。 */
const CUTS = CLICKS.cuts.map((cut) => {
  const thinned = thinPath(cut.points, { maxPoints: 28, minSpacingM: 6000 });
  // 両端（外周の頂点）は押さない（ファイルの頭の注釈）。
  return { ...cut, thinned, clicks: [cut.outsideStart, ...thinned.points.slice(1, -1), cut.outsideEnd] };
});
/** 分断線の入る線・出る線と、面の外周の頂点の間に置く距離（m）。 */
const CUT_VERTEX_CLEARANCE_M = 100;

const asWorld = (p: LonLat): WorldPos => ({ lon: p[0], lat: p[1] });

/** その年の地物（無ければ落とす）。 */
function featureAt(project: DomainProject, year: number, id: string): Feature {
  const found = featuresAtYear(project, year).find((f) => String(f.id) === id);
  if (found === undefined) throw new Error(`${yearText(year)}に ${id} が居ない`);
  return found;
}

/** 面の輪（種類ごと）の座標。 */
function ringsAt(project: DomainProject, year: number, feature: Feature, kind: (typeof RING_KIND)[keyof typeof RING_KIND]): LonLat[][] {
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(feature.id)} が面ではない`);
  const store = verticesAt(project, timePointYear(year)).byId;
  return feature.shape.rings
    .filter((r) => r.kind === kind)
    .map((r) =>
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

/** 線分 a-b が、輪のどれかの辺と交わるか。 */
function crossesRings(a: LonLat, b: LonLat, rings: readonly (readonly LonLat[])[]): boolean {
  return rings.some((ring) => ring.some((p, i) => segmentsCross(a, b, p, ring[(i + 1) % ring.length]!)));
}

function spans(project: DomainProject, id: string): [number, number | null][] {
  const history = project.histories.find((h) => String(h.featureId) === id);
  if (history === undefined) throw new Error(`${id} の歴史が無い`);
  return history.series.entries.map((e) => [e.start.year, e.end === null ? null : e.end.year]);
}

/**
 * 地図を `center` へ寄せ、1 度あたり `pxPerDeg` 画素ほどにする（区間の中。ホイールと引く操作だけ）。
 * 寄せる所が地図の外なら地図の真ん中で離れて入れ、寄せる所を真ん中へ引き、真ん中でホイールを回す。
 * 「選択」の道具で行う（面の上を引いても地図が動く）。
 */
async function moveView(ctx: ScenarioContext, center: WorldPos, pxPerDeg: number, label: string): Promise<void> {
  const { page } = ctx;
  const map = await page.getByTestId('map-input-layer').boundingBox();
  if (map === null) throw new Error('地図が無い');
  const middle = { x: map.x + map.width / 2, y: map.y + map.height / 2 };
  const margin = 60;
  const onMap = (p: { x: number; y: number }) =>
    p.x > map.x + margin && p.x < map.x + map.width - margin && p.y > map.y + margin && p.y < map.y + map.height - margin;
  await ctx.glide(middle, { label });
  for (let turn = 0; !onMap(await ctx.mapPoint(center)); turn += 1) {
    if (turn >= 30) throw new Error('離れても寄せる所が地図に入らない');
    await page.mouse.wheel(0, 120);
    await ctx.pause(250);
  }
  await ctx.drag(await ctx.mapPoint(center), middle, { ms: 1000 });
  let lastDirection = 0;
  for (let turn = 0; turn < 40; turn += 1) {
    const zoom = (await liveCamera(page)).zoom;
    if (zoom <= pxPerDeg * 1.2 && zoom >= pxPerDeg / 1.2) break;
    const direction = zoom < pxPerDeg ? -1 : 1;
    if (lastDirection !== 0 && direction !== lastDirection) break;
    lastDirection = direction;
    await page.mouse.wheel(0, direction * 120);
    await ctx.pause(250);
  }
  await ctx.pause(600);
}

/** 点を順に押す（面を選んだ後の、穴あけの輪や分断線の点）。最初の 1 点にだけ名前を付ける。 */
async function clickPoints(ctx: ScenarioContext, points: readonly LonLat[], label: string): Promise<void> {
  for (const [i, p] of points.entries()) {
    await ctx.click(await ctx.mapPoint(asWorld(p)), i === 0 ? { label, ms: 300 } : { ms: 250 });
  }
}

/** 新しい地物の欄に名前と種別を入れて保存する。 */
async function nameNewFeature(ctx: ScenarioContext, value: { name: string; kind: string }): Promise<void> {
  const form = ctx.page.getByTestId('add-property-form');
  await expect(form).toBeVisible();
  await ctx.type(ctx.page.getByTestId('add-name'), value.name, { label: `名前に${value.name}` });
  await ctx.type(ctx.page.getByTestId('add-kind-label'), value.kind, { label: `種別に${value.kind}` });
  await ctx.click(ctx.page.getByTestId('add-save'), { label: '保存' });
  await expect(form).toHaveCount(0);
  await expectNoConflict(ctx);
}

/** 分割: 面を選び、分断線の点（面の外の端・間引いた境の点・面の外の端）を打ち、継承先を選んで、新しい片に名前を付ける。 */
async function split(
  ctx: ScenarioContext,
  pick: WorldPos,
  cut: (typeof CUTS)[number],
  keep: PieceDirection,
  value: { name: string; kind: string },
): Promise<void> {
  const { page } = ctx;
  await ctx.click(page.getByTestId('tool-edit.knife'), { label: '分割の道具' });
  await ctx.click(await ctx.mapPoint(pick), { label: '分割する面を選ぶ' });
  await clickPoints(ctx, cut.clicks, '分断線の点を順に打つ');
  await ctx.pause(600);
  await ctx.click(page.getByTestId('knife-confirm-cut'), { label: '分断線を確定' });
  const dialog = page.getByTestId('knife-inheritor-dialog');
  await expect(dialog).toBeVisible();
  const choices: Locator = dialog.locator('[data-testid^="knife-choose-"]');
  await expect(choices).toHaveCount(2);
  await ctx.pause(1500);
  // 選ぶ札は「番号（方角・面積）」（`KNIFE_STRINGS.pieceLabel`）。方角で引く。
  const direction = KNIFE_DIRECTION_LABEL[keep];
  const pattern = KNIFE_STRINGS.pieceLabel(0, direction, '@').slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('@', '.*');
  const choice = choices.filter({ hasText: new RegExp(`^\\d+${pattern}$`) });
  await expect(choice).toHaveCount(1);
  await ctx.click(choice, { label: `${direction}の片を継承先に選ぶ` });
  await expect(page.getByTestId('knife-inherit-sentence')).toContainText(KNIFE_STRINGS.pieceLabel(0, direction, null).slice(1, -1));
  await ctx.pause(1500);
  await ctx.click(page.getByTestId('knife-confirm-inheritor'), { label: '継承先を確定' });
  await expect(dialog).toHaveCount(0);
  await nameNewFeature(ctx, value);
  await ctx.pause(1500);
}

/** 確定の後に「空間的な重なりの解決」の画面が出ていないこと（出たら、すり替えずにそこで落ちる）。 */
async function expectNoConflict(ctx: ScenarioContext): Promise<void> {
  await ctx.pause(300);
  await expect(ctx.page.getByTestId('conflict-modal-root'), '空間的な重なりの解決の画面が出ていない').toHaveCount(0);
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    // 点を 90 ほど打つので、録画の project の上限（5 分）を広げる。
    test.setTimeout(600_000);
    await openSample(page, files, { sampleId: SAMPLE_ID, year: START });
    // 間引いた点が面の外へはみ出さないか、始まりのファイルに照らして確かめる。
    const pristine = readProjectFile(sampleStartIn(files, SAMPLE_ID).pristinePath);
    const goias = ringsAt(pristine, START, featureAt(pristine, START, GOIAS), RING_KIND.Territory);
    const matoGrosso = ringsAt(pristine, START, featureAt(pristine, START, MATO_GROSSO), RING_KIND.Territory);
    expect(DF_RING.points.length, '穴あけの点の数').toBeLessThanOrEqual(30);
    expect(ringSelfCrosses(DF_RING.points), '間引いた連邦直轄区の輪が自分と交わらない').toBe(false);
    for (const [i, p] of DF_RING.points.entries()) {
      expect(goias.some((r) => insideRing(p, r)), `穴あけの点 ${String(i)} がゴイアスの内側`).toBe(true);
      expect(crossesRings(p, DF_RING.points[(i + 1) % DF_RING.points.length]!, goias), `穴あけの辺 ${String(i)} がゴイアスの外周と交わらない`).toBe(false);
    }
    const checks: { readonly cut: (typeof CUTS)[number]; readonly face: LonLat[][] }[] = [
      { cut: CUTS[0]!, face: matoGrosso },
      { cut: CUTS[1]!, face: goias },
    ];
    for (const [k, { cut, face }] of checks.entries()) {
      expect(cut.clicks.length, `分断線 ${String(k)} の点の数`).toBeLessThanOrEqual(30);
      expect(face.some((r) => insideRing(cut.outsideStart, r)) || face.some((r) => insideRing(cut.outsideEnd, r)), `分断線 ${String(k)} の両端が面の外`).toBe(false);
      const pts = cut.clicks;
      for (let i = 0; i + 1 < pts.length; i += 1) {
        const edgesCrossed = face.reduce((n, r) => n + r.filter((p, j) => segmentsCross(pts[i]!, pts[i + 1]!, p, r[(j + 1) % r.length]!)).length, 0);
        const outer = i === 0 || i + 2 === pts.length;
        expect(edgesCrossed, `分断線 ${String(k)} の辺 ${String(i)} が面の外周を横切る数`).toBe(outer ? 1 : 0);
        expect(crossesRings(pts[i]!, pts[i + 1]!, [DF_RING.points]), `分断線 ${String(k)} の辺 ${String(i)} が連邦直轄区と交わらない`).toBe(false);
        if (outer) {
          const nearest = Math.min(...face.flat().map((q) => distanceToSegmentM(q, pts[i]!, pts[i + 1]!)));
          expect(nearest, `分断線 ${String(k)} の入る線・出る線と外周の頂点の距離（m）`).toBeGreaterThan(CUT_VERTEX_CLEARANCE_M);
        }
      }
    }
    await frameMapAt(page, VIEW.whole.center, VIEW.whole.pxPerDeg);
    // 地図の［深さ］を 1 にして、全体の縮尺でもブラジルの下の州を色分けして見せる（既定の 0 では、集約地物
    // 「ブラジル」が灰色の 1 つの面に見える）。
    await openDepthOptions(page);
    await page.getByTestId('global-depth-slider').fill('1');
    await expect(page.getByTestId('global-depth-readout')).toContainText('1');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('option-depth-button')).toHaveAttribute('aria-expanded', 'false');
    // 一覧は 7 行あれば足りる。「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 175);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const selectTool = page.getByTestId('tool-edit.select');
    const row = (id: string) => page.getByTestId(`feature-list-item-${id}`);

    // 1. 1950 年の姿（ブラジルの下にゴイアスとマットグロッソ、首都はリオデジャネイロ）。
    ctx.mark(`${yearText(START)}の姿`);
    await ctx.pause(2000);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(500);

    // 2. 1960 年: 首都の点をブラジリアへ動かす。
    await jumpYear(ctx, CAPITAL_MOVED, { label: `${yearText(CAPITAL_MOVED)}へ` });
    await ctx.pause(800);
    // 選んでいない点は［✥ 動かす］で引いても動かない（2026-12-10 に確かめた）。先に地図で押して選ぶ。
    await ctx.click(await ctx.mapPoint(RIO), { label: '地図で首都の点を選ぶ' });
    await expect(page.getByTestId('app-active-feature')).toHaveText(CAPITAL);
    await ctx.pause(800);
    await ctx.click(page.getByTestId('tool-edit.move'), { label: '動かすの道具' });
    await ctx.drag(await ctx.mapPoint(RIO), await ctx.mapPoint(BRASILIA), { label: '首都の点をブラジリアへ引く', ms: 2200 });
    await ctx.pause(1200);

    // 3. 連邦直轄区へ寄り、穴あけでゴイアスに穴をあける。
    await ctx.click(selectTool, { label: '選択の道具' });
    await ctx.press('Escape');
    await moveView(ctx, VIEW.federalDistrict.center, VIEW.federalDistrict.pxPerDeg, '連邦直轄区の辺りへ寄る');
    await ctx.click(page.getByTestId('tool-edit.drill'), { label: '穴あけの道具' });
    await ctx.click(await ctx.mapPoint(PICK.goiasNearDf), { label: 'ゴイアスを選ぶ' });
    await expect(page.getByTestId('option-bar-stage')).toHaveText('手順 2/3');
    await clickPoints(ctx, DF_RING.points, '連邦直轄区の境の点を順に打つ');
    await ctx.pause(600);
    await ctx.click(page.getByTestId('drill-confirm'), { label: '穴あけを確定' });
    await expectNoConflict(ctx);
    await nameNewFeature(ctx, NEW_FEATURES.federalDistrict);
    await ctx.pause(1500);

    // 4. 1977 年: マットグロッソを分割する（北の片が元のまま）。
    await ctx.click(selectTool, { label: '選択の道具' });
    await ctx.press('Escape');
    await jumpYear(ctx, MS_SPLIT, { label: `${yearText(MS_SPLIT)}へ` });
    await moveView(ctx, VIEW.cutMatoGrosso.center, VIEW.cutMatoGrosso.pxPerDeg, 'マットグロッソの南へ動く');
    await split(ctx, PICK.matoGrosso, CUTS[0]!, PIECE_DIRECTION.North, NEW_FEATURES.matoGrossoDoSul);

    // 5. 1988 年: ゴイアスを分割する（南の片が元のまま）。
    await ctx.click(selectTool, { label: '選択の道具' });
    await ctx.press('Escape');
    await jumpYear(ctx, TO_SPLIT, { label: `${yearText(TO_SPLIT)}へ` });
    await moveView(ctx, VIEW.cutGoias.center, VIEW.cutGoias.pxPerDeg, 'ゴイアスの北へ動く');
    await split(ctx, PICK.goiasNearCut, CUTS[1]!, PIECE_DIRECTION.South, NEW_FEATURES.tocantins);

    // 6. 全体へ戻り、1950 年と 1988 年を見比べる。
    await ctx.click(selectTool, { label: '選択の道具' });
    await ctx.press('Escape');
    await moveView(ctx, VIEW.after.center, VIEW.after.pxPerDeg, '全体へ戻る');
    await ctx.pause(1500);
    await jumpYear(ctx, START, { label: `${yearText(START)}へ戻る` });
    await expect(row(GOIAS)).toBeVisible();
    await ctx.pause(2500);
    await jumpYear(ctx, TO_SPLIT, { label: `${yearText(TO_SPLIT)}へ進む` });
    await ctx.pause(2500);

    // 7. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(yearText(TO_SPLIT));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // 地物は 7 つ。新しい 3 つは名前で引く。
    expect(saved.histories).toHaveLength(7);
    const byName = (year: number, name: string): Feature => {
      const found = featuresAtYear(saved, year).filter((f) => f.attributes.name === name);
      expect(found, `${yearText(year)}の ${name}`).toHaveLength(1);
      return found[0]!;
    };
    const df = byName(CAPITAL_MOVED, NEW_FEATURES.federalDistrict.name);
    const ms = byName(MS_SPLIT, NEW_FEATURES.matoGrossoDoSul.name);
    const to = byName(TO_SPLIT, NEW_FEATURES.tocantins.name);
    // データ整合性チェックの食い違い 0 ほか。穴あけの継ぎ目は頂点を共有しない（B281）ので、その分だけ除く。
    expectSampleFileClean(report, [{ year: CAPITAL_MOVED, sourceId: GOIAS, newId: String(df.id), vertexCount: DF_RING.points.length }]);
    // 新しい地物の始まりの年・種別・上位領域。
    for (const [f, year, value] of [
      [df, CAPITAL_MOVED, NEW_FEATURES.federalDistrict],
      [ms, MS_SPLIT, NEW_FEATURES.matoGrossoDoSul],
      [to, TO_SPLIT, NEW_FEATURES.tocantins],
    ] as const) {
      expect(spans(saved, String(f.id)), `${value.name}の錨`).toEqual([[year, null]]);
      expect(f.kindLabel).toBe(value.kind);
    }
    expect(childIdsAtYear(saved, TO_SPLIT, asFeatureId(BRAZIL))).toEqual([GOIAS, MATO_GROSSO, String(df.id), String(ms.id), String(to.id)].sort());
    // 首都の点: 1950 年はリオデジャネイロ、1960 年はブラジリア（引いた先は経度・緯度から計算するので、ほぼその座標ちょうどになる）。
    expect(spans(saved, CAPITAL).map((s) => s[0])).toEqual([START, CAPITAL_MOVED]);
    const capitalAt = (year: number) => {
      const f = featureAt(saved, year, CAPITAL);
      if (f.kind !== FEATURE_KIND.Point) throw new Error('首都が点情報ではない');
      return verticesAt(saved, timePointYear(year)).byId.get(f.vertexId)!.coordinate;
    };
    expect(Math.hypot(capitalAt(START).lon - RIO.lon, capitalAt(START).lat - RIO.lat), "リオデジャネイロからのずれ（度）").toBeLessThan(1e-5);
    expect(Math.hypot(capitalAt(CAPITAL_MOVED).lon - BRASILIA.lon, capitalAt(CAPITAL_MOVED).lat - BRASILIA.lat), 'ブラジリアからのずれ（度）').toBeLessThan(0.1);
    // 連邦直轄区: 打った点の輪。ゴイアスの 1960 年の錨に、同じ位置の穴がある（頂点は共有しない。B281）。
    const dfRing = ringsAt(saved, CAPITAL_MOVED, df, RING_KIND.Territory);
    expect(dfRing).toHaveLength(1);
    expect(dfRing[0]).toHaveLength(DF_RING.points.length);
    const key = (p: LonLat): string => `${p[0].toFixed(9)},${p[1].toFixed(9)}`;
    const holes = ringsAt(saved, CAPITAL_MOVED, featureAt(saved, CAPITAL_MOVED, GOIAS), RING_KIND.Hole);
    expect(holes).toHaveLength(1);
    expect(holes[0]!.map(key).sort(), 'ゴイアスの穴と連邦直轄区が同じ位置').toEqual(dfRing[0]!.map(key).sort());
    const dfDeviation = Math.max(
      maxDeviationM(CLICKS.federalDistrict.points, dfRing[0]!, true),
      maxDeviationM(dfRing[0]!, CLICKS.federalDistrict.points, true),
    );
    // 分割の後の境: 両側の片が頂点を共有し、端は三つの州の境の点のそば。Natural Earth の境とのずれを測る。
    const seam = (year: number, a: Feature, b: Feature, cut: (typeof CUTS)[number]) => {
      if (a.kind !== FEATURE_KIND.Leaf || b.kind !== FEATURE_KIND.Leaf) throw new Error('片が面ではない');
      const store = verticesAt(saved, timePointYear(year)).byId;
      const ring = a.shape.rings.find((r) => r.kind === RING_KIND.Territory)!.vertexIds;
      const other = new Set(b.shape.rings.flatMap((r) => r.vertexIds));
      // a の外周を、共有する頂点がひと続きになるように回して、切り口の線（共有する頂点の列）を取り出す。
      const start = ring.findIndex((id, i) => other.has(id) && !other.has(ring[(i - 1 + ring.length) % ring.length]!));
      const rotated: VertexId[] = [...ring.slice(start), ...ring.slice(0, start)];
      const path = rotated.slice(0, rotated.findIndex((id) => !other.has(id)));
      const coords = path.map((id): LonLat => {
        const c = store.get(id)!.coordinate;
        return [c.lon, c.lat];
      });
      expect(coords.length, `${yearText(year)}の切り口の頂点`).toBeGreaterThanOrEqual(cut.thinned.points.length);
      const ends = [coords[0]!, coords[coords.length - 1]!];
      const near = (p: LonLat, q: LonLat) => Math.hypot(p[0] - q[0], p[1] - q[1]) < END_TOLERANCE_DEG;
      const first = cut.points[0]!;
      const last = cut.points[cut.points.length - 1]!;
      const forward = near(ends[0]!, first) && near(ends[1]!, last);
      expect(forward || (near(ends[0]!, last) && near(ends[1]!, first)), `${yearText(year)}の切り口の端が境の端の点のそば`).toBe(true);
      const [atFirst, atLast] = forward ? ends : [ends[1]!, ends[0]!];
      return {
        deviationM: Math.max(maxDeviationM(cut.points, coords, false), maxDeviationM(coords, cut.points, false)),
        endOffsetsM: [distanceToSegmentM(atFirst!, first, first), distanceToSegmentM(atLast!, last, last)],
      };
    };
    const msSeam = seam(MS_SPLIT, featureAt(saved, MS_SPLIT, MATO_GROSSO), ms, CUTS[0]!);
    const toSeam = seam(TO_SPLIT, featureAt(saved, TO_SPLIT, GOIAS), to, CUTS[1]!);
    // 元の地物が残ったのは北（マットグロッソ）と南（ゴイアス）の片。
    const meanLat = (rings: LonLat[][]) => rings[0]!.reduce((s, p) => s + p[1], 0) / rings[0]!.length;
    expect(meanLat(ringsAt(saved, MS_SPLIT, featureAt(saved, MS_SPLIT, MATO_GROSSO), RING_KIND.Territory))).toBeGreaterThan(
      meanLat(ringsAt(saved, MS_SPLIT, ms, RING_KIND.Territory)),
    );
    expect(meanLat(ringsAt(saved, TO_SPLIT, featureAt(saved, TO_SPLIT, GOIAS), RING_KIND.Territory))).toBeLessThan(
      meanLat(ringsAt(saved, TO_SPLIT, to, RING_KIND.Territory)),
    );
    // 1950 年は始まりのファイルと同じ。
    expect(yearDigest(saved, START), `${yearText(START)}の姿が始まりのファイルと同じ`).toBe(yearDigest(pristine, START));
    console.log(
      `[09-brazil] 打った点: 連邦直轄区 ${String(DF_RING.points.length)}（84 から）、分断線 ${String(CUTS[0]!.clicks.length)}（289 から）と ${String(CUTS[1]!.clicks.length)}（257 から）。` +
        `Natural Earth の境とのずれの最大: 連邦直轄区 ${(dfDeviation / 1000).toFixed(2)} km、` +
        `マットグロッソと南マットグロッソ ${(msSeam.deviationM / 1000).toFixed(2)} km（切り口の端と境の端の点の距離 ${msSeam.endOffsetsM.map((m) => (m / 1000).toFixed(2)).join('・')} km）、` +
        `ゴイアスとトカンチンス ${(toSeam.deviationM / 1000).toFixed(2)} km（同じく ${toSeam.endOffsetsM.map((m) => (m / 1000).toFixed(2)).join('・')} km）`,
    );
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
