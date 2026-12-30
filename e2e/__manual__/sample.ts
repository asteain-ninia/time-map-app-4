// マニュアルの見本のファイルを扱う部品。**録画の外（`prepare` と `verify`）だけで使う**。
//
// 次の見本の班へ（手本は `01-czechoslovakia.spec.ts`）:
//   - 準備: `openSample(page, files, { sampleId, year, frame })` 1 つで、見本の始まりのファイルを作り、
//     一時の置き場へ写して開き、年を合わせ、地図をその地物に寄せる。始まりのファイルは**毎回作り直す**
//     （`npm run manual:sample` と同じ生成器を `--out` で一時の置き場へ向ける）。`manual/out/` の古い
//     ファイルを使わないので、下絵や `sample.json` を替えた後も、録り直しはビルドと録画の 1 行で済む。
//   - 検査: `readSavedSample(files)` で保存したファイルを読み、`expectSampleFileClean` でアプリが開くときと
//     同じ順の検査（データ整合性チェックの食い違い 0 ほか）を通す。穴あけをした見本は `expectDrilledHoleShared` で、
//     穴と新しい地物の外周が同じ頂点を引くことを見る。歴上点ごとの姿は `featuresAtTime`・
//     `topLevelIdsAtTime`・`childIdsAtTime` で読み、変わっていないはずの年は `timeDigest` を始まりのファイルと
//     比べる。
//   - 書き出し: `publish: (files) => publishSampleFiles(files, id)` で、通った回だけ、その回の始まりの
//     ファイルを `manual/out/<id>.gimoza` に、保存した後のファイルを `manual/out/<id>-after.gimoza` に写す
//     （サイトの見本のページの「操作前後のファイル」がここから取る）。
//   - 上位領域は `effectiveParentId` で読む（終わった上位領域を記録の所属が指したまま残ることがある。B191）。

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';

import { FEATURE_KIND, type Feature } from '../../src/domain/feature';
import { effectiveParentId } from '../../src/domain/hierarchy/effective-parent';
import type { FeatureId, VertexId } from '../../src/domain/ids';
import { manifestToProject, type DomainProject } from '../../src/domain/persistence/index';
import { RING_KIND } from '../../src/domain/ring';
import type { TimePoint, TimeValue } from '../../src/domain/time/time-point';
import { loadTmapBytes } from '../../src/shell/io/load';
import { featuresAt, verticesAt } from '../../src/ui/live-lookup';
import { RAIL_STRINGS } from '../../src/ui/timeline/rail-strings';
import { formatTimePoint } from '../../src/ui/timeline/time-display';
import { verifySampleBytes, type VerifyReport } from '../../manual/tools/verify';
import { jumpControls, jumpToYear, loadProject, worldToClient, type WorldPos } from '../helpers';

import type { ScenarioFiles } from './recorder';
import { toTimePoint, whenText, type When } from './when';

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
 * 見本の初期ファイルを作り直す（`manual/tools/cli.ts` を `--out` で一時的な出力先へ向ける）。
 * 生成器は出力した内容を自分で読み直して検査し、通らなければ終了コード 1 で止まる。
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
  /**
   * 録画を始める暦上の時点。年だけなら数値、月・月日までなら `timePointYearMonth`・
   * `timePointYearMonthDay`。地物が年の途中から始まる見本は、その日まで進めてから開かないと一覧に
   * 地物が出ない（見本 21）。
   */
  readonly year: When;
  /**
   * 地図を合わせる地物。一覧のその行を押して（アプリが地物に合わせて表示範囲を動かす）、Esc で
   * 選択を解除する。その地物が `year` に存在し、一覧の最上位の行に表示されていること。
   */
  readonly frame?: FeatureId;
}

/** 準備（録画外）で月・月日までの歴上点へ進める。録画の中の同じ操作は `steps.ts` の `jumpDay`・`jumpMonth`。 */
async function jumpToMonthOrDay(page: Page, at: TimePoint): Promise<void> {
  if (at.granularity === 'year') throw new Error('月のある歴上点を渡す');
  const jump = jumpControls(page);
  const title = RAIL_STRINGS.jumpFieldTitle;
  const field = (label: string) => page.getByLabel(label, { exact: true });
  await jump.year.fill(String(at.year));
  await page.getByTestId('rail-ymd-button').click();
  const fields: readonly (readonly [string, string, number])[] =
    at.granularity === 'yearMonthDay'
      ? [
          [RAIL_STRINGS.jumpFieldMonthLabel(title), RAIL_STRINGS.jumpFieldMonthUnsetLabel(title), at.month],
          [RAIL_STRINGS.jumpFieldDayLabel(title), RAIL_STRINGS.jumpFieldDayUnsetLabel(title), at.day],
        ]
      : [[RAIL_STRINGS.jumpFieldMonthLabel(title), RAIL_STRINGS.jumpFieldMonthUnsetLabel(title), at.month]];
  for (const [input, unset, value] of fields) {
    const toggle = field(unset);
    if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click();
    await field(input).fill(String(value));
  }
  if (at.granularity === 'yearMonth') {
    const dayUnset = field(RAIL_STRINGS.jumpFieldDayUnsetLabel(title));
    if ((await dayUnset.getAttribute('aria-pressed')) !== 'true') await dayUnset.click();
  }
  await jump.go.click();
  await expect(page.getByTestId('timeline-current')).toHaveText(whenText(at));
}

/**
 * 準備（録画外）: 見本の初期ファイルを作り、コピーを開いて、年と地図を合わせる。開くのはメニューの
 * 「開く」と同じ流れ（E2E 用の `loadProject`。ネイティブのダイアログを出さない）。
 */
export async function openSample(page: Page, files: ScenarioFiles, options: OpenSampleOptions): Promise<SampleStart> {
  const start = generateSampleStart(files, options.sampleId);
  expect(await loadProject(page, start.openedPath), `見本 ${options.sampleId} を開けたか`).toBe('loaded');
  await expect(page.getByTestId('app-identity-file')).toHaveText(basename(start.openedPath));
  if (typeof options.year === 'number') {
    await jumpToYear(page, options.year);
  } else {
    await jumpToMonthOrDay(page, options.year);
  }
  if (options.frame !== undefined) {
    await page.getByTestId(`feature-list-item-${options.frame}`).click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(options.frame);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    // 一覧の行に残るフォーカス枠を外す（地図の左上の隅を押す。表示を合わせた地物から遠く、何も
    // 選択されない）。
    await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
  }
  return start;
}

/**
 * 準備（録画の外）: 右の欄の「地物一覧」と「選んだ地物」の境界をドラッグして、一覧の高さを `listHeightPx`
 * にする。鍵を開けると「選んだ地物」の下に保存の列が出て、欄の中が 100px ほどしか見えなくなるので、一覧の
 * 行が少ない見本では先に一覧を縮めておく。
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
 * 準備（録画の外）: 地図を `center` に移動し、1 度あたり `pxPerDeg` 画素ほどの縮尺にする。地図の上でホイールを回して
 * 拡大（縮小）し、最後に `center` を地図の中央へドラッグして移動する（「選択」ツールのまま、地物のない所でも面の
 * 内側でもドラッグすれば地図が移動する）。縮尺は設定の「最大ズーム倍率」で止まるので、細かく拡大する見本は定義の
 * `zoomMax` を上げておく。戻り値は調整後の縮尺（1 度あたりの画素数）。ホイールの 1 回分で縮尺が段階的に変わるので、
 * `pxPerDeg` ちょうどにはならない。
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

/** ファイルを読み、アプリが開くときと同じ読み込み時の検査（ZIP と Zod）を通して領域の値にする。 */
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
 * 保存したファイルを、アプリが開くときと同じ順の検査に通す（`manual/tools/verify.ts`）。確認項目は、データ整合性
 * チェックの食い違い 0・開くときの揃え直し 0・持ち主でない記録 0・生成器の形状検査 0・下絵が読み込み時の検査に通ること。
 * 形状検査は「同じ座標に別の id の頂点」も検出するので、穴あけの穴の縁と新しい地物の外周が同じ頂点を参照することも、
 * ここで確認する。
 */
export function expectSampleFileClean(report: VerifyReport): void {
  expect(report.loadError, '読み込み').toBeUndefined();
  expect(report.inconsistencies, 'データ整合性チェックの食い違い').toEqual([]);
  expect(report.autoRealigned, '開くときの揃え直し').toBe(0);
  expect(report.recordsOutsideOwnSeries, '歴史の錨に載った持ち主でない地物').toBe(0);
  expect(report.topology, '形の検査').toEqual([]);
  expect(report.basemap, '下絵').toBe('ok');
}

/**
 * 穴あけの検査: 元の面のその年の穴が 1 つで、新しい地物の外周（1 本）と同じ頂点 id の輪であること（穴あけは穴の縁を
 * 共有頂点にする。B281）。共有する頂点の数（= 新しい地物の外周の頂点の数）を返す。
 */
export function expectDrilledHoleShared(project: DomainProject, at: When, sourceId: string, newId: string): number {
  const source = featureAtTime(project, at, sourceId);
  const created = featureAtTime(project, at, newId);
  if (source.kind !== FEATURE_KIND.Leaf || created.kind !== FEATURE_KIND.Leaf) throw new Error(`${sourceId} か ${newId} が面ではない`);
  const holes = source.shape.rings.filter((r) => r.kind === RING_KIND.Hole);
  const outer = created.shape.rings.filter((r) => r.kind === RING_KIND.Territory);
  expect(holes, `${whenText(at)}の ${sourceId} の穴`).toHaveLength(1);
  expect(outer, `${whenText(at)}の ${newId} の外周`).toHaveLength(1);
  const sorted = (ids: readonly VertexId[]) => ids.map(String).sort();
  expect(sorted(holes[0]!.vertexIds), `${sourceId} の穴と ${newId} の外周が同じ頂点を引く`).toEqual(sorted(outer[0]!.vertexIds));
  return outer[0]!.vertexIds.length;
}

/** その歴上点に存在する地物（アプリの地図と一覧が使うのと同じ引き方）。 */
export function featuresAtTime(project: DomainProject, at: When): readonly Feature[] {
  return featuresAt(project, toTimePoint(at));
}

/** その歴上点に存在する地物 1 つ（存在しなければ落とす）。 */
export function featureAtTime(project: DomainProject, at: When, id: string): Feature {
  const found = featuresAtTime(project, at).find((f) => String(f.id) === id);
  if (found === undefined) throw new Error(`${whenText(at)}に ${id} が存在しない`);
  return found;
}

/** 年だけの歴上点は年の数、月日のある歴上点は「1889年11月2日」。 */
function spanEnd(at: TimeValue): number | string {
  return at.granularity === 'year' ? at.year : formatTimePoint(at);
}

/** その地物の歴史の錨の［始まり, 終わり（終わりが空なら null）］の並び。 */
export function anchorSpans(project: DomainProject, id: string): [number | string, number | string | null][] {
  const history = project.histories.find((h) => String(h.featureId) === id);
  if (history === undefined) throw new Error(`${id} の歴史が無い`);
  return history.series.entries.map((e) => [spanEnd(e.start), e.end === null ? null : spanEnd(e.end)]);
}

/** その時点の最上位の地物の id（その時点に存在しない上位領域を指す記録は最上位として扱う）。整列して返す。 */
export function topLevelIdsAtTime(project: DomainProject, at: When): string[] {
  const features = featuresAtTime(project, at);
  const present = new Set(features.map((f) => f.id));
  return features
    .filter((f) => effectiveParentId(f, present) === undefined)
    .map((f) => String(f.id))
    .sort();
}

/** その歴上点に `parent` を上位領域とする地物の id。整列して返す。 */
export function childIdsAtTime(project: DomainProject, at: When, parent: FeatureId): string[] {
  const features = featuresAtTime(project, at);
  const present = new Set(features.map((f) => f.id));
  return features
    .filter((f) => effectiveParentId(f, present) === parent)
    .map((f) => String(f.id))
    .sort();
}

/**
 * その時点の形状だけの要約（頂点の座標と、面ごとの輪の頂点の並び）。名前・種別・上位領域が変わる年同士で、
 * 形状が変わっていないことを比較するのに使う。
 */
export function shapeDigest(project: DomainProject, at: When): string {
  const rings = featuresAt(project, toTimePoint(at))
    .flatMap((f) => (f.kind === 'leaf' ? [[String(f.id), f.shape] as const] : []))
    .sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify({ vertices: vertexRows(project, at), rings }, digestReplacer);
}

/**
 * その時点の頂点の座標だけの要約。地物の値（作業メモや名前）が変わる年同士で、頂点の位置が
 * 変わっていないことを比較するのに使う。
 */
export function vertexDigest(project: DomainProject, at: When): string {
  return JSON.stringify(vertexRows(project, at));
}

/**
 * その時点の状態の要約（存在する地物の全部の値と、その時点の頂点の座標）。2 つのファイルで同じ年の要約が
 * 等しければ、その時点の地図と一覧は同じに見える。Map と Set はキーで整列して並べる。
 */
export function timeDigest(project: DomainProject, at: When): string {
  const features = [...featuresAt(project, toTimePoint(at))].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return JSON.stringify({ features, vertices: vertexRows(project, at) }, digestReplacer);
}

/** その歴上点の頂点の id と座標（id の順）。 */
function vertexRows(project: DomainProject, at: When): (readonly [string, number, number])[] {
  return [...verticesAt(project, toTimePoint(at)).byId.values()]
    .map((v) => [String(v.id), v.coordinate.lon, v.coordinate.lat] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/** 要約の JSON で、Map と Set を鍵で整列して並べる。 */
function digestReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Map) return [...value.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  if (value instanceof Set) return [...value.values()].map(String).sort();
  return value;
}
