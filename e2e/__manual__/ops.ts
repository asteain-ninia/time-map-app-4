// マニュアルの操作の章（`manual/site/operations.json`）の録画で共有する部品。見本の録画と同じく、
// `prepare` と `verify` の部品は録画の外だけで、`act` の部品は実入力だけで動く。
//
// 始まりのファイルは、どの節も見本の生成器で作る `manual/samples/ops-base`（チェコ・スロバキア・ハンガリーの
// 3 つの面。1900 年から続く。Natural Earth の 1:110m で頂点が少ない）。新規作成の節だけは新規作成から始める。

import { expect, type Page } from '@playwright/test';

import { referencedVertexIds } from '../../src/domain/feature';
import { asFeatureId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYear } from '../../src/domain/time/time-point';
import { ADD_STRINGS } from '../../src/ui/add/strings';
import { OVERWRITE_STRINGS } from '../../src/ui/file-ops/strings';
import { featureByIdAt, verticesAt } from '../../src/ui/live-lookup';
import type { WorldPos } from '../helpers';

import type { ScenarioContext, ScenarioFiles, StepOptions } from './recorder';
import { frameMapAt, openSample, setListHeight } from './sample';

export const OPS_SAMPLE_ID = 'ops-base';
/** `manual/samples/ops-base/sample.json` の地物。 */
export const CZECH = asFeatureId('czech');
export const SLOVAKIA = asFeatureId('slovakia');
export const HUNGARY = asFeatureId('hungary');
export const OPS_FEATURES = [CZECH, SLOVAKIA, HUNGARY] as const;
/** 録画を始める年（3 つの国は 1900 年から続く）。 */
export const OPS_YEAR = 1950;
/**
 * 地図を拡大する中心と縮尺（1 度あたりのピクセル数）。3 つの国と、その南西の空いた陸地（現在の
 * オーストリア）が入る。縮尺は設定の［最大ズーム倍率］の既定値（50）の上限まで拡大する（それ以上は
 * 拡大できない）。
 */
const VIEW_CENTER = { lon: 16.8, lat: 48.6 } as const;
const VIEW_ZOOM = 50;

/** 地図の寄せ方（真ん中と、1 度あたりの画素）。 */
export interface OpsView {
  readonly center: WorldPos;
  readonly zoom: number;
}

/** 準備（録画の外）: ops-base を作って開き、年を合わせ、地図を寄せ、一覧を縮める。 */
export async function openOpsBase(
  page: Page,
  files: ScenarioFiles,
  options: { readonly year?: number; readonly view?: OpsView } = {},
): Promise<void> {
  await openSample(page, files, { sampleId: OPS_SAMPLE_ID, year: options.year ?? OPS_YEAR });
  await frameMapAt(page, options.view?.center ?? VIEW_CENTER, options.view?.zoom ?? VIEW_ZOOM);
  await expect(page.getByTestId('app-active-feature')).toHaveText('');
  // 一覧は 3 行が見えれば足りる。鍵を開けた後の右の欄を広くしておく。
  await setListHeight(page, 180);
}

/**
 * 検査（録画後）: メニューの［ファイル］→［名前を付けて保存］で `files.savedPath` へ保存する。保存で終わらない
 * セクションが、録画した操作の結果をファイルとして確認するのに使う（録画には含まれない）。
 */
export async function saveAsForCheck(page: Page, files: ScenarioFiles): Promise<void> {
  await page.getByTestId('menu-file').click();
  await page.getByTestId('menu-items-file').locator('[data-command="file.saveAs"]').click();
  const fileName = files.savedPath.split(/[\\/]/).pop() ?? '';
  await expect(page.getByTestId('statusbar-result')).toContainText(OVERWRITE_STRINGS.saved(fileName));
}

/** 描く道具（左の列の［▱ 面］［╱ 線］［· 点］）。 */
export type DrawTool = 'add.area' | 'add.line' | 'add.point';

/** 確定の欄のボタンの文（道具ごと）。 */
const COMPLETE_LABEL: Readonly<Record<DrawTool, string>> = {
  'add.area': ADD_STRINGS.completeFace,
  'add.line': ADD_STRINGS.completeLine,
  'add.point': ADD_STRINGS.completePoint,
};

/** {@link drawShape} の指定。 */
export interface DrawShapeOptions {
  readonly name: string;
  readonly kindLabel?: string;
  /** 道具を押す操作に付ける名前。 */
  readonly toolLabel?: string;
  /** 頂点を打つ操作の名前（最初の 1 点に付ける）。 */
  readonly placeLabel?: string;
  /** 確定を押す操作の名前。 */
  readonly completeLabel?: string;
  /** 名前を打つ操作の名前。 */
  readonly nameLabel?: string;
  /** ［保存］を押す操作の名前。 */
  readonly saveLabel?: string;
}

/**
 * 左列の描画ツールを押し、地図を順に押して頂点を置き、確定の欄のボタンを押し、表示された［新しい地物］の
 * 欄で名前（と種別）を入力して［保存］を押す。保存した地物が選択されるまで確認し、その id を返す。
 */
export async function drawShape(
  ctx: ScenarioContext,
  tool: DrawTool,
  points: readonly WorldPos[],
  options: DrawShapeOptions,
): Promise<string> {
  const { page } = ctx;
  const button = page.getByTestId(`tool-${tool}`);
  await ctx.click(button, label(options.toolLabel));
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('add-input-layer')).toBeVisible();
  await ctx.pause(500);
  for (const [i, at] of points.entries()) {
    await ctx.click(await ctx.mapPoint(at), i === 0 ? label(options.placeLabel) : undefined);
    await expect(page.getByTestId('add-vertex-count')).toHaveText(String(i + 1));
  }
  const complete = page.getByTestId('add-complete');
  await expect(complete).toHaveText(COMPLETE_LABEL[tool]);
  await ctx.click(complete, label(options.completeLabel));
  const form = page.getByTestId('add-property-form');
  await expect(form).toBeVisible();
  await ctx.pause(600);
  await ctx.type(page.getByTestId('add-name'), options.name, label(options.nameLabel));
  if (options.kindLabel !== undefined) await ctx.type(page.getByTestId('add-kind-label'), options.kindLabel);
  await ctx.pause(400);
  await ctx.click(page.getByTestId('add-save'), label(options.saveLabel));
  await expect(form).toHaveCount(0);
  const active = page.getByTestId('app-active-feature');
  await expect(active).toHaveText(/\S/);
  return ((await active.textContent()) ?? '').trim();
}

/** 検査（録画の後）: その年の頂点のうち、`at` から `tol` 度以内にある頂点の id（1 つに決まること）。 */
export function vertexIdNear(project: DomainProject, year: number, at: WorldPos, tol = 0.005): string {
  const hits = [...verticesAt(project, timePointYear(year)).byId.values()].filter(
    (v) => Math.abs(v.coordinate.lon - at.lon) <= tol && Math.abs(v.coordinate.lat - at.lat) <= tol,
  );
  expect(hits.map((v) => String(v.id)), `${JSON.stringify(at)} の頂点`).toHaveLength(1);
  return String(hits[0]!.id);
}

/** 検査（録画の後）: その年の対象地物の頂点 id 一覧（面は輪の順、線は経路の順、点は 1 つ）。 */
export function featureVertexIds(project: DomainProject, year: number, id: string): string[] {
  const f = featureByIdAt(project, timePointYear(year), asFeatureId(id));
  return f === undefined ? [] : referencedVertexIds(f).map(String);
}

/**
 * 検査（録画後）: `movedId` を動かした後の、その地物の頂点の並び。頂点を動かすと新しい番号になる（技術方針 §6.13）
 * ので、元の番号があった位置に、開始時のファイルに無い番号が 1 つ入っている。その番号を返す。
 */
export function renamedVertexId(before: readonly string[], after: readonly string[], movedId: string): string {
  expect(after, '動かした頂点の元の番号').not.toContain(movedId);
  const at = before.indexOf(movedId);
  const next = before[(at + 1) % before.length]!;
  const previous = before[(at + before.length - 1) % before.length]!;
  const id = after[(after.indexOf(previous) + 1) % after.length]!;
  expect(after[(after.indexOf(id) + 1) % after.length], '動かした頂点の隣').toBe(next);
  expect(before, '動かした頂点は新しい番号').not.toContain(id);
  return id;
}

function label(text: string | undefined): StepOptions | undefined {
  return text === undefined ? undefined : { label: text };
}
