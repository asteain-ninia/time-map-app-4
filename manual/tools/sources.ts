// マニュアルの見本の元データ（公開の地図データ）の一覧と、取り寄せ。
//
// 版を固定する: URL はタグを名指しし、取り寄せた後に SHA-256 を照合する。違えば使わずに止まる
// （同じ URL の中身が替わったら、見本の形も黙って替わるため）。記録は `manual/元データ.md`。
//
// 取り寄せた物は信頼しないデータとして扱う: 置き場（既定は `manual/.cache/`。追跡しない）に置くだけで、
// 実行はしない。JSON として読むのは呼び出し側。

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Natural Earth のベクターの版（GitHub の nvkelso/natural-earth-vector のタグ）。 */
export const NATURAL_EARTH_TAG = 'v5.1.2';

const NE_RAW = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${NATURAL_EARTH_TAG}/geojson`;

export interface SourceDataset {
  readonly url: string;
  readonly sha256: string;
  /** 置き場の中のファイル名。 */
  readonly fileName: string;
}

function ne(name: string, sha256: string): SourceDataset {
  return { url: `${NE_RAW}/${name}.geojson`, sha256, fileName: `ne-${NATURAL_EARTH_TAG}-${name}.geojson` };
}

/** 見本の定義の `sources` が名指しできるデータ。鍵は Natural Earth のファイル名から拡張子を除いたもの。 */
export const DATASETS = {
  ne_10m_admin_0_countries: ne('ne_10m_admin_0_countries', '239eec57ac17f100a11e2536cffc56752c318b50ae765b0918ff7aab4ce8f255'),
  ne_50m_admin_0_countries: ne('ne_50m_admin_0_countries', '3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb'),
  ne_110m_admin_0_countries: ne('ne_110m_admin_0_countries', '6866c877d39cba9c357620878839b336d569f8c662d3cfab4cb1dbe2d39c977f'),
  ne_10m_admin_1_states_provinces: ne('ne_10m_admin_1_states_provinces', '22d0e3ad85eb3e27f17cabf8ba2d50e554fbc27a87796ff891d958185da62fb5'),
  ne_50m_admin_1_states_provinces: ne('ne_50m_admin_1_states_provinces', '69a0e06e640b2d505858ae1cb63034e4677f3000b35a98e16312932b98c426b9'),
  ne_10m_lakes: ne('ne_10m_lakes', '2d036f53dedec578001c5c30c2959ee7d4eebc1306900fa4367c49929ec8f2d9'),
  ne_50m_lakes: ne('ne_50m_lakes', 'd350b75978b26fe839b797c2c529b2fb8f47fb3983c03f4964e36d5df9378a52'),
  ne_10m_lakes_historic: ne('ne_10m_lakes_historic', '43913ce0f5c18fe4d551d628b836af0da59ba193631767b5012a7f97b6a5b615'),
  ne_10m_populated_places_simple: ne('ne_10m_populated_places_simple', 'fd3fa867a320cbd5c5b6bb5bc550afeec2939fb2cef688e508007282a55ac42f'),
  // 係争地の見本（20- から）が使う層。
  ne_10m_admin_0_disputed_areas: ne('ne_10m_admin_0_disputed_areas', '9cafef8b7dfb6b164dc58f218f981f4ace9f716f6c03795d4c62d1ac9f3d50f5'),
  ne_10m_admin_0_boundary_lines_land: ne('ne_10m_admin_0_boundary_lines_land', '74d9c16229c095fde65943a9919e337682f044bcebccb120764f38edf3b70f4a'),
  ne_10m_admin_0_boundary_lines_disputed_areas: ne(
    'ne_10m_admin_0_boundary_lines_disputed_areas',
    '69f19da764e6982b43aebae4b1a356ffe74c33f2a3cdb462637c0ba8e969c30b',
  ),
} as const satisfies Record<string, SourceDataset>;

export type DatasetKey = keyof typeof DATASETS;

export function isDatasetKey(key: string): key is DatasetKey {
  return Object.prototype.hasOwnProperty.call(DATASETS, key);
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * データを置き場から読む。無ければ取り寄せて置く。どちらでも SHA-256 を照合し、違えば例外を投げる。
 */
export async function ensureDataset(key: DatasetKey, cacheDir: string): Promise<Uint8Array> {
  const ds = DATASETS[key];
  const path = join(cacheDir, ds.fileName);
  let bytes: Uint8Array;
  if (existsSync(path)) {
    bytes = readFileSync(path);
  } else {
    const res = await fetch(ds.url);
    if (!res.ok) throw new Error(`${ds.url} を取り寄せられない（HTTP ${res.status}）`);
    bytes = new Uint8Array(await res.arrayBuffer());
    const got = sha256Hex(bytes);
    if (got !== ds.sha256) {
      throw new Error(`${ds.url} の SHA-256 が記録と違う（記録 ${ds.sha256}、実物 ${got}）。置き場には書かない`);
    }
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(path, bytes);
  }
  const got = sha256Hex(bytes);
  if (got !== ds.sha256) {
    throw new Error(`${path} の SHA-256 が記録と違う（記録 ${ds.sha256}、実物 ${got}）。消して取り寄せ直す`);
  }
  return bytes;
}
