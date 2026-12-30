import { readFileSync } from 'node:fs';

import { strFromU8, unzipSync } from 'fflate';

/** 保存した .gimoza の manifest.json を、検証を通さずにそのまま読む。型は呼び手が付ける。 */
export function savedManifest(path: string): unknown {
  return JSON.parse(strFromU8(unzipSync(new Uint8Array(readFileSync(path)))['manifest.json']!));
}
