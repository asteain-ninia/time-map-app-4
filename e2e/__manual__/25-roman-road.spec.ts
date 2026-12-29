// マニュアルの見本 25「アッピア街道の延伸」の録画（手本は `15-berlin.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/25-roman-road/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/25-roman-road.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/25-roman-road.webm` と動画の記録 `25-roman-road.json`、前後のファイル
// `manual/out/25-roman-road.gimoza` と `25-roman-road-after.gimoza`。サイトは続けて `npm run manual:site`。
// 検査は、年ごとの街道の長さを標準出力に書く（見本のページに書く数）。
//
// 延伸は 1 本の線情報に頂点を追加して記録する。線の端の先へ頂点を追加する操作は無いので、端の頂点を次の町へ
// ドラッグし、最後の辺の中点を元の端の町へドラッグする（現状.md の B899）。
// 同じ操作を `src/ui/manual-roman-road.test.tsx` が jsdom で通している。
//
// 筋書きと、保存したファイルで確かめることは `manual/samples/25-roman-road/scenario.md`。

import { expect } from '@playwright/test';

import { FEATURE_KIND } from '../../src/domain/feature';
import { createGeoParams } from '../../src/domain/geo/geo-params';
import { lineLengthKm } from '../../src/domain/geo/geodesy';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYear } from '../../src/domain/time/time-point';
import { verticesAt } from '../../src/ui/live-lookup';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import type { WorldPos } from '../helpers';
import { pickTool } from './edit-steps';
import { drawShape, featureVertexIds } from './ops';
import { recordScenario, type ScenarioContext } from './recorder';
import {
  anchorSpans,
  expectSampleFileClean,
  featureAtTime,
  featuresAtTime,
  frameMapAt,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  timeDigest,
} from './sample';
import { jumpYear, moveMapTo, saveAsFromMenu, unlockEditing } from './steps';
import { whenText } from './when';

const SAMPLE_ID = '25-roman-road';
const SAVED_FILE = '25-roman-road-after.gimoza';
/** `sample.json` の線情報と、録画の中で追加する線情報。 */
const APPIA = 'via-appia';
const TRAIANA = { name: 'トラヤヌス街道', kind: '街道' } as const;
/** 町と、始まりの道筋の頂点（`sample.json` の座標）。 */
const ROME = { lon: 12.482778, lat: 41.893333 } as const;
const TARRACINA = { lon: 13.25, lat: 41.283333 } as const;
const FORMIAE = { lon: 13.616667, lat: 41.266667 } as const;
const CAPUA = { lon: 14.25, lat: 41.083333 } as const;
const BENEVENTUM = { lon: 14.783333, lat: 41.133333 } as const;
const VENUSIA = { lon: 15.814786, lat: 40.961769 } as const;
const TARENTUM = { lon: 17.243056, lat: 40.471111 } as const;
const BRUNDISIUM = { lon: 17.933333, lat: 40.633333 } as const;
const CANUSIUM = { lon: 16.066667, lat: 41.216667 } as const;
const BARIUM = { lon: 16.866667, lat: 41.125278 } as const;
/** 建設の年と、延びた年。 */
const BUILT = -312;
const TO_VENUSIA = -291;
const TO_TARENTUM = -281;
const TO_BRUNDISIUM = -264;
const TRAJAN = 109;
/** 年ごとの街道の頂点。 */
const PATH_BUILT = [ROME, TARRACINA, FORMIAE, CAPUA];
const PATH_VENUSIA = [...PATH_BUILT, BENEVENTUM, VENUSIA];
const PATH_TARENTUM = [...PATH_VENUSIA, TARENTUM];
const PATH_BRUNDISIUM = [...PATH_TARENTUM, BRUNDISIUM];
/** 地図の真ん中と、街道の全体が入る幅・高さ（度）。 */
const VIEW_CENTER = { lon: 15.2, lat: 41.2 } as const;
const VIEW_WIDTH_DEG = 6.6;
const VIEW_HEIGHT_DEG = 2.6;
/**
 * トラヤヌス街道を描くときの中心と縮尺（1 度あたりの画素数）。カヌシウムとウェヌシアは約 0.36 度しか
 * 離れていないため、吸着の範囲（50 画素）に入らない縮尺まで拡大する（`moveMapTo` は 1.2 倍までの誤差を許容する）。
 */
const TRAIANA_CENTER = { lon: 16.36, lat: 40.9 } as const;
const TRAIANA_ZOOM = 200;
/** 頂点の位置のずれとして許す距離（度。全体の縮尺で 2 画素ほど）。 */
const CLICK_TOLERANCE_DEG = 0.02;

const middle = (a: WorldPos, b: WorldPos): WorldPos => ({ lon: (a.lon + b.lon) / 2, lat: (a.lat + b.lat) / 2 });
/** 街道を選ぶために押す所（ローマの近くの辺の上。町の点から離れている）。 */
const APPIA_PICK = middle(ROME, TARRACINA);

/** ［◇ 頂点］で `from` から `to` までドラッグし、結果の文を確かめる。 */
async function dragVertex(ctx: ScenarioContext, from: WorldPos, to: WorldPos, result: string, label: string): Promise<void> {
  await ctx.drag(await ctx.mapPoint(from), await ctx.mapPoint(to), { label, ms: 1200 });
  await expect(ctx.page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(result));
  await ctx.pause(1200);
}

/** 線の頂点の座標。 */
function lineOf(project: DomainProject, year: number, id: string): WorldPos[] {
  const f = featureAtTime(project, year, id);
  if (f.kind !== FEATURE_KIND.Line) throw new Error(`${id} が線ではない`);
  const store = verticesAt(project, timePointYear(year)).byId;
  return f.vertexIds.map((v) => store.get(v)!.coordinate);
}

function expectPath(project: DomainProject, year: number, id: string, points: readonly WorldPos[]): void {
  const got = lineOf(project, year, id);
  expect(got, `${whenText(year)}の ${id} の頂点の数`).toHaveLength(points.length);
  for (const [i, p] of points.entries()) {
    expect(Math.hypot(got[i]!.lon - p.lon, got[i]!.lat - p.lat), `${whenText(year)}の ${id} の頂点 ${String(i)} のずれ（度）`).toBeLessThan(CLICK_TOLERANCE_DEG);
  }
}

/** 線の長さ（km。アプリの長さの欄と同じ関数・同じ設定の楕円体）。 */
function lengthKm(project: DomainProject, year: number, id: string): number {
  const settings = project.uiSettings.project;
  if (settings === undefined) throw new Error('設定が無い');
  return lineLengthKm(lineOf(project, year, id), createGeoParams(settings.equatorLengthKm, settings.flattening));
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openSample(page, files, { sampleId: SAMPLE_ID, year: BUILT });
    const map = await page.getByTestId('map-input-layer').boundingBox();
    if (map === null) throw new Error('地図が無い');
    await frameMapAt(page, VIEW_CENTER, Math.min(map.width / VIEW_WIDTH_DEG, map.height / VIEW_HEIGHT_DEG));
    // 「選んだ地物」の欄を広くして、長さの行が収まるようにする。
    await setListHeight(page, 210);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const lengthRow = page.getByTestId('length-row');
    const mapBox = await page.getByTestId('map-input-layer').boundingBox();
    if (mapBox === null) throw new Error('地図が無い');
    const wholeZoom = Math.min(mapBox.width / VIEW_WIDTH_DEG, mapBox.height / VIEW_HEIGHT_DEG);

    // 1. 紀元前 312 年の姿。鍵を開け、街道を選んで長さを見せる。
    ctx.mark(`${whenText(BUILT)}の姿`);
    await ctx.pause(2500);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(APPIA_PICK), { label: '地図でアッピア街道を選ぶ' });
    await expect(active).toHaveText(APPIA);
    ctx.mark('街道の長さを見せる');
    await ctx.scrollUntilVisible(lengthRow, panelBody);
    await ctx.pause(2000);

    // 2. 紀元前 291 年: ウェヌシアまで。端の頂点を動かし、辺の中点をカプアとベネウェントゥムへ。
    await jumpYear(ctx, TO_VENUSIA, { label: `${whenText(TO_VENUSIA)}へ` });
    await ctx.pause(1200);
    await pickTool(ctx, 'edit.vertex', { label: '頂点の道具' });
    await ctx.pause(1500);
    await dragVertex(ctx, CAPUA, VENUSIA, COMMAND_LABEL_TEXT.vertexMove, '端の頂点をカプアからウェヌシアへ');
    await dragVertex(ctx, middle(FORMIAE, VENUSIA), CAPUA, COMMAND_LABEL_TEXT.vertexAdd, '辺の中点をカプアへ');
    await dragVertex(ctx, middle(CAPUA, VENUSIA), BENEVENTUM, COMMAND_LABEL_TEXT.vertexAdd, '辺の中点をベネウェントゥムへ');

    // 3. 紀元前 281 年: タレントゥムまで。
    await jumpYear(ctx, TO_TARENTUM, { label: `${whenText(TO_TARENTUM)}へ` });
    await ctx.pause(1000);
    await dragVertex(ctx, VENUSIA, TARENTUM, COMMAND_LABEL_TEXT.vertexMove, '端の頂点をウェヌシアからタレントゥムへ');
    await dragVertex(ctx, middle(BENEVENTUM, TARENTUM), VENUSIA, COMMAND_LABEL_TEXT.vertexAdd, '辺の中点をウェヌシアへ');

    // 4. 紀元前 264 年: ブルンディシウムまで。
    await jumpYear(ctx, TO_BRUNDISIUM, { label: `${whenText(TO_BRUNDISIUM)}へ` });
    await ctx.pause(1000);
    await dragVertex(ctx, TARENTUM, BRUNDISIUM, COMMAND_LABEL_TEXT.vertexMove, '端の頂点をタレントゥムからブルンディシウムへ');
    await dragVertex(ctx, middle(VENUSIA, BRUNDISIUM), TARENTUM, COMMAND_LABEL_TEXT.vertexAdd, '辺の中点をタレントゥムへ');
    await ctx.pause(1000);

    // 5. 109 年: トラヤヌス街道を別の線情報で追加する。両端はアッピア街道の頂点に吸着する。
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await jumpYear(ctx, TRAJAN, { label: `${whenText(TRAJAN)}へ` });
    await pickTool(ctx, 'edit.select');
    await moveMapTo(ctx, TRAIANA_CENTER, TRAIANA_ZOOM, 'ベネウェントゥムより東へ寄る');
    await drawShape(ctx, 'add.line', [BENEVENTUM, CANUSIUM, BARIUM, BRUNDISIUM], {
      name: TRAIANA.name,
      kindLabel: TRAIANA.kind,
      toolLabel: '線の道具',
      placeLabel: 'トラヤヌス街道の頂点を打つ',
      completeLabel: '線を確定',
      nameLabel: 'トラヤヌス街道と打つ',
      saveLabel: '線を保存',
    });
    await ctx.pause(1800);

    // 6. 全体へ戻り、アッピア街道を選んで、年ごとの形と長さを見比べる。
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
    await moveMapTo(ctx, VIEW_CENTER, wholeZoom, '全体へ戻る');
    await ctx.click(await ctx.mapPoint(APPIA_PICK), { label: 'アッピア街道を選ぶ' });
    await expect(active).toHaveText(APPIA);
    for (const year of [BUILT, TO_VENUSIA, TO_TARENTUM, TO_BRUNDISIUM, TRAJAN]) {
      await jumpYear(ctx, year, { label: `見比べ: ${whenText(year)}` });
      await ctx.scrollUntilVisible(lengthRow, panelBody);
      await ctx.pause(2000);
    }

    // 7. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(TRAJAN));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    expectSampleFileClean(report);
    // 地物は点 8 つと線 2 本。
    const now = featuresAtTime(saved, TRAJAN);
    expect(now.filter((f) => f.kind === FEATURE_KIND.Point), '点の数').toHaveLength(8);
    expect(now.filter((f) => f.kind === FEATURE_KIND.Line), '線の数').toHaveLength(2);
    // アッピア街道: 延びた年ごとに歴史の錨があり、次に延びる年の 1 つ古い年まで形が続く。
    expect(anchorSpans(saved, APPIA).map(([start]) => start)).toEqual([BUILT, TO_VENUSIA, TO_TARENTUM, TO_BRUNDISIUM]);
    for (const year of [BUILT, TO_VENUSIA - 1]) expectPath(saved, year, APPIA, PATH_BUILT);
    for (const year of [TO_VENUSIA, TO_TARENTUM - 1]) expectPath(saved, year, APPIA, PATH_VENUSIA);
    for (const year of [TO_TARENTUM, TO_BRUNDISIUM - 1]) expectPath(saved, year, APPIA, PATH_TARENTUM);
    for (const year of [TO_BRUNDISIUM, TRAJAN]) expectPath(saved, year, APPIA, PATH_BRUNDISIUM);
    expect(timeDigest(saved, BUILT), `${whenText(BUILT)}の姿`).toBe(timeDigest(pristine, BUILT));
    // トラヤヌス街道: 109 年から。両端はアッピア街道の頂点と同じ。
    const traiana = now.find((f) => f.attributes.name === TRAIANA.name);
    if (traiana === undefined) throw new Error('トラヤヌス街道が無い');
    const id = String(traiana.id);
    expect(traiana.kindLabel).toBe(TRAIANA.kind);
    expect(featuresAtTime(saved, TRAJAN - 1).map((f) => String(f.id))).not.toContain(id);
    expectPath(saved, TRAJAN, id, [BENEVENTUM, CANUSIUM, BARIUM, BRUNDISIUM]);
    const appiaIds = featureVertexIds(saved, TRAJAN, APPIA);
    const traianaIds = featureVertexIds(saved, TRAJAN, id);
    expect([traianaIds[0], traianaIds[3]], '共有頂点').toEqual([appiaIds[4], appiaIds[7]]);
    console.log(
      `[25-roman-road] アッピア街道の長さ: ${[BUILT, TO_VENUSIA, TO_TARENTUM, TO_BRUNDISIUM]
        .map((year) => `${whenText(year)} ${lengthKm(saved, year, APPIA).toFixed(1)} km`)
        .join('、')}、トラヤヌス街道 ${lengthKm(saved, TRAJAN, id).toFixed(1)} km`,
    );
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
