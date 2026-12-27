// OpenStreetMap の関係（relation）の外周を、API の `relation/<id>/full` の XML から 1 本の輪にする
// （見本 11 のバチカン市国の境）。取り寄せた XML は信頼しないデータとして扱い、読むのは要素の属性だけ。
//
// OSM のデータの利用条件は ODbL 1.0。表示の義務と、取り込んだ版は `manual/元データ.md` に書く。

import type { LonLat } from './thin';

/** 関係の外周の輪と、取り込んだ版。 */
export interface OsmOuterRing {
  readonly relationId: number;
  /** 関係の版（`version`）と、最後に直された日時（`timestamp`）。 */
  readonly version: number;
  readonly timestamp: string;
  /** 外周の点（閉じる点を繰り返さない）。 */
  readonly ring: LonLat[];
  /** 点ごとの OSM の node の id。 */
  readonly nodeIds: string[];
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/(\w+)="([^"]*)"/g)) out[m[1]!] = m[2]!;
  return out;
}

/**
 * `relation/<id>/full` の XML から、役割 `outer` の way を端でつないだ 1 本の輪を作る。外周が 1
 * 本の輪にならない（つながらない・閉じない・2 本以上ある）ときはエラーにする。
 */
export function osmOuterRing(xml: string, relationId: number): OsmOuterRing {
  const nodes = new Map<string, LonLat>();
  for (const m of xml.matchAll(/<node\b[^>]*>/g)) {
    const a = attrs(m[0]);
    if (a['id'] !== undefined && a['lon'] !== undefined && a['lat'] !== undefined) nodes.set(a['id'], [Number(a['lon']), Number(a['lat'])]);
  }
  const ways = new Map<string, string[]>();
  for (const m of xml.matchAll(/<way\b([^>]*)>([\s\S]*?)<\/way>/g)) {
    const id = attrs(m[1]!)['id'];
    if (id !== undefined) ways.set(id, [...m[2]!.matchAll(/<nd\b[^>]*ref="(\d+)"/g)].map((r) => r[1]!));
  }
  const rel = [...xml.matchAll(/<relation\b([^>]*)>([\s\S]*?)<\/relation>/g)].find((m) => attrs(m[1]!)['id'] === String(relationId));
  if (rel === undefined) throw new Error(`関係 ${String(relationId)} が XML に無い`);
  const relAttrs = attrs(rel[1]!);
  const outer = [...rel[2]!.matchAll(/<member\b[^>]*>/g)]
    .map((m) => attrs(m[0]))
    .filter((a) => a['type'] === 'way' && a['role'] === 'outer')
    .map((a) => {
      const w = ways.get(a['ref'] ?? '');
      if (w === undefined) throw new Error(`way ${a['ref'] ?? '?'} が XML に無い`);
      return [...w];
    });
  if (outer.length === 0) throw new Error('外周の way が無い');
  const chain = outer.shift()!;
  while (outer.length > 0) {
    const tail = chain[chain.length - 1];
    const i = outer.findIndex((w) => w[0] === tail || w[w.length - 1] === tail);
    if (i < 0) throw new Error('外周の way がつながらない（2 本以上の輪か、欠けがある）');
    const w = outer.splice(i, 1)[0]!;
    chain.push(...(w[0] === tail ? w : [...w].reverse()).slice(1));
  }
  if (chain[0] !== chain[chain.length - 1]) throw new Error('外周が閉じない');
  const nodeIds = chain.slice(0, -1);
  const ring = nodeIds.map((id) => {
    const p = nodes.get(id);
    if (p === undefined) throw new Error(`node ${id} が XML に無い`);
    return p;
  });
  return { relationId, version: Number(relAttrs['version']), timestamp: relAttrs['timestamp'] ?? '', ring, nodeIds };
}
