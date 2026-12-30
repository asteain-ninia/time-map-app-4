// マニュアルの見本の元データ（公開の地図データ）の一覧と、取り寄せ。
//
// 版を固定する: URL はタグを名指しし、取り寄せた後に SHA-256 を照合する。違えば使わずに止まる
// （同じ URL の中身が替わったら、見本の形も黙って替わるため）。記録は `manual/元データ.md`。
//
// 取り寄せた物は信頼しないデータとして扱う: 置き場（既定は `manual/.cache/`。追跡しない）に置くだけで、
// 実行はしない。JSON として読むのは呼び出し側。
//
// 大きな元データから見本に要る所だけを抜き出した物と、出典の地図からなぞった物は、`manual/data/` に追跡して
// 置く（取り寄せ先の URL が無い）。読むときに同じく SHA-256 を照合する。作り方と出典は `manual/元データ.md`。

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Natural Earth のベクターの版（GitHub の nvkelso/natural-earth-vector のタグ）。 */
export const NATURAL_EARTH_TAG = 'v5.1.2';

const NE_RAW = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${NATURAL_EARTH_TAG}/geojson`;

/** 追跡している元データ（抜き出し・なぞった物）の置き場。 */
export const TRACKED_DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data');

export type SourceDataset =
  /** 取り寄せる物。`fileName` は置き場の中のファイル名。 */
  | { readonly kind: 'remote'; readonly url: string; readonly sha256: string; readonly fileName: string }
  /** 追跡している物。`fileName` は `manual/data/` の中のファイル名。 */
  | { readonly kind: 'tracked'; readonly sha256: string; readonly fileName: string };

function ne(name: string, sha256: string): SourceDataset {
  return { kind: 'remote', url: `${NE_RAW}/${name}.geojson`, sha256, fileName: `ne-${NATURAL_EARTH_TAG}-${name}.geojson` };
}

function tracked(fileName: string, sha256: string): SourceDataset {
  return { kind: 'tracked', sha256, fileName };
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
  /** Cliopatria v0.2.2 のポーランド・リトアニア共和国（1769〜1771 年の行）。作り方は `cliopatria-poland.py`。 */
  cliopatria_plc_1771: tracked('cliopatria-v0.2.2-plc-1771.geojson', 'cc79eaed3c8cf36658778866208e446401188c3a8fe69358371401548dae2a70'),
  /**
   * 見本 17 の 1922〜1969 年のクウェートと中立地帯。Natural Earth のクウェートと、Commons の地図（パブリックドメイン）
   * を重ね合わせて写した中立地帯から組んだ。作り方は `neutral-zone.py`。
   */
  kuwait_neutral_zone_1922: tracked('kuwait-neutral-zone-1922.geojson', '536257356b065bd541ecaa11829fb92572266b91f07781117d1403c3f105484c'),
  /** 見本 15 のベルリンの壁の線（ベルリン州の 1989 年の壁の位置から。作り方は `berlin-wall.py`）。 */
  berlin_wall_1989: tracked('berlin-wall-1989.geojson', '78e2c721ffa37069164c849df648e144710d4edf6e8dabe3e6d57e776e684071'),
  /**
   * 見本 24 のエジプトとスーダン（境界の 2 つの土地を除いたもの）と、その 2 つの土地。Natural Earth の国と係争地の
   * 層から、境界の頂点が一致するように作成した。作り方は `egypt-sudan.py`。
   */
  egypt_sudan_1899: tracked('egypt-sudan-1899.geojson', '6333ccebae70fdaee4171269bdf735c64a1ffe83e5a92315c043cdbf7d214b88'),
  // 係争地の見本（20- から）が使う層。
  ne_10m_admin_0_disputed_areas: ne('ne_10m_admin_0_disputed_areas', '9cafef8b7dfb6b164dc58f218f981f4ace9f716f6c03795d4c62d1ac9f3d50f5'),
} as const satisfies Record<string, SourceDataset>;

export type DatasetKey = keyof typeof DATASETS;

export function isDatasetKey(key: string): key is DatasetKey {
  return Object.prototype.hasOwnProperty.call(DATASETS, key);
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** 追跡している元データを読み、SHA-256 を照合する。違えば例外を投げる。 */
export function readTrackedDataset(ds: Extract<SourceDataset, { kind: 'tracked' }>, dataDir: string = TRACKED_DATA_DIR): Uint8Array {
  const path = join(dataDir, ds.fileName);
  if (!existsSync(path)) throw new Error(`${path} が無い（追跡している元データ）`);
  const bytes = readFileSync(path);
  const got = sha256Hex(bytes);
  if (got !== ds.sha256) {
    throw new Error(`${path} の SHA-256 が記録と違う（記録 ${ds.sha256}、実物 ${got}）。作り直したなら sources.ts と元データ.md の値も直す`);
  }
  return bytes;
}

/**
 * データを読み込む。追跡しているものは `manual/data/` から読み込む。取得するものは保存先から読み込み、無ければ
 * 取得して保存する。いずれも SHA-256 を照合し、一致しなければ例外を投げる。
 */
export async function ensureDataset(
  key: DatasetKey,
  cacheDir: string,
  fetchFn: typeof fetch = fetch,
): Promise<Uint8Array> {
  const ds: SourceDataset = DATASETS[key];
  if (ds.kind === 'tracked') return readTrackedDataset(ds);
  const path = join(cacheDir, ds.fileName);
  let bytes: Uint8Array;
  if (existsSync(path)) {
    bytes = readFileSync(path);
  } else {
    let res: Response;
    try {
      res = await fetchFn(ds.url, { signal: AbortSignal.timeout(60_000) });
    } catch (error) {
      // 「fetch failed」だけでは、どの URL をなぜ取り寄せられなかったか分からない
      // （2026-12-30、置き場に無い元データで録画が 5 分待って落ちた）。
      const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : '';
      const reason = error instanceof Error ? `${error.message}${cause}` : String(error);
      throw new Error(
        `${ds.url} を取り寄せられない（${reason}）。置き場 ${path} に同じ名前で置けば、取り寄せずに使える`,
      );
    }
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
