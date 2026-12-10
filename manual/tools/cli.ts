// 見本の始まりのファイル（.gimoza）を作る（`npm run manual:sample -- <見本の id>...`）。
//
// 1. `manual/samples/<id>/sample.json` を読んで検査する。
// 2. 定義が名指しした元データを置き場から読む（無ければ取り寄せる。SHA-256 を照合する。sources.ts）。
// 3. アプリの関数でプロジェクトを組み立て（build.ts）、アプリの保存と同じ `serialize` と `buildTmap` で書く。
// 4. 書いたファイルをディスクから読み直し、アプリの読み込みの流れと生成器の形の検査に通す（verify.ts）。
//    通らなければ書いたファイルを消して、終了コード 1 で止まる。
//
// 引数: <見本の id>...（省略すると全部）、--cache <元データの置き場>（既定 manual/.cache）、
//       --out <出力先>（既定 manual/out）、--samples <定義の置き場>（既定 manual/samples。試しの定義を外に置くとき）
// 出力: <出力先>/<id>.gimoza と <出力先>/<id>.log.json（組み立ての記録と確かめの結果）

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serialize } from '../../src/domain/persistence/index';
import { buildTmap } from '../../src/shell/io/tmap';

import { buildSampleProject } from './build';
import { parseSampleDefinition } from './definition';
import { parseCollection, type GeoJsonCollection } from './geojson';
import { ensureDataset, sha256Hex, type DatasetKey } from './sources';
import { verifySampleBytes } from './verify';

const manualDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** 追跡している下絵（出界図の様式で標高の段を塗った物。国境・経緯線・文字なし）。様式は basemap/style.json、作り方は make-basemap.py。 */
const BASEMAP_PATH = join(manualDir, 'basemap', 'derle-style-etopo2022-8192x4096.png');

function argValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const cacheDir = resolve(argValue(args, '--cache') ?? join(manualDir, '.cache'));
  const outDir = resolve(argValue(args, '--out') ?? join(manualDir, 'out'));
  const optionValues = new Set([argValue(args, '--cache'), argValue(args, '--out'), argValue(args, '--samples')]);
  const named = args.filter((a) => !a.startsWith('--') && !optionValues.has(a));
  const samplesDir = resolve(argValue(args, '--samples') ?? join(manualDir, 'samples'));
  const ids = named.length > 0 ? named : readdirSync(samplesDir).filter((d) => existsSync(join(samplesDir, d, 'sample.json')));

  const basemap = readFileSync(BASEMAP_PATH);
  mkdirSync(outDir, { recursive: true });
  let failed = 0;
  for (const id of ids) {
    const defPath = join(samplesDir, id, 'sample.json');
    const def = parseSampleDefinition(JSON.parse(readFileSync(defPath, 'utf8')));
    const collections: Record<string, GeoJsonCollection> = {};
    const sourceHashes: Record<string, string> = {};
    for (const [alias, key] of Object.entries(def.sources)) {
      const bytes = await ensureDataset(key as DatasetKey, cacheDir);
      collections[alias] = parseCollection(new TextDecoder().decode(bytes), key);
      sourceHashes[key] = sha256Hex(bytes);
    }
    const { project, log } = buildSampleProject(def, collections);
    const bytes = buildTmap({ manifest: serialize(project), baseMapImage: basemap });
    const outPath = join(outDir, `${id}.gimoza`);
    writeFileSync(outPath, bytes);
    const report = verifySampleBytes(readFileSync(outPath), project);

    const vertexIds = new Set<string>();
    for (const h of project.histories) for (const e of h.series.entries) for (const v of e.anchor.snapshot.vertices.byId.keys()) vertexIds.add(v);
    const summary = {
      id,
      title: def.title,
      file: outPath,
      bytes: bytes.length,
      sha256: sha256Hex(bytes),
      features: project.histories.length,
      vertices: vertexIds.size,
      sources: sourceHashes,
      basemap: { file: BASEMAP_PATH, sha256: sha256Hex(basemap) },
      build: log,
      verify: report,
    };
    writeFileSync(join(outDir, `${id}.log.json`), `${JSON.stringify(summary, null, 2)}\n`);
    if (report.ok) {
      console.log(`${id}: 書いた ${outPath}（${(bytes.length / 1e6).toFixed(2)} MB、地物 ${summary.features}、頂点 ${summary.vertices}）。食い違い 0・揃え直し 0・修復 0、形の検査 0 件`);
    } else {
      failed += 1;
      rmSync(outPath);
      console.error(`${id}: 確かめが通らないので消した。記録は ${join(outDir, `${id}.log.json`)}`);
      console.error(JSON.stringify({ ...report, inconsistencies: report.inconsistencies.slice(0, 10), topology: report.topology.slice(0, 10) }, null, 2));
    }
  }
  return failed === 0 ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
