// 実データの境の継ぎ目（2026-12-10 に数えた）。`derle-import/`（または `DERLE_TMAP_DIR`）にあるときだけ読む。
// **読むだけ**で書かない。無ければ飛ばす。
//
// 2026-08-16 版の 2 ファイルには、経度 ±180 の線の上で接する 2 つの島（テレン北海の島14・？？？大湾の島01）の
// T 字が 1 組ある（互いの頂点が相手の辺の途中に乗り、共有頂点は 0）。2026-08-09 版の 2 ファイルは 0。
//
//   DERLE_TMAP_DIR=E:/WORKSPACE/time-map-app-4/derle-import npx vitest run src/ui/file-ops/unshared-seam-real-data.test.ts

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { loadTmapBytes } from '../../shell/io/load';
import { getCalendar } from '../../domain/time/calendar';
import { detectUnsharedSeamInconsistencies, UNSHARED_SEAM_DETAIL } from '../../domain/persistence/consistency';
import { manifestToProject } from '../../domain/persistence/serialize';

const dataDir =
  process.env['DERLE_TMAP_DIR'] ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'derle-import');

const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  'derle-world-full-2026-08-16.gimoza': [`${UNSHARED_SEAM_DETAIL.TJunction}:area-543,area-544`],
  'derle-world-2026-08-16.gimoza': [`${UNSHARED_SEAM_DETAIL.TJunction}:area-543,area-544`],
  'derle-world-full.gimoza': [],
  'derle-world.gimoza': [],
};

describe('実データの境の継ぎ目', () => {
  for (const [file, expected] of Object.entries(EXPECTED)) {
    const path = join(dataDir, file);
    it.skipIf(!existsSync(path))(`${file}: ${String(expected.length)} 組`, () => {
      const res = loadTmapBytes(path, new Uint8Array(readFileSync(path)));
      if (!res.ok) throw new Error(`load failed: ${res.reason}`);
      const project = manifestToProject(res.manifest);
      const found = detectUnsharedSeamInconsistencies(project.histories, getCalendar(project.settings.calendarId));
      expect(found.map((i) => `${i.detail ?? ''}:${i.featureIds.map(String).join(',')}`)).toEqual(expected);
    }, 30_000);
  }
});
