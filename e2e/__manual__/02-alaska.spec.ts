// マニュアルの見本 02「アラスカ（1867 年の売却・1884 年の地区・1912 年の準州・1959 年の州）」の録画。
// 型は見本 01（`01-czechoslovakia.spec.ts`）を写した。
//
// 録り直しは 2 行（下絵や `manual/samples/02-alaska/sample.json` を替えた後も同じ。始まりのファイルは
// 録るたびに生成器で作り直す）:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/02-alaska.spec.ts
// 見直し用の 2 秒おきの静止画も欲しければ、2 行目の前に `MANUAL_STILLS=1` を付ける。
// 出力は `manual/dist/videos/02-alaska.webm` と、動画の記録 `02-alaska.json`（録画したコミット・日時・
// 操作ごとの時刻）、前後のファイル `manual/out/02-alaska.gimoza` と `02-alaska-after.gimoza`。
// サイトは続けて `npm run manual:site`。
//
// 筋書き（`manual/samples/02-alaska/scenario.md`）:
//   準備（録画の外）: 始まりのファイルを作って一時の置き場で開き、1866 年を表示し、鍵を開け、一覧を縮める。
//         地図は開いたときのまま（中心経度 0 度で世界全体。アラスカは左の端、アリューシャン列島の西の島は右の端）。
//   録画: ［180度中心］→ アラスカの上で拡大 → 地図でアラスカを選び 1866 年の値を見せる
//         → 年の欄と［月日 ▾］で 1867 年 10 月 18 日（引き渡しの式）へ
//         → 一覧で印 → ［⇄ 所属］→［所属変更を確定］→ 板でアメリカ合衆国を選んで［所属を変更］
//         → ［✦ 選択］で地図のアラスカ → 名前「アラスカ」・種別「管区」→［1867年10月18日の錨を上書き保存］
//         → 1884 年 5 月 17 日「地区」・1912 年 8 月 24 日「準州」・1959 年 1 月 3 日「州」を、
//           月日まで指定して動かし［〜に錨を作って保存］
//         → ファイル → 名前を付けて保存。
//   検査（録画の後）: 保存したファイルを読み直し、アラスカの錨の始まりと値が筋書きのとおり、
//         アメリカ合衆国の下位領域が引き渡しの前日はオレゴンだけ・1867 年 10 月 18 日からオレゴンとアラスカ、
//         アラスカの形が始まりのファイルと同じ、1866 年の姿が始まりのファイルと同じ、データ整合性チェックの食い違い 0。

import { expect, type Page } from '@playwright/test';

import type { DomainProject } from '../../src/domain/persistence/index';
import { asFeatureId } from '../../src/domain/ids';
import { verticesAt } from '../../src/ui/live-lookup';
import { LONGITUDE_SHIFT_TEXT } from '../../src/ui/map/strings';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { REPARENT_STRINGS } from '../../src/ui/reparent/strings';
import { timePointYearMonthDay } from '../../src/domain/time/time-point';
import { openReparentOptions, pickTool, propertyField, typeIntoProperty } from './edit-steps';
import { recordScenario, type Point, type ScenarioContext } from './recorder';
import {
  childIdsAtTime,
  expectSampleFileClean,
  featuresAtTime,
  openSample,
  publishSampleFiles,
  readSavedSample,
  setListHeight,
  topLevelIdsAtTime,
  timeDigest,
} from './sample';
import { jumpDay, saveAsFromMenu } from './steps';
import { toTimePoint, whenText, type When } from './when';

const SAMPLE_ID = '02-alaska';
/** 保存の名前。ダウンロードの「保存した後のファイル」（`manual/out/02-alaska-after.gimoza`）と同じ名前にした。 */
const SAVED_FILE = '02-alaska-after.gimoza';
/** `sample.json` の地物の id と名前。 */
const ALASKA = asFeatureId('alaska');
const RUSSIAN_AMERICA_NAME = 'ロシア領アメリカ';
const RUSSIAN_COLONY_KIND = 'ロシアの植民地';
const ALASKA_NAME = 'アラスカ';
const USA = asFeatureId('usa');
const USA_NAME = 'アメリカ合衆国';
const OREGON = asFeatureId('oregon');
const BEFORE = 1866;
/** 引き渡しの式の日（条約の署名は 1867 年 3 月 30 日）。 */
const SOLD = timePointYearMonthDay(1867, 10, 18);
/** 売却の後に種別だけを変える日と、その種別（売却の日は名前と一緒に「管区」）。 */
const SOLD_KIND = '管区';
const LATER_KINDS = [
  [timePointYearMonthDay(1884, 5, 17), '地区', '1884 年 5 月 17 日へ'],
  [timePointYearMonthDay(1912, 8, 24), '準州', '1912 年 8 月 24 日へ'],
  [timePointYearMonthDay(1959, 1, 3), '州', '1959 年 1 月 3 日へ'],
] as const;
const STATEHOOD = LATER_KINDS[2][0];
const ANCHOR_STARTS: readonly When[] = [1825, SOLD, ...LATER_KINDS.map(([at]) => at)];
/** 拡大の中心（アラスカの真ん中の辺り。アリューシャン列島の西の端から南東部まで画面に入る）。 */
const ZOOM_AT = { lon: -155, lat: 61.5 } as const;
/** ホイールの 1 回ぶんと回す回数（倍率がおよそ 4 倍になる。1 回でおよそ 1.12 倍）。 */
const ZOOM_WHEEL = { deltaPx: -120, turns: 12, gapMs: 220 } as const;
/** 地図で押す点（アラスカの本体の内陸。海岸から十分に内側）。 */
const IN_ALASKA = { lon: -150, lat: 64 } as const;

/**
 * 地図の経緯度から画面の座標への変換。中心経度を 180 度にすると地図の経度は 0〜360 度で並ぶので、
 * 現在の中心に近い側の経度（±360 度）に直してから `ctx.mapPoint` に渡す（地図コンポーネントの
 * 属性を読むだけ）。
 */
async function mapPointNear(ctx: ScenarioContext, at: { lon: number; lat: number }): Promise<Point> {
  const centerLon = Number((await ctx.page.getByTestId('map-input-layer').getAttribute('data-pan-x')) ?? '0');
  const lon = at.lon + 360 * Math.round((centerLon - at.lon) / 360);
  return ctx.mapPoint({ lon, lat: at.lat });
}

/** その歴上点のアラスカ（無ければ落とす）。 */
function alaskaAt(project: DomainProject, at: When) {
  const found = featuresAtTime(project, at).find((f) => f.id === ALASKA);
  if (found === undefined) throw new Error(`${whenText(at)}にアラスカが居ない`);
  return found;
}

/** アラスカの形の要約（輪ごとの頂点の id と、その歴上点の頂点の座標）。 */
function alaskaShape(project: DomainProject, at: When): { rings: number; vertices: number; digest: string } {
  const feature = alaskaAt(project, at);
  if (!('shape' in feature)) throw new Error('アラスカが面ではない');
  const byId = verticesAt(project, toTimePoint(at)).byId;
  const rings = feature.shape.rings.map((r) => r.vertexIds.map((v) => {
    const vertex = byId.get(v);
    return vertex === undefined ? `${String(v)}:?` : `${String(v)}:${String(vertex.coordinate.lon)},${String(vertex.coordinate.lat)}`;
  }));
  return { rings: rings.length, vertices: rings.reduce((n, r) => n + r.length, 0), digest: JSON.stringify(rings) };
}

recordScenario(SAMPLE_ID, {
  savedFileName: SAVED_FILE,
  prepare: async (page: Page, files) => {
    // 地図は寄せない（開いたときの、中心経度 0 度の世界全体のまま。一覧の行で寄せると、アラスカが ±180 度を
    // またぐので世界全体より広く引いてしまう）。
    await openSample(page, files, { sampleId: SAMPLE_ID, year: BEFORE });
    await expect(page.getByTestId('center-lon-readout')).toHaveText(`${LONGITUDE_SHIFT_TEXT.readoutPrefix}0°`);
    // 一覧は「印の帯＋2 行」と「3 行」が入れば足りる。鍵を開けた後の「選んだ地物」の欄を広くしておく。
    await setListHeight(page, 250);
    // 筋書きの準備のとおり、鍵は録画の前に開けておく（見本 01 で鍵を開ける所は見せた）。
    await page.getByTestId('mode-view').click();
    await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'false');
    // 一覧の行や鍵に残る焦点の枠を外す（地図の左上の隅。何も無い所）。
    await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    const panelBody = page.getByTestId('property-panel-body');
    const nameField = propertyField(ctx, 'name');
    const kindField = propertyField(ctx, 'kindLabel');
    const parentValue = page.getByTestId('parent-value');
    const saveButton = page.getByTestId('save-button');
    const readout = page.getByTestId('center-lon-readout');

    // 操作の名前（`label`）は動画の記録（`02-alaska.json`）に残り、見本のページ
    // （`manual/samples/02-alaska/page.json`）の手順の時刻はそこから取る。

    // 1. 中心経度 0 度では、アラスカが地図の左の端（本体）と右の端（アリューシャン列島の西の島）に分かれる。
    ctx.mark('中心経度 0 度の姿');
    await ctx.pause(2500);
    await ctx.click(page.getByRole('button', { name: LONGITUDE_SHIFT_TEXT.presetPacific, exact: true }), {
      label: '180度中心',
    });
    await expect(readout).toHaveText(`${LONGITUDE_SHIFT_TEXT.readoutPrefix}180°`);
    await ctx.pause(2000);
    // アラスカの上でホイールを回して寄る。
    await ctx.glide(await mapPointNear(ctx, ZOOM_AT), { label: 'アラスカの上で拡大する' });
    for (let i = 0; i < ZOOM_WHEEL.turns; i += 1) {
      await page.mouse.wheel(0, ZOOM_WHEEL.deltaPx);
      await ctx.pause(ZOOM_WHEEL.gapMs);
    }
    await ctx.pause(1500);

    // 2. 1866 年の姿。地図でアラスカを押し、右の欄の名前・種別・上位領域を見せる。
    await ctx.click(await mapPointNear(ctx, IN_ALASKA), { label: '地図でアラスカを選ぶ' });
    await expect(active).toHaveText(ALASKA);
    await ctx.scrollUntilVisible(kindField, panelBody);
    await expect(nameField).toHaveValue(RUSSIAN_AMERICA_NAME);
    await expect(kindField).toHaveValue(RUSSIAN_COLONY_KIND);
    await ctx.pause(1800);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody, { label: '上位領域を見せる' });
    await expect(parentValue).toHaveText(PROPERTY_STRINGS.parentNone);
    await ctx.pause(1800);

    // 3. 1867 年 10 月 18 日: 一覧で印を付け、［⇄ 所属］→［所属変更を確定］→ 板でアメリカ合衆国を選んで［所属を変更］。
    await jumpDay(ctx, SOLD, { label: '1867 年 10 月 18 日へ' });
    await ctx.pause(1200);
    await ctx.click(page.getByTestId(`ledger-mark-${ALASKA}`), { label: '一覧で印を付ける' });
    await expect(page.getByTestId('ledger-marked-count')).toContainText('1');
    await ctx.pause(1000);
    await pickTool(ctx, 'edit.reparent', { label: '所属の道具' });
    await ctx.pause(1000);
    const dialog = await openReparentOptions(ctx, { label: '所属変更を確定' });
    await ctx.pause(1800);
    await ctx.click(page.getByTestId(`reparent-parent-existing-pick-item-${USA}`), { label: '板でアメリカ合衆国を選ぶ' });
    await expect(page.getByTestId('reparent-preview')).toContainText(REPARENT_STRINGS.previewInto(1, USA_NAME));
    await ctx.pause(3000);
    await ctx.click(page.getByTestId('reparent-options-confirm'), { label: '所属を変更' });
    await expect(dialog).toHaveCount(0);
    // 所属を変えると、一覧の印はアプリが外す（筋書きの「印を外す」は要らない）。
    await expect(page.getByTestId('ledger-marked-count')).toHaveCount(0);
    await expect(page.getByTestId(`feature-list-item-${ALASKA}`)).toBeVisible();
    await ctx.pause(1800);

    // 4. ［✦ 選択］に戻して地図のアラスカを押し、名前「アラスカ」・種別「管区」にしてその日の錨を上書き保存。
    await ctx.click(page.getByTestId('tool-edit.select'), { label: '選択の道具' });
    await ctx.click(await mapPointNear(ctx, IN_ALASKA), { label: '地図でアラスカを選ぶ（1867 年 10 月）' });
    await expect(active).toHaveText(ALASKA);
    await ctx.scrollUntilVisible(page.getByTestId('parent-row'), panelBody);
    await expect(parentValue).toHaveText(USA_NAME);
    await ctx.pause(1500);
    await typeIntoProperty(ctx, 'name', ALASKA_NAME, { label: '名前をアラスカに' });
    await typeIntoProperty(ctx, 'kindLabel', SOLD_KIND, { label: '種別を管区に' });
    await expect(saveButton).toHaveText(EDIT_PLAN_STRINGS.saveLabelOverwrite(whenText(SOLD)));
    await ctx.pause(800);
    await ctx.click(saveButton, { label: '1867 年 10 月 18 日の錨を上書き保存' });
    await expect(page.getByTestId('save-no-change-note')).toBeVisible();
    await ctx.pause(1500);

    // 5. 地区・準州・州になる日。月日まで指定して動かし、種別だけを書き換え、錨を作って保存。
    for (const [at, kind, label] of LATER_KINDS) {
      await jumpDay(ctx, at, { label });
      await expect(active).toHaveText(ALASKA);
      await ctx.pause(800);
      await typeIntoProperty(ctx, 'kindLabel', kind, { label: `種別を${kind}に` });
      await expect(saveButton).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(at)));
      await ctx.pause(600);
      await ctx.click(saveButton, { label: `${whenText(at)}に錨を作成して保存` });
      await expect(page.getByTestId('save-no-change-note')).toBeVisible();
      await ctx.pause(1500);
    }
    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(1200);

    // 6. 保存する（ファイル → 名前を付けて保存）。
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(STATEHOOD));
    const { report, saved, pristine } = readSavedSample(files, SAMPLE_ID);
    // データ整合性チェックの食い違い 0（ほか、アプリが開くときと同じ順の検査）。
    expectSampleFileClean(report);
    // 地物は 3 つのまま。
    expect(saved.histories.map((h) => String(h.featureId)).sort()).toEqual([ALASKA, OREGON, USA].sort());
    // アラスカの錨の始まりと、それぞれの値。
    const series = saved.histories.find((h) => h.featureId === ALASKA)?.series;
    expect(series?.entries.map((e) => e.start), 'アラスカの錨の始まり').toEqual(ANCHOR_STARTS.map(toTimePoint));
    const at = (when: When) => {
      const f = alaskaAt(saved, when);
      return { name: f.attributes.name, kind: f.kindLabel, parent: f.parentId === undefined ? undefined : String(f.parentId) };
    };
    expect(at(1825)).toEqual({ name: RUSSIAN_AMERICA_NAME, kind: RUSSIAN_COLONY_KIND, parent: undefined });
    expect(at(BEFORE)).toEqual({ name: RUSSIAN_AMERICA_NAME, kind: RUSSIAN_COLONY_KIND, parent: undefined });
    expect(at(SOLD)).toEqual({ name: ALASKA_NAME, kind: SOLD_KIND, parent: USA });
    for (const [when, kind] of LATER_KINDS) {
      expect(at(when), `${whenText(when)}のアラスカ`).toEqual({ name: ALASKA_NAME, kind, parent: USA });
    }
    // 引き渡しの前日はアラスカが最上位で、アメリカ合衆国の下はオレゴンだけ。その日からオレゴンとアラスカ。
    const dayBefore = timePointYearMonthDay(1867, 10, 17);
    expect(at(dayBefore)).toEqual({ name: RUSSIAN_AMERICA_NAME, kind: RUSSIAN_COLONY_KIND, parent: undefined });
    expect(topLevelIdsAtTime(saved, BEFORE)).toEqual([ALASKA, USA].sort());
    expect(childIdsAtTime(saved, dayBefore, USA)).toEqual([OREGON]);
    for (const when of [SOLD, ...LATER_KINDS.map(([at2]) => at2), 1970] as const) {
      expect(childIdsAtTime(saved, when, USA), `${whenText(when)}の合衆国の下位領域`).toEqual([ALASKA, OREGON].sort());
    }
    // アラスカの形は変わっていない（輪と頂点の数と座標が、始まりのファイルの 1866 年と同じ）。
    const original = alaskaShape(pristine, BEFORE);
    for (const when of ANCHOR_STARTS) {
      const shape = alaskaShape(saved, when);
      expect(shape.rings, `${whenText(when)}の輪の数`).toBe(original.rings);
      expect(shape.vertices, `${whenText(when)}の頂点の数`).toBe(original.vertices);
      expect(shape.digest === original.digest, `${whenText(when)}の形が始まりのファイルと同じ`).toBe(true);
    }
    // 1866 年は元のまま（年の姿が始まりのファイルと同じ）。
    expect(timeDigest(saved, BEFORE), `${whenText(BEFORE)}の姿が始まりのファイルと同じ`).toBe(timeDigest(pristine, BEFORE));
  },
  // 通った回だけ、前後のファイルを manual/out/02-alaska.gimoza と 02-alaska-after.gimoza に写す。
  publish: (files) => {
    publishSampleFiles(files, SAMPLE_ID);
  },
});
