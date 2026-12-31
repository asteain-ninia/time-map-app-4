// 実データ（デーレ界）のファイルの名前と置き場。検査が読む版は、ここを書き換えて切り替える。
//
// 正本を直接開かない。アプリが保存先として上書きするので、アプリで開く検査は必ず一時フォルダへ写してから開く
// （開発ガイド §5.48）。単体は読むだけで、書かない。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 検査が読む版（全部の頂点を持つもの）。 */
export const REAL_DATA_FILE = 'derle-world-full-2026-12-29.gimoza';
/** 同じ版を 16,500 頂点へ間引いたもの。 */
export const REAL_DATA_SIMPLIFIED_FILE = 'derle-world-2026-12-29.gimoza';
/** 2026-08-09 版（全部の頂点を持つもの）。地物の数も id も上の版と合わない。 */
export const FIRST_REAL_DATA_FILE = 'derle-world-full.gimoza';
/** 2026-08-09 版を間引いたもの。 */
export const FIRST_REAL_DATA_SIMPLIFIED_FILE = 'derle-world.gimoza';

/** 開く流れをどの版でも確かめる検査が回す 4 つ。 */
export const REAL_DATA_FILES = [
  REAL_DATA_FILE,
  REAL_DATA_SIMPLIFIED_FILE,
  FIRST_REAL_DATA_FILE,
  FIRST_REAL_DATA_SIMPLIFIED_FILE,
] as const;

/** 置き場。`DERLE_TMAP_DIR` で変えられる。無ければリポジトリの `derle-import/`。 */
export const realDataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'derle-import');

/** 検査が読む版の正本の場所。 */
export const canonicalPath = join(realDataDir, REAL_DATA_FILE);
