// 実データの境の継ぎ目。`derle-import/`（または `DERLE_TMAP_DIR`）にあるときだけ読む。
// **読むだけ**で書かない。無ければ飛ばす。
//
// どのファイルにも無い。2026-12-29 版では、経度 ±180 の線の上で接する 2 つの面（地図の東西の端で分かれた
// 「クラン島」）が、接する辺の両端の頂点を共有している。互いの頂点が相手の辺の途中に乗る形（T 字）を拾うことは、
// 合成の単体（`src/domain/persistence/consistency-unshared-seam.test.ts`）が見る。
//
//   DERLE_TMAP_DIR=E:/WORKSPACE/time-map-app-4/derle-import npx vitest run src/ui/file-ops/unshared-seam-real-data.test.ts

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadTmapBytes } from '../../shell/io/load';
import { getCalendar } from '../../domain/time/calendar';
import { detectUnsharedSeamInconsistencies } from '../../domain/persistence/consistency';
import { manifestToProject } from '../../domain/persistence/serialize';
import { REAL_DATA_FILES, realDataDir } from '../../test-support/real-data-files';

describe('実データの境の継ぎ目', () => {
  for (const file of REAL_DATA_FILES) {
    const path = join(realDataDir, file);
    it.skipIf(!existsSync(path))(`${file}: 0 組`, () => {
      const res = loadTmapBytes(path, new Uint8Array(readFileSync(path)));
      if (!res.ok) throw new Error(`load failed: ${res.reason}`);
      const project = manifestToProject(res.manifest);
      const found = detectUnsharedSeamInconsistencies(project.histories, getCalendar(project.settings.calendarId));
      expect(found.map((i) => `${i.detail ?? ''}:${i.featureIds.map(String).join(',')}`)).toEqual([]);
    }, 30_000);
  }
});
