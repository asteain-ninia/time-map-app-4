// 実データの 4 ファイルを開く流れ（開くときの揃え）に通すと、全部の記録の境目の年で、その年に存在する地物の断面は
// 記録の断面とそっくり同じ（問 2 の段 Q2-1。読み取りを入れても、実データの見え方は変わらない）。
//
// 実データは `derle-import/`（または `DERLE_TMAP_DIR`）にあるときだけ読む。**読むだけ**で保存はしない。無ければ飛ばす。

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { existingSlice, recordedSliceAt } from '../../domain/hierarchy/existence';
import { distinctAnchorTimes } from '../../domain/persistence/consistency';
import { autoRepairOnLoad } from '../../domain/persistence/index';
import { manifestToProject } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { loadTmapBytes } from '../../shell/io/load';

const REAL_DATA_FILES = [
  'derle-world-full-2026-08-16.gimoza',
  'derle-world-2026-08-16.gimoza',
  'derle-world-full.gimoza',
  'derle-world.gimoza',
] as const;

const dataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'derle-import');

describe('実データの 4 ファイルは、どの年も存在する地物の断面が記録の断面と同じ（問 2）', () => {
  for (const file of REAL_DATA_FILES) {
    const path = join(dataDir, file);
    it.skipIf(!existsSync(path))(file, () => {
      const res = loadTmapBytes(path, new Uint8Array(readFileSync(path)));
      if (!res.ok) throw new Error(`load failed: ${res.reason}`);
      const before = manifestToProject(res.manifest);
      const calendar = getCalendar(before.settings.calendarId);
      const opened = autoRepairOnLoad(before, calendar).project;
      const times = distinctAnchorTimes(opened.histories, calendar);
      expect(times.length).toBeGreaterThan(0);
      for (const t of times) {
        const recorded = recordedSliceAt(opened.histories, t, calendar);
        expect(recorded.features.length).toBeGreaterThan(0);
        expect(existingSlice(recorded), JSON.stringify(t)).toBe(recorded);
      }
    }, 60_000);
  }
});
