// .gimoza の集約地物と、下位領域の数を並べる。
//
// 実データの集約地物は、デーレ共和国・正統ノル王国・ラヴィエンド・ウィル同君王国。
// 全部入りと間引いたものとで、下位領域の数が同じなら正しい。違えば、間引きで面の所属が
// 変わっている。
//
//   node derle-import/tools/inspect-hierarchy.mjs derle-import/derle-world-full.gimoza [...]

import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error('.gimoza のパスを 1 つ以上指定してください。');
  process.exit(1);
}

for (const path of paths) {
  const zip = unzipSync(new Uint8Array(readFileSync(path)));
  const manifest = JSON.parse(strFromU8(zip['manifest.json']));

  // 同じ地物が複数の歴史の錨に出てくるので、id でまとめてから数える。
  const byId = new Map();
  for (const history of manifest.histories) {
    for (const entry of history.entries ?? []) {
      for (const feature of entry.anchor?.snapshot?.features ?? []) byId.set(feature.id, feature);
    }
  }
  const childCount = new Map();
  for (const feature of byId.values()) {
    if (feature.parentId) childCount.set(feature.parentId, (childCount.get(feature.parentId) ?? 0) + 1);
  }
  const aggregates = [...byId.values()].filter((f) => f.kind === 'aggregate');

  console.log(`${path}`);
  console.log(`  履歴 ${manifest.histories.length} / 地物 ${byId.size} / 集約 ${aggregates.length}`);
  for (const aggregate of aggregates) {
    const name = aggregate.attributes?.name ?? '(名前なし)';
    console.log(`   ${aggregate.id} ${name} — 子 ${childCount.get(aggregate.id) ?? 0}`);
  }
}
