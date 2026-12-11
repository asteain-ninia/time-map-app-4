// マニュアルの見本のファイルを扱う部品。**録画の外（`prepare` と `verify`）だけで使う**。
//
// 次の見本の班へ（手本は `01-czechoslovakia.spec.ts`）:
//   - 準備: `openSample(page, files, { sampleId, year, frame })` 1 つで、見本の始まりのファイルを作り、
//     一時の置き場へ写して開き、年を合わせ、地図をその地物に寄せる。始まりのファイルは**毎回作り直す**
//     （`npm run manual:sample` と同じ生成器を `--out` で一時の置き場へ向ける）。`manual/out/` の古い
//     ファイルを使わないので、下絵や `sample.json` を替えた後も、録り直しはビルドと録画の 1 行で済む。
//   - 検査: `readSavedSample(files)` で保存したファイルを読み、`expectSampleFileClean` でアプリが開くときと
//     同じ順の検査（データ整合性チェックの食い違い 0 ほか）を通す。年ごとの姿は `featuresAtYear`・
//     `topLevelIdsAtYear`・`childIdsAtYear` で読み、変わっていないはずの年は `yearDigest` を始まりのファイルと
//     比べる。
//   - 書き出し: `publish: (files) => publishSampleFiles(files, id)` で、通った回だけ、その回の始まりの
//     ファイルを `manual/out/<id>.gimoza` に、保存した後のファイルを `manual/out/<id>-after.gimoza` に写す
//     （サイトの見本のページの「前後のファイル」がここから取る）。
//   - 上位領域は `effectiveParentId` で読む（終わった上位領域を記録の所属が指したまま残ることがある。B191）。

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';

import type { Feature } from '../../src/domain/feature';
import { effectiveParentId } from '../../src/domain/hierarchy/effective-parent';
import type { FeatureId } from '../../src/domain/ids';
import { manifestToProject, type DomainProject } from '../../src/domain/persistence/index';
import { timePointYear } from '../../src/domain/time/time-point';
import { loadTmapBytes } from '../../src/shell/io/load';
import { featuresAt, verticesAt } from '../../src/ui/live-lookup';
import { TOPOLOGY_PROBLEM } from '../../manual/tools/topology';
import { verifySampleBytes, type VerifyReport } from '../../manual/tools/verify';
import { jumpToYear, loadProject, worldToClient, type WorldPos } from '../helpers';

import type { ScenarioFiles } from './recorder';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 見本の前後のファイルの書き出し先（生成器の既定の書き出し先と同じ。追跡しない）。 */
export const SAMPLE_OUT_DIR = join(projectRoot, 'manual', 'out');

/**
 * 通った回だけ呼ぶ（`recordScenario` の `publish`）: その回の始まりのファイルを `manual/out/<id>.gimoza` に、
 * 保存した後のファイルを `manual/out/<id>-after.gimoza` に写す。動画と同じ回の物がそろう。
 */
export function publishSampleFiles(files: ScenarioFiles, sampleId: string): void {
  mkdirSync(SAMPLE_OUT_DIR, { recursive: true });
  copyFileSync(sampleStartIn(files, sampleId).pristinePath, join(SAMPLE_OUT_DIR, `${sampleId}.gimoza`));
  copyFileSync(files.savedPath, join(SAMPLE_OUT_DIR, `${sampleId}-after.gimoza`));
}

/** 見本の始まりのファイルの置き場（どちらも `files.workDir` の下）。 */
export interface SampleStart {
  /** 生成器が書いたまま、アプリで開かない控え。「変わっていないはずの年」を比べる元。 */
  readonly pristinePath: string;
  /** アプリで開く写し。画面の題にこの名前（`<見本の id>.gimoza`）が出る。 */
  readonly openedPath: string;
}

/** `files.workDir` の下の、見本の始まりのファイルの置き場。`openSample` と `verify` が同じ場所を引く。 */
export function sampleStartIn(files: ScenarioFiles, sampleId: string): SampleStart {
  return {
    pristinePath: join(files.workDir, 'generated', `${sampleId}.gimoza`),
    openedPath: join(files.workDir, 'opened', `${sampleId}.gimoza`),
  };
}

/**
 * 見本の始まりのファイルを作り直す（`manual/tools/cli.ts` を `--out` で一時の置き場へ向ける）。
 * 生成器は書いた物を自分で読み直して検査し、通らなければ終了コード 1 で止まる。
 */
export function generateSampleStart(files: ScenarioFiles, sampleId: string): SampleStart {
  const start = sampleStartIn(files, sampleId);
  const viteNode = join(projectRoot, 'node_modules', 'vite-node', 'vite-node.mjs');
  try {
    execFileSync(
      process.execPath,
      [viteNode, 'manual/tools/cli.ts', '--', sampleId, '--out', dirname(start.pristinePath)],
      { cwd: projectRoot, stdio: 'pipe' },
    );
  } catch (error) {
    const out = error as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(
      `見本 ${sampleId} の始まりのファイルを作れなかった:\n${String(out.stdout ?? '')}${String(out.stderr ?? error)}`,
    );
  }
  mkdirSync(dirname(start.openedPath), { recursive: true });
  copyFileSync(start.pristinePath, start.openedPath);
  return start;
}

/** {@link openSample} の指定。 */
export interface OpenSampleOptions {
  /** `manual/samples/<id>/` の id。 */
  readonly sampleId: string;
  /** 録画を始める年。 */
  readonly year: number;
  /**
   * 地図を寄せる地物。一覧のその行を押して（アプリが地物に合わせて寄る）、Esc で選びを外す。
   * その地物が `year` に居て、一覧の最上位の行に出ていること。
   */
  readonly frame?: FeatureId;
}

/**
 * 準備（録画の外）: 見本の始まりのファイルを作り、写しを開いて、年と地図を合わせる。
 * 開くのはメニューの「開く」と同じ流れ（E2E の投入口 `loadProject`。ネイティブの窓を出さない）。
 */
export async function openSample(page: Page, files: ScenarioFiles, options: OpenSampleOptions): Promise<SampleStart> {
  const start = generateSampleStart(files, options.sampleId);
  expect(await loadProject(page, start.openedPath), `見本 ${options.sampleId} を開けたか`).toBe('loaded');
  await expect(page.getByTestId('app-identity-file')).toHaveText(basename(start.openedPath));
  await jumpToYear(page, options.year);
  if (options.frame !== undefined) {
    await page.getByTestId(`feature-list-item-${options.frame}`).click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(options.frame);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    // 一覧の行に残る焦点の枠を外す（地図の左上の隅を押す。寄せた地物から遠く、何も選ばれない）。
    await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
  }
  return start;
}

/**
 * 準備（録画の外）: 右の欄の「地物一覧」と「選んだ地物」の境を引いて、一覧の高さを `listHeightPx` にする。
 * 鍵を開けると「選んだ地物」の下に保存の列が出て、欄の中が 100px ほどしか見えなくなるので、
 * 一覧の行が少ない見本では先に一覧を縮めておく。
 */
export async function setListHeight(page: Page, listHeightPx: number): Promise<void> {
  const list = await page.getByTestId('sidebar-panel-list').boundingBox();
  const splitter = await page.getByTestId('sidebar-splitter').boundingBox();
  if (list === null || splitter === null) throw new Error('右の欄の境が見つからない');
  const x = splitter.x + splitter.width / 2;
  const y = splitter.y + splitter.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, list.y + listHeightPx + splitter.height / 2, { steps: 8 });
  await page.mouse.up();
  const after = await page.getByTestId('sidebar-panel-list').boundingBox();
  expect(Math.abs((after?.height ?? 0) - listHeightPx), '一覧の高さが指定のとおりになったか').toBeLessThan(6);
}

/**
 * 準備（録画の外）: 地図を `center` に寄せ、1 度あたり `pxPerDeg` 画素ほどの縮尺にする。地図の上でホイールを回して
 * 寄り（離れ）、最後に `center` を地図の真ん中へ引いて動かす（「選択」の道具のまま、地物の無い所でも面の内側でも
 * 引けば地図が動く）。縮尺は設定の「最大ズーム倍率」で止まるので、細かく寄る見本は定義の `zoomMax` を上げておく。
 * 戻り値は寄せた後の縮尺（1 度あたりの画素）。ホイールの 1 回ぶんで縮尺が段で変わるので、`pxPerDeg` ちょうどにはならない。
 */
export async function frameMapAt(page: Page, center: WorldPos, pxPerDeg: number): Promise<number> {
  const layer = page.getByTestId('map-input-layer');
  const box = await layer.boundingBox();
  if (box === null) throw new Error('地図が無い');
  const zoomNow = async (): Promise<number> => Number((await layer.getAttribute('data-zoom')) ?? '0');
  const wheelAt = async (at: { x: number; y: number }, deltaY: number): Promise<void> => {
    const before = await zoomNow();
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, deltaY);
    await expect.poll(zoomNow, 'ホイールで縮尺が変わったか（最大・最小ズーム倍率で止まっていないか）').not.toBe(before);
  };
  const margin = 40;
  const targetOnMap = async (): Promise<{ x: number; y: number } | null> => {
    const at = await worldToClient(page, center);
    const inside = at.x > box.x + margin && at.x < box.x + box.width - margin && at.y > box.y + margin && at.y < box.y + box.height - margin;
    return inside ? at : null;
  };
  // 1. 寄せる所が地図の外なら、地図の真ん中で離れて、地図の中に入れる。
  for (let turn = 0; (await targetOnMap()) === null; turn += 1) {
    if (turn >= 60) throw new Error('離れても寄せる所が地図に入らない');
    await wheelAt({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, 60);
  }
  // 2. 寄せる所の上でホイールを回す（ポインタの下の所は動かない）。行き過ぎて向きが変わったら止める。
  let lastDirection = 0;
  for (let turn = 0; turn < 200; turn += 1) {
    const zoom = await zoomNow();
    if (zoom <= pxPerDeg * 1.15 && zoom >= pxPerDeg / 1.15) break;
    const direction = zoom < pxPerDeg ? -1 : 1;
    if (lastDirection !== 0 && direction !== lastDirection) break;
    lastDirection = direction;
    const at = await targetOnMap();
    if (at === null) throw new Error('寄せる所が地図の外へ出た');
    await wheelAt(at, direction * 60);
  }
  const from = await worldToClient(page, center);
  const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
  const after = await worldToClient(page, center);
  expect(Math.hypot(after.x - to.x, after.y - to.y), '寄せた所が地図の真ん中に来たか').toBeLessThan(6);
  return zoomNow();
}

/** 保存したファイル（と、比べる元の始まりのファイル）を読んだもの。 */
export interface SavedSample {
  readonly report: VerifyReport;
  readonly saved: DomainProject;
  readonly pristine: DomainProject;
}

/** ファイルを読み、アプリが開くときと同じ関門（ZIP と Zod）を通して領域の値にする。 */
export function readProjectFile(path: string): DomainProject {
  const loaded = loadTmapBytes(basename(path), readFileSync(path));
  if (!loaded.ok) throw new Error(`${path} を読めない: ${'message' in loaded ? loaded.message : loaded.reason}`);
  return manifestToProject(loaded.manifest);
}

/** 検査（録画の後）: 保存したファイルと、比べる元の始まりのファイルを読む。 */
export function readSavedSample(files: ScenarioFiles, sampleId: string): SavedSample {
  return {
    report: verifySampleBytes(readFileSync(files.savedPath), undefined),
    saved: readProjectFile(files.savedPath),
    pristine: readProjectFile(sampleStartIn(files, sampleId).pristinePath),
  };
}

/**
 * 穴あけで、穴と新しい地物の境が頂点を共有しない（B281。`src/domain/drill/proposal.ts`）ために、生成器の形の検査が
 * 言う「同じ座標に別の id の頂点」。{@link expectSampleFileClean} の `drilled` に、穴あけした年と、元の面・新しい
 * 地物の id と、打った点の数を渡すと、その年から後の錨の年ごとに、この組のこの数だけを除いて検査する（ほかの形の
 * 問題は今までどおり落とす）。B281 が直ったら、渡さなくてよくなる（渡したままだと数が合わずに落ちて気づける）。
 */
export interface DrilledPair {
  readonly year: number;
  readonly sourceId: string;
  readonly newId: string;
  /** 穴の頂点の数（同じ座標の組がこの数だけ出る）。 */
  readonly vertexCount: number;
}

/**
 * 保存したファイルを、アプリが開くときと同じ順の検査に通す（`manual/tools/verify.ts`）。
 * データ整合性チェックの食い違い 0・開くときの揃え直し 0・持ち主でない記録 0・生成器の形の検査 0・下絵が関門を通る。
 * 穴あけをした見本は `drilled` を渡す（{@link DrilledPair}）。
 */
export function expectSampleFileClean(report: VerifyReport, drilled: readonly DrilledPair[] = []): void {
  expect(report.loadError, '読み込み').toBeUndefined();
  expect(report.inconsistencies, 'データ整合性チェックの食い違い').toEqual([]);
  expect(report.autoRealigned, '開くときの揃え直し').toBe(0);
  expect(report.recordsOutsideOwnSeries, '歴史の錨に載った持ち主でない地物').toBe(0);
  const isDrillSeam = (d: DrilledPair) => (p: VerifyReport['topology'][number]) =>
    p.kind === TOPOLOGY_PROBLEM.SameCoordinateDifferentId &&
    p.year >= d.year &&
    [...p.featureIds].sort().join(' ') === [d.sourceId, d.newId].sort().join(' ');
  for (const d of drilled) {
    // 形の検査は錨の始まりの年ごとに見るので、穴あけの年とその後の錨の年に、同じ数ずつ出る。
    const byYear = new Map<number, number>();
    for (const p of report.topology.filter(isDrillSeam(d))) byYear.set(p.year, (byYear.get(p.year) ?? 0) + 1);
    expect(byYear.get(d.year), `穴あけの継ぎ目（${d.sourceId} と ${d.newId}。B281）`).toBe(d.vertexCount);
    for (const [year, n] of byYear) expect(n, `${String(year)} 年の穴あけの継ぎ目の数`).toBe(d.vertexCount);
  }
  expect(
    report.topology.filter((p) => !drilled.some((d) => isDrillSeam(d)(p))),
    '形の検査',
  ).toEqual([]);
  expect(report.basemap, '下絵').toBe('ok');
}

/** その年に居る地物（アプリの地図と一覧が使うのと同じ引き方）。 */
export function featuresAtYear(project: DomainProject, year: number): readonly Feature[] {
  return featuresAt(project, timePointYear(year));
}

/** その年に居る地物 1 つ（居なければ落とす）。 */
export function featureAtYear(project: DomainProject, year: number, id: string): Feature {
  const found = featuresAtYear(project, year).find((f) => String(f.id) === id);
  if (found === undefined) throw new Error(`${String(year)} 年に ${id} が居ない`);
  return found;
}

/** その地物の歴史の錨の［始まりの年, 終わりの年（終わりが空なら null）］の並び。 */
export function anchorSpans(project: DomainProject, id: string): [number, number | null][] {
  const history = project.histories.find((h) => String(h.featureId) === id);
  if (history === undefined) throw new Error(`${id} の歴史が無い`);
  return history.series.entries.map((e) => [e.start.year, e.end === null ? null : e.end.year]);
}

/** その年の最上位の地物の id（その年に居ない上位領域を指す記録は最上位と読む）。整列して返す。 */
export function topLevelIdsAtYear(project: DomainProject, year: number): string[] {
  const features = featuresAtYear(project, year);
  const present = new Set(features.map((f) => f.id));
  return features
    .filter((f) => effectiveParentId(f, present) === undefined)
    .map((f) => String(f.id))
    .sort();
}

/** その年に `parent` を上位領域とする地物の id。整列して返す。 */
export function childIdsAtYear(project: DomainProject, year: number, parent: FeatureId): string[] {
  const features = featuresAtYear(project, year);
  const present = new Set(features.map((f) => f.id));
  return features
    .filter((f) => effectiveParentId(f, present) === parent)
    .map((f) => String(f.id))
    .sort();
}

/**
 * その年の形だけの要約（頂点の座標と、面ごとの輪の頂点の並び）。名前・種別・上位領域が変わる年どうしで、
 * 形が変わっていないことを比べるのに使う。
 */
export function shapeDigest(project: DomainProject, year: number): string {
  const rings = featuresAt(project, timePointYear(year))
    .flatMap((f) => (f.kind === 'leaf' ? [[String(f.id), f.shape] as const] : []))
    .sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify({ vertices: vertexRows(project, year), rings }, digestReplacer);
}

/**
 * その年の頂点の座標だけの要約。地物の値（作業メモや名前）が変わる年どうしで、頂点の位置が変わっていない
 * ことを比べるのに使う。
 */
export function vertexDigest(project: DomainProject, year: number): string {
  return JSON.stringify(vertexRows(project, year));
}

/**
 * その年の姿の要約（居る地物の全部の値と、その年の頂点の座標）。2 つのファイルで同じ年の要約が等しければ、
 * その年の地図と一覧は同じに見える。Map と Set は鍵で整列して並べる。
 */
export function yearDigest(project: DomainProject, year: number): string {
  const features = [...featuresAt(project, timePointYear(year))].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return JSON.stringify({ features, vertices: vertexRows(project, year) }, digestReplacer);
}

/** その年の頂点の id と座標（id の順）。 */
function vertexRows(project: DomainProject, year: number): (readonly [string, number, number])[] {
  return [...verticesAt(project, timePointYear(year)).byId.values()]
    .map((v) => [String(v.id), v.coordinate.lon, v.coordinate.lat] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/** 要約の JSON で、Map と Set を鍵で整列して並べる。 */
function digestReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Map) return [...value.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  if (value instanceof Set) return [...value.values()].map(String).sort();
  return value;
}
