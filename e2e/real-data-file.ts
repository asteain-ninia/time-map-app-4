// 実データ（デーレ界）のファイルの名前と置き場。置き場は `DERLE_TMAP_DIR` で変えられる。
//
// 正本を直接開かない。アプリが保存先として上書きするので、必ず一時フォルダへ写してから開く。

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REAL_DATA_FILE = 'derle-world-full-2026-08-16.gimoza';
const dataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'derle-import');
export const canonicalPath = join(dataDir, REAL_DATA_FILE);
