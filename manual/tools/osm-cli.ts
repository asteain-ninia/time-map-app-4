// OpenStreetMap の関係の外周を、見本の境の点の一覧（JSON）に書き出す。
//
//   npx vite-node manual/tools/osm-cli.ts -- <取り寄せた XML> <関係の id> <書き出す JSON>
//
// XML は `https://api.openstreetmap.org/api/0.6/relation/<id>/full` を取り寄せた物（置き場は追跡しない）。
// 書き出す JSON は見本のフォルダに置いて追跡する（OSM は日々直されるので、取り込んだ版を固定する）。
// 見本 11 では `manual/samples/11-vatican/boundary.json`。利用条件と表示の義務は `manual/元データ.md`。

import { readFileSync, writeFileSync } from 'node:fs';

import { osmOuterRing } from './osm';

const [xmlPath, relationArg, outPath] = process.argv.slice(2).filter((a) => a !== '--');
if (xmlPath === undefined || relationArg === undefined || outPath === undefined) {
  throw new Error('引数: <取り寄せた XML> <関係の id> <書き出す JSON>');
}
const relationId = Number(relationArg);
const r = osmOuterRing(readFileSync(xmlPath, 'utf8'), relationId);
const out = {
  note: '経度・緯度（度）。OpenStreetMap の関係の外周の輪（閉じる点を繰り返さない）。manual/tools/osm-cli.ts で書き出した',
  source: `https://api.openstreetmap.org/api/0.6/relation/${String(relationId)}/full`,
  license: 'ODbL 1.0（https://opendatacommons.org/licenses/odbl/1-0/）',
  attribution: '© OpenStreetMap contributors（https://www.openstreetmap.org/copyright）',
  relationId: r.relationId,
  version: r.version,
  timestamp: r.timestamp,
  count: r.ring.length,
  nodeIds: r.nodeIds,
  ring: r.ring,
};
writeFileSync(outPath, `${JSON.stringify(out, null, 1)}\n`);
console.log(`関係 ${String(relationId)}（版 ${String(r.version)}、${r.timestamp}）の外周 ${String(r.ring.length)} 点を ${outPath} に書いた`);
