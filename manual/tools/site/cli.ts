// マニュアルの静的サイトを組み立てて確かめる（`npm run manual:site`）。
//
// 順に:
//   1. `manual/site` と `manual/samples/*/page.json` から `manual/dist/site` を組み立てる。動画と見本の
//      ファイルを写し、手順の時刻を動画の記録（動画の横の `<名前>.json`）の操作の名前から引く（`build.ts`）
//   2. ページに出てくる画面の名前（［ ］の中身）を、アプリの文言の表と突き合わせる（`names.ts`）
//   3. `/time-map-app-4/` の下に配って、全部のリンクとスタイルシートの `url()`（フォント）が 200 で返るかを
//      確かめる（`links.ts`）。外へのリンクは、見本のページの出典の URL だけを通す（取りには行かない）
// 2 か 3 で 1 件でも見つかれば、終了コードを 1 にする。
//
// 引数:
//   --sample-files <ディレクトリ>  見本の前後の .gimoza の置き場（既定 manual/out。生成器の書き出し先）
// 動画とその記録の置き場は録画と同じ `MANUAL_VIDEO_DIR`（既定 manual/dist/videos）、操作の章の静止画は `MANUAL_STILL_DIR`
// （既定 manual/dist/stills）。

import { execSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSite } from './build';
import { BASE_PATH, checkLinks, startServer } from './links';
import { buildNameIndex, checkScreenNames, loadRepoCatalog } from './names';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const manualDir = join(repoRoot, 'manual');

function argValue(name: string): string | undefined {
  const args = process.argv.slice(2);
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function git(args: string): string {
  return execSync(`git ${args}`, { cwd: repoRoot, encoding: 'utf8' }).trim();
}

/** 手元の時計の日付（`toISOString` は UTC なので、夜 9 時より後は前の日になる）。 */
function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const outDir = join(manualDir, 'dist', 'site');
const result = buildSite({
  siteDir: join(manualDir, 'site'),
  samplesDir: join(manualDir, 'samples'),
  videoDir: resolve(process.env['MANUAL_VIDEO_DIR'] ?? join(manualDir, 'dist', 'videos')),
  stillDir: resolve(process.env['MANUAL_STILL_DIR'] ?? join(manualDir, 'dist', 'stills')),
  sampleFilesDir: resolve(argValue('--sample-files') ?? join(manualDir, 'out')),
  outDir,
  stamp: {
    commit: git('rev-parse --short HEAD'),
    dirty: git('status --porcelain') !== '',
    builtAt: localDate(new Date()),
  },
});
console.log(
  `組み立て: ${result.pages.size} ページ・${result.files.length} ファイル（見本 ${result.samples.ready} / ${result.samples.total} 本）→ ${outDir}`,
);
const byHand = [...result.steps.handTimed];
const byHandCount = byHand.reduce((sum, [, count]) => sum + count, 0);
console.log(
  `手順の時刻: ${result.steps.total} 件のうち ${result.steps.total - byHandCount} 件を、動画の記録の操作の名前から引いた` +
    (byHandCount === 0
      ? ''
      : `。手で書いた ${byHandCount} 件（${byHand.map(([where, count]) => `${where} ${count} 件`).join('・')}）は、録り直しても引き直されない`),
);

// 画面の名前の突き合わせ
const catalog = await loadRepoCatalog(repoRoot);
let failed = false;
if (catalog.loadErrors.length > 0) {
  console.error(`文言の表を読み込めなかった: ${catalog.loadErrors.map((e) => e.file).join(', ')}`);
  failed = true;
}
const names = checkScreenNames(result.pages, buildNameIndex(catalog));
console.log(`画面の名前: ${names.used.size} 種（表に無いもの ${names.unknown.length}）`);
for (const u of names.unknown) console.error(`  表に無い名前: ［${u.name}］（${u.page}）`);
if (names.unknown.length > 0) failed = true;

// リンクの確かめ
const server = await startServer(outDir);
try {
  const links = await checkLinks(outDir, server.origin, result.externalLinks);
  console.log(
    `リンク: ${links.pages.length} ページ・スタイルシート ${links.stylesheets.length} 個・行き先 ${links.fetched} 件を ${BASE_PATH} の下で確かめた（問題 ${links.problems.length}）。出典の外へのリンク ${links.external} 件は書き方だけを見た`,
  );
  for (const p of links.problems) console.error(`  ${p.page}: ${p.ref} … ${p.problem}`);
  if (links.problems.length > 0) failed = true;
} finally {
  await server.close();
}

if (failed) {
  console.error('マニュアルの組み立ては失敗しました。');
  process.exitCode = 1;
}
