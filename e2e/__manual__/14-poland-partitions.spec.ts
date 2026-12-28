// マニュアルの見本 14「ポーランドの分割（1772・1793・1795 年）とワルシャワ公国（1807 年）」の録画（手本は
// `01-czechoslovakia.spec.ts`）。
//
// 録り直しは 2 行（下絵や `manual/samples/14-poland-partitions/sample.json`・`clicks.json` を替えた後も同じ。始まりの
// ファイルは録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/14-poland-partitions.spec.ts
// 出力は `manual/dist/videos/14-poland-partitions.webm` と動画の記録 `14-poland-partitions.json`、前後のファイル
// `manual/out/14-poland-partitions.gimoza` と `14-poland-partitions-after.gimoza`。サイトは続けて `npm run manual:site`。
// 検査は、片ごとの面積の比（1771 年の面に対する比）を標準出力に書く（見本のページに書く数）。
//
// 分断線の点: `clicks.json` の 7 本の線（Cliopatria の後の年の行の境から、生成器の班が作った。各線は面の外の点で
// 始まり、面の外の点で終わる）を、`manual/tools/thin.ts`（Douglas-Peucker。残すのは元の点だけ）で 30 点までに
// 間引いて打つ。元の線は、面の外へ出る所で外周の頂点をちょうど通るが（生成器が外周の頂点を経て延ばした）、その頂点は
// 外の点と内の点の間の一直線の上にあるので、間引くと落ちる（見本 09 で、隣と共有する頂点をちょうど押すと重なりの
// 画面が出た。ここでは押さない）。準備で、1772 年の 3 本の線が 1771 年の面の外周を両端の辺で 1 回ずつ横切ることを
// 確かめる（1793 年からの線は、前の年の分割の結果に当てるので、生成器の班が shapely で順に切って確かめた）。
//
// 地図の［深さ］を 1 にする（見本 09 と同じ）。既定の 0 では、集約地物の下の面が上位領域の灰色の 1 つの面に見え、
// 地図で押すと上位領域が選ばれる。
//
// 筋書き（`manual/samples/14-poland-partitions/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを開き、1771 年を表示し、共和国の全体が入る縮尺にする。地図の［深さ］を 1 に
//         する。鍵を開ける。
//   録画: 1771 年に地図で面を選び、名前・種別・上位領域を見せる → 1772 年へ、3 回分割し、3 片を所属変更の
//         「新しい上位領域を作る」でプロイセン王国・ハプスブルク君主国・ロシア帝国の下へ → 1793 年へ、2 回分割し
//         （ロシアの線では西の片を残す）、2 片を既存の上位領域へ → 1795 年へ、2 回分割し、残った面の名前と種別を
//         書き換え、3 片を 3 国へ（共和国が自動で消える）→ 1807 年へ、プロイセンの第 2 次・第 3 次分割の片を結んで
//         ワルシャワ公国にし、種別を入れる → 1771・1772・1793・1795・1807 年を見比べる → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、集約地物と面の年ごとの姿・上位領域・錨、片の面積の比、
//         1771 年は始まりのファイルと同じ、データ整合性チェックの食い違いが 0。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { readSourceText } from '../../src/test-support/read-source-text';
import { FEATURE_KIND, type Feature } from '../../src/domain/feature';
import { asFeatureId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { verticesAt } from '../../src/ui/live-lookup';
import { segmentsCross, thinPath, type LonLat } from '../../manual/tools/thin';
import { leaveViewMode, openDepthOptions, type WorldPos } from '../helpers';
import {
  clearSelectionByEscape,
  confirmReparent,
  expandInLedger,
  featureIdInLedger,
  markInLedger,
  openReparentOptions,
  pickTool,
  propertyField,
  splitFace,
  typeIntoProperty,
} from './edit-steps';
import { recordScenario, type ScenarioContext } from './recorder';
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
import { jumpDay, jumpYear, saveAsFromMenu } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '14-poland-partitions';
const SAVED_FILE = '14-poland-partitions-after.gimoza';
/** `sample.json` の地物。 */
const COMMONWEALTH = 'commonwealth';
const COMMONWEALTH_NAME = 'ポーランド・リトアニア共和国';
const LANDS = 'commonwealth-lands';
const LANDS_NAME = '王冠領とリトアニア大公国';
const LANDS_KIND = '共和国の領土';
const PIECE_KIND = '分割領';
const START = 1771;
const FIRST = timePointYearMonthDay(1772, 8, 5);
const SECOND = timePointYearMonthDay(1793, 1, 23);
const THIRD = timePointYearMonthDay(1795, 10, 24);
const WARSAW = timePointYearMonthDay(1807, 7, 9);
/** 録画の中で作る 3 国（集約地物）。 */
const POWERS = {
  prussia: { name: 'プロイセン王国', kind: '王国' },
  austria: { name: 'ハプスブルク君主国', kind: '君主国' },
  russia: { name: 'ロシア帝国', kind: '帝国' },
} as const;
type Power = keyof typeof POWERS;
const DUCHY = { name: 'ワルシャワ公国', kind: '公国' } as const;
/** 1795 年に残った面（元の地物）の新しい名前。 */
const RUSSIA_1795 = '第 3 次分割でロシアへ';
/** 地図の真ん中（共和国の全体。東経 15.5〜32.8 度・北緯 47.3〜57.6 度）と、入れる範囲（度）。 */
const VIEW = { center: { lon: 24.15, lat: 52.4 }, spanLon: 18.6, spanLat: 11.2 } as const;

interface CutClicks {
  readonly year: number;
  readonly key: string;
  readonly label: string;
  readonly areaShareOf1771: number;
  readonly cutIsLarger: boolean;
  readonly cutPieceAt: LonLat;
  readonly restAt: LonLat;
  readonly points: LonLat[];
}
const CLICKS = JSON.parse(
  readSourceText(join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'manual', 'samples', SAMPLE_ID, 'clicks.json')),
) as { readonly cuts: readonly CutClicks[]; readonly russia1795: { readonly areaShareOf1771: number } };
/** 1 本の分断線は 30 点まで。隣の点とは 3 km 以上離す。 */
const CUTS = new Map(CLICKS.cuts.map((c) => [c.key, { ...c, thinned: thinPath(c.points, { maxPoints: 30, minSpacingM: 3000 }) }] as const));
function cut(key: string) {
  const c = CUTS.get(key);
  if (c === undefined) throw new Error(`clicks.json に ${key} が無い`);
  return c;
}
/** 分断線の入る線・出る線と、面の外周の頂点の間に置く距離（m）。 */
const CUT_VERTEX_CLEARANCE_M = 100;
/** 面積の比のずれとして許す幅（押した位置が画面の 1 画素ほどずれる）。 */
const SHARE_TOLERANCE = 0.01;

const asWorld = (p: LonLat): WorldPos => ({ lon: p[0], lat: p[1] });

/** 面の輪の座標。 */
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

/** 面の、経度・緯度の平面での面積（`clicks.json` の比と同じ測り方。穴は無い）。 */
function planarArea(project: DomainProject, year: When, feature: Feature): number {
  return ringsOf(project, year, feature).reduce((sum, ring) => {
    let twice = 0;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      twice += a[0] * b[1] - b[0] * a[1];
    }
    return sum + Math.abs(twice) / 2;
  }, 0);
}

/** その年の、その名前の地物（1 つに決まること）。 */
function byName(project: DomainProject, year: When, name: string): Feature {
  const found = featuresAtTime(project, year).filter((f) => f.attributes.name === name);
  expect(found, `${whenText(year)}の ${name}`).toHaveLength(1);
  return found[0]!;
}

/** 分割を 1 回: 面「王冠領とリトアニア大公国」を `restAt` で押して選び、線の点を打ち、残る片（restAt を含む片）を選ぶ。 */
async function splitOnce(ctx: ScenarioContext, key: string): Promise<string> {
  const c = cut(key);
  await splitFace(ctx, {
    pick: asWorld(c.restAt),
    points: c.thinned.points.map(asWorld),
    keep: { contains: asWorld(c.restAt) },
    value: { name: c.label, kind: PIECE_KIND },
  });
  await ctx.pause(1200);
  await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す' });
  await ctx.press('Escape');
  return featureIdInLedger(ctx, c.label);
}

/**
 * 所属変更を 1 回: 一覧で片に印を付け、［⇄ 所属］→［所属変更を確定］。`create` なら「新しい上位領域を作る」で名前と
 * 種別を入れ（置き場所は既定の「最上位に置く」のまま）、そうでなければ「既存の上位領域から選ぶ」で `parentId` を選ぶ。
 */
async function moveInto(
  ctx: ScenarioContext,
  pieceId: string,
  power: Power,
  how: { readonly create: true } | { readonly parentId: string; readonly autoRemoved?: string },
): Promise<void> {
  const { page } = ctx;
  const target = POWERS[power];
  await markInLedger(ctx, pieceId, 1, { label: `片に印を付ける（${target.name}へ）` });
  await ctx.pause(500);
  await pickTool(ctx, 'edit.reparent', { label: '所属の道具' });
  await openReparentOptions(ctx, { label: '所属変更を確定' });
  await expect(page.getByTestId('reparent-options-title')).toHaveText(REPARENT_STRINGS.optionsTitleWithCount(1));
  await ctx.pause(800);
  if ('create' in how) {
    await ctx.click(page.getByTestId('reparent-parent-create'), { label: '新しい上位領域を作る' });
    await ctx.type(page.getByTestId('reparent-parent-create-name'), target.name, { label: '名前を打つ' });
    await ctx.type(page.getByTestId('reparent-parent-create-kind'), target.kind, { label: '種別を打つ' });
    await expect(page.getByTestId('reparent-create-terminal-top')).toBeChecked();
    await confirmReparent(ctx, [REPARENT_STRINGS.previewCreate(1, target.name)], { label: '下見を読んで確定', readMs: 2000 });
  } else {
    await ctx.click(page.getByTestId('reparent-parent-existing'), { label: '既存の上位領域から選択' });
    const pick = page.getByTestId(`reparent-parent-existing-pick-item-${how.parentId}`);
    await ctx.scrollUntilVisible(pick, page.getByTestId('reparent-options-body'));
    await ctx.click(pick, { label: `${target.name}を選ぶ` });
    const preview = [REPARENT_STRINGS.previewInto(1, target.name)];
    if (how.autoRemoved !== undefined) preview.push(REPARENT_STRINGS.previewAutoRemoved(how.autoRemoved, 'この年'));
    await confirmReparent(ctx, preview, { label: '下見を読んで確定', readMs: how.autoRemoved === undefined ? 1500 : 3500 });
  }
  await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation));
  await ctx.pause(1000);
  await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（所属）' });
  await ctx.press('Escape');
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    // 分割 7 回と所属変更 8 回で長いので、録画の project の上限（5 分）を広げる。
    test.setTimeout(900_000);
    await openSample(page, files, { sampleId: SAMPLE_ID, year: START });
    // 1772 年の 3 本の線を、1771 年の面に照らして確かめる。
    const pristine = readProjectFile(sampleStartIn(files, SAMPLE_ID).pristinePath);
    const face = ringsOf(pristine, START, featureAtTime(pristine, START, LANDS));
    for (const c of CUTS.values()) expect(c.thinned.points.length, `${c.key} の点の数`).toBeLessThanOrEqual(30);
    for (const key of ['1772-prussia', '1772-austria', '1772-russia']) {
      const pts = cut(key).thinned.points;
      for (let i = 0; i + 1 < pts.length; i += 1) {
        const crossed = face.reduce((n, r) => n + r.filter((p, j) => segmentsCross(pts[i]!, pts[i + 1]!, p, r[(j + 1) % r.length]!)).length, 0);
        const outer = i === 0 || i + 2 === pts.length;
        expect(crossed, `${key} の辺 ${String(i)} が面の外周を横切る数`).toBe(outer ? 1 : 0);
        if (outer) {
          const nearest = Math.min(...face.flat().map((q) => distanceToSegmentM(q, pts[i]!, pts[i + 1]!)));
          // 外側の点と内側の点を結ぶ線は、元の線が通っていた外周の頂点をちょうど通る（ファイル先頭の注釈を
          // 参照）。ここでは、その頂点のほかに近い頂点が無いことまでは求めず、数を標準出力に書くだけにする。
          console.log(`[14-poland-partitions] ${key} の辺 ${String(i)} と外周の頂点の距離 ${nearest.toFixed(0)} m（${String(CUT_VERTEX_CLEARANCE_M)} m 未満は頂点を通る）`);
        }
      }
    }
    const map = await page.getByTestId('map-input-layer').boundingBox();
    if (map === null) throw new Error('地図が無い');
    await frameMapAt(page, VIEW.center, Math.min(map.width / VIEW.spanLon, map.height / VIEW.spanLat));
    // 地図の［深さ］を 1 にして、共和国の下の面を色分けして見せ、地図で押して選べるようにする。
    await openDepthOptions(page);
    await page.getByTestId('global-depth-slider').fill('1');
    await expect(page.getByTestId('global-depth-readout')).toContainText('1');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('option-depth-button')).toHaveAttribute('aria-expanded', 'false');
    // 一覧は 3〜4 行が見えれば足りる（それより高くすると、鍵を開けた後の「選んだ地物」の欄に［上位領域］が入らない）。
    await setListHeight(page, 230);
    // 筋書きの準備のとおり、鍵は録画の前に開ける。
    await leaveViewMode(page);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const ledger = page.getByTestId('ledger-scroller');
    const parentIds = new Map<Power, string>();

    // 1. 1771 年の姿。一覧で共和国の下を開き、地図で面を選んで、名前・種別・上位領域を見せる。
    ctx.mark(`${whenText(START)}の姿`);
    await ctx.pause(2000);
    await expandInLedger(ctx, COMMONWEALTH, { label: '一覧で共和国の下を開く' });
    await ctx.click(await ctx.mapPoint(asWorld(cut('1772-prussia').restAt)), { label: '地図で面を選ぶ' });
    await expect(active).toHaveText(LANDS);
    await ctx.scrollUntilVisible(propertyField(ctx, 'kindLabel'), panelBody, { label: '名前と種別を見せる' });
    await expect(propertyField(ctx, 'name')).toHaveValue(LANDS_NAME);
    await expect(propertyField(ctx, 'kindLabel')).toHaveValue(LANDS_KIND);
    await ctx.pause(1500);
    // 上位領域のある面の［上位領域］の行は、所属を外すボタンなどが並んで高さがあるため、値の部分だけを
    // 欄内に収める。
    await ctx.scrollUntilVisible(page.getByTestId('parent-value'), panelBody, { label: '上位領域を見せる' });
    await expect(page.getByTestId('parent-value')).toHaveText(COMMONWEALTH_NAME);
    await ctx.pause(1800);
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');

    // 2. 1772 年: 3 回分割し、3 片をそれぞれ新しい上位領域の下へ。
    await jumpDay(ctx, FIRST, { label: `${whenText(FIRST)}へ` });
    await ctx.pause(1000);
    const first = {
      prussia: await splitOnce(ctx, '1772-prussia'),
      austria: await splitOnce(ctx, '1772-austria'),
      russia: await splitOnce(ctx, '1772-russia'),
    };
    for (const power of ['prussia', 'austria', 'russia'] as const) {
      await moveInto(ctx, first[power], power, { create: true });
      parentIds.set(power, await featureIdInLedger(ctx, POWERS[power].name));
    }
    await ctx.pause(1500);

    // 3. 1793 年: 2 回分割し（ロシアの線では、既定の大きい東の片ではなく、西の片を残す）、既存の上位領域へ。
    await jumpDay(ctx, SECOND, { label: `${whenText(SECOND)}へ` });
    await ctx.pause(1000);
    const second = {
      prussia: await splitOnce(ctx, '1793-prussia'),
      russia: await splitOnce(ctx, '1793-russia'),
    };
    for (const power of ['prussia', 'russia'] as const) {
      await moveInto(ctx, second[power], power, { parentId: parentIds.get(power)! });
    }
    await ctx.pause(1500);

    // 4. 1795 年: 2 回分割し、残った面の名前と種別を書き換え、3 片を 3 国へ（最後に共和国が自動で消える）。
    await jumpDay(ctx, THIRD, { label: `${whenText(THIRD)}へ` });
    await ctx.pause(1000);
    const third = {
      prussia: await splitOnce(ctx, '1795-prussia'),
      austria: await splitOnce(ctx, '1795-austria'),
    };
    await ctx.click(await ctx.mapPoint(asWorld(cut('1795-austria').restAt)), { label: '地図で残った面を選ぶ' });
    await expect(active).toHaveText(LANDS);
    await typeIntoProperty(ctx, 'name', RUSSIA_1795, { label: '名前を打つ（残った面）' });
    await typeIntoProperty(ctx, 'kindLabel', PIECE_KIND, { label: '種別を打つ（残った面）' });
    await expect(page.getByTestId('save-button')).toContainText(EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(THIRD)));
    await ctx.click(page.getByTestId('save-button'), { label: '錨を上書き保存' });
    await expect(page.getByTestId(`feature-list-item-${LANDS}`)).toContainText(RUSSIA_1795);
    await ctx.pause(1500);
    await ctx.press('Escape');
    await moveInto(ctx, third.prussia, 'prussia', { parentId: parentIds.get('prussia')! });
    await moveInto(ctx, third.austria, 'austria', { parentId: parentIds.get('austria')! });
    await moveInto(ctx, LANDS, 'russia', { parentId: parentIds.get('russia')!, autoRemoved: COMMONWEALTH_NAME });
    await expect(ledger.getByText(COMMONWEALTH_NAME, { exact: true })).toHaveCount(0);
    await ctx.pause(1500);

    // 5. 1807 年: プロイセンの第 2 次・第 3 次分割の片を結んで「ワルシャワ公国」にし、種別を入れる。
    await jumpDay(ctx, WARSAW, { label: `${whenText(WARSAW)}へ` });
    await ctx.pause(1000);
    await clearSelectionByEscape(ctx);
    await pickTool(ctx, 'edit.merge', { label: '結ぶの道具' });
    const count = page.getByTestId('merge-target-count');
    await ctx.click(await ctx.mapPoint(asWorld(cut('1793-prussia').cutPieceAt)), { label: '地図で第 2 次分割の片を押す' });
    await expect(count).toHaveText('1');
    await ctx.pause(500);
    await ctx.click(await ctx.mapPoint(asWorld(cut('1795-prussia').cutPieceAt)), { label: '地図で第 3 次分割の片を押す' });
    await expect(count).toHaveText('2');
    await ctx.pause(500);
    await ctx.click(page.getByTestId('merge-confirm'), { label: '結合を確定' });
    const dialog = page.getByTestId('merge-options-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('merge-parent-none')).toBeChecked();
    await ctx.pause(1200);
    await ctx.click(page.getByTestId('merge-property-new'), { label: '新規にプロパティを入力する' });
    await ctx.type(page.getByTestId('merge-property-new-name'), DUCHY.name, { label: '名前を打つ（公国）' });
    await ctx.pause(1500);
    await ctx.click(page.getByTestId('merge-options-confirm'), { label: '結合を実行' });
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('conflict-modal-root')).toHaveCount(0);
    await expect(page.getByTestId('statusbar-result')).toContainText(COMMAND_LABEL_TEXT.merge);
    await ctx.pause(1200);
    await pickTool(ctx, 'edit.select', { label: '選択の道具に戻す（公国）' });
    await ctx.click(await ctx.mapPoint(asWorld(cut('1795-prussia').cutPieceAt)), { label: '地図でワルシャワ公国を選ぶ' });
    await expect(propertyField(ctx, 'name')).toHaveValue(DUCHY.name);
    await typeIntoProperty(ctx, 'kindLabel', DUCHY.kind, { label: '種別を打つ（公国）' });
    await expect(page.getByTestId('save-button')).toContainText(new RegExp(`${EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(WARSAW))}|${EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(WARSAW))}`));
    await ctx.click(page.getByTestId('save-button'), { label: '保存（公国）' });
    await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.editKind));
    await ctx.pause(1500);
    await ctx.press('Escape');

    // 6. 1771・1772・1793・1795・1807 年を見比べる。
    for (const year of [START, FIRST, SECOND, THIRD, WARSAW]) {
      if (typeof year === 'number') {
        await jumpYear(ctx, year, { label: `${whenText(year)}を見る` });
      } else {
        await jumpDay(ctx, year, { label: `${whenText(year)}を見る` });
      }
      await ctx.pause(2200);
    }

    // 7. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(WARSAW));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0 ほか。
    expectSampleFileClean(report);
    // 1771 年は始まりのファイルと同じ。
    expect(timeDigest(saved, START), `${whenText(START)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, START));
    // 集約地物は 4 つ: 共和国（1769〜1795 年）、3 国（1772 年から）。
    const aggregates = featuresAtTime(saved, FIRST).filter((f) => f.kind === FEATURE_KIND.Aggregate);
    expect(aggregates.map((f) => f.attributes.name).sort()).toEqual([COMMONWEALTH_NAME, ...Object.values(POWERS).map((p) => p.name)].sort());
    expect(anchorSpans(saved, COMMONWEALTH).at(-1)?.[1] ?? null, '共和国の終わり').toBe(whenText(THIRD));
    expect(featuresAtTime(saved, THIRD).map((f) => String(f.id))).not.toContain(COMMONWEALTH);
    const power = (p: Power) => byName(saved, FIRST, POWERS[p].name);
    for (const p of ['prussia', 'austria', 'russia'] as const) {
      expect(anchorSpans(saved, String(power(p).id))[0]?.[0], `${POWERS[p].name}の始まり`).toBe(whenText(FIRST));
      expect(power(p).kindLabel).toBe(POWERS[p].kind);
    }
    // 元の地物の錨は 1769・1772・1793・1795 年に始まり、1795 年の錨は名前「第 3 次分割でロシアへ」、上位領域「ロシア帝国」。
    expect(anchorSpans(saved, LANDS).map((s) => s[0])).toEqual([1769, whenText(FIRST), whenText(SECOND), whenText(THIRD)]);
    const lands1795 = featureAtTime(saved, THIRD, LANDS);
    expect(lands1795.attributes.name).toBe(RUSSIA_1795);
    expect(lands1795.kindLabel).toBe(PIECE_KIND);
    expect(childIdsAtTime(saved, THIRD, asFeatureId(String(power('russia').id)))).toContain(LANDS);
    // 1795〜1806 年の面は 8 つ、1807 年の面は 7 つ（2 片がワルシャワ公国に）。
    const leafNames = (year: When) =>
      featuresAtTime(saved, year)
        .filter((f) => f.kind === FEATURE_KIND.Leaf)
        .map((f) => f.attributes.name)
        .sort();
    const pieceNames = CLICKS.cuts.map((c) => c.label);
    expect(leafNames(1806)).toEqual([...pieceNames, RUSSIA_1795].sort());
    expect(leafNames(WARSAW)).toEqual([...pieceNames.filter((n) => n !== cut('1793-prussia').label && n !== cut('1795-prussia').label), RUSSIA_1795, DUCHY.name].sort());
    // ワルシャワ公国は 1807 年から最上位で、種別「公国」。プロイセン王国の 1807 年の下位領域は第 1 次分割の片だけ。
    const duchy = byName(saved, WARSAW, DUCHY.name);
    // 分割前日と当日の面数・共和国の存否。年だけを渡す誤りも検出する。
    for (const [before, at, beforeCount, afterCount] of [
      [timePointYearMonthDay(1772, 8, 4), FIRST, 1, 4],
      [timePointYearMonthDay(1793, 1, 22), SECOND, 4, 6],
      [timePointYearMonthDay(1795, 10, 23), THIRD, 6, 8],
      [timePointYearMonthDay(1807, 7, 8), WARSAW, 8, 7],
    ] as const) {
      expect(leafNames(before)).toHaveLength(beforeCount);
      expect(leafNames(at)).toHaveLength(afterCount);
    }
    expect(featuresAtTime(saved, timePointYearMonthDay(1795, 10, 23)).map((f) => String(f.id))).toContain(COMMONWEALTH);
    expect(leafNames(timePointYearMonthDay(1807, 7, 8))).not.toContain(DUCHY.name);
    expect(duchy.kindLabel).toBe(DUCHY.kind);
    expect(anchorSpans(saved, String(duchy.id))[0]?.[0]).toBe(whenText(WARSAW));
    expect(topLevelIdsAtTime(saved, WARSAW)).toContain(String(duchy.id));
    expect(childIdsAtTime(saved, WARSAW, asFeatureId(String(power('prussia').id)))).toEqual([String(byName(saved, WARSAW, cut('1772-prussia').label).id)]);
    // 各片の上位領域。
    const expectedParent: Readonly<Record<string, Power>> = {
      '1772-prussia': 'prussia',
      '1772-austria': 'austria',
      '1772-russia': 'russia',
      '1793-prussia': 'prussia',
      '1793-russia': 'russia',
      '1795-prussia': 'prussia',
      '1795-austria': 'austria',
    };
    for (const c of CLICKS.cuts) {
      const piece = byName(saved, 1806, c.label);
      expect(childIdsAtTime(saved, 1806, asFeatureId(String(power(expectedParent[c.key]!).id))), `${c.label}の上位領域`).toContain(String(piece.id));
      expect(piece.kindLabel).toBe(PIECE_KIND);
    }
    // 面積の比（経度・緯度の平面。1771 年の面に対して）が clicks.json とおよそ合う。
    const total = planarArea(saved, START, featureAtTime(saved, START, LANDS));
    const shares: string[] = [];
    for (const c of CLICKS.cuts) {
      const at = c.year === 1772 ? FIRST : c.year === 1793 ? SECOND : THIRD;
      const share = planarArea(saved, at, byName(saved, at, c.label)) / total;
      shares.push(`${c.label} ${share.toFixed(4)}（${c.areaShareOf1771}）`);
      expect(Math.abs(share - c.areaShareOf1771), `${c.label}の面積の比`).toBeLessThan(SHARE_TOLERANCE);
    }
    const russiaShare = planarArea(saved, THIRD, lands1795) / total;
    shares.push(`${RUSSIA_1795} ${russiaShare.toFixed(4)}（${CLICKS.russia1795.areaShareOf1771}）`);
    expect(Math.abs(russiaShare - CLICKS.russia1795.areaShareOf1771)).toBeLessThan(SHARE_TOLERANCE);
    // 各年の面の面積の和が 1771 年の面と同じ（重なりも隙間も無い。切り口の頂点の共有は、形状の検査
    // （expectSampleFileClean の同じ座標に別の頂点）で確認する）。
    for (const year of [START, FIRST, SECOND, THIRD, 1806, WARSAW]) {
      const sum = featuresAtTime(saved, year)
        .filter((f) => f.kind === FEATURE_KIND.Leaf)
        .reduce((s, f) => s + planarArea(saved, year, f), 0);
      expect(Math.abs(sum / total - 1), `${whenText(year)}の面の面積の和（1771 年の面に対する比）`).toBeLessThan(1e-4);
    }
    console.log(`[14-poland-partitions] 面積の比（打った線。括弧は clicks.json）: ${shares.join('、')}。打った点: ${CLICKS.cuts.map((c) => `${c.key} ${String(cut(c.key).thinned.points.length)}（${String(c.points.length)} から）`).join('・')}`);
  },
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
