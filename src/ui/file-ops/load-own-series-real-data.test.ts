// 実データを開く流れに通すと、上位領域の歴史の錨の中に書かれた下位領域の記録が、修復のダイアログを出さずに
// 下位領域ごとの歴史の錨へ揃い、件数の文が 1 回出て、どの年の見え方も変わらない（B58。計画 §2 の案 C）。
//
// 実データは `derle-import/`（または `DERLE_TMAP_DIR`）にあるときだけ読む。**読むだけ**で保存はしない
// （正準のファイルを書き換える経路を通らない）。無ければ飛ばす。

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { resolveAt } from '../../domain/anchor-series';
import { referencedVertexIds, type Feature } from '../../domain/feature';
import {
  checkConsistency,
  INCONSISTENCY,
  detectRecordsOutsideOwnSeries,
  distinctAnchorTimes,
} from '../../domain/persistence/consistency';
import { manifestToProject, type DomainProject, type FeatureHistory } from '../../domain/persistence/serialize';
import { autoRepairOnLoad, PARSE_OUTCOME } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexId } from '../../domain/ids';
import type { Vertex } from '../../domain/vertex';
import { loadTmapBytes } from '../../shell/io/load';

import { openCommand, type FileCommandPorts } from './file-commands';
import type { LoadTransport } from './load-flow';
import { UNSAVED_CHOICE } from './unsaved-guard';

const REAL_DATA_FILE = 'derle-world-full-2026-08-16.gimoza';
const dataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'derle-import');
const realPath = join(dataDir, REAL_DATA_FILE);
const calendar = getCalendar('gregorian');

function transport(): LoadTransport {
  const res = loadTmapBytes(realPath, new Uint8Array(readFileSync(realPath)));
  if (!res.ok) throw new Error(`load failed: ${res.reason}`);
  return { ok: true, path: '/tmp/real-copy.gimoza', parse: { outcome: PARSE_OUTCOME.Ok, manifest: res.manifest } };
}

/** その年の見え方: 地物 id ごとの内容と、参照する頂点の座標（全系列の頂点表を並び順に重ね、後のものを優先する）。 */
function visibleAt(histories: readonly FeatureHistory[], time: TimePoint): Map<string, string> {
  const features: Feature[] = [];
  const vertices = new Map<VertexId, Vertex>();
  for (const h of histories) {
    const r = resolveAt(h.series, time, calendar);
    if (r.kind !== 'present') continue;
    for (const f of r.entry.anchor.snapshot.features) features.push(f);
    for (const v of r.entry.anchor.snapshot.vertices.byId.values()) vertices.set(v.id, v);
  }
  const out = new Map<string, string>();
  for (const f of features) {
    const coords = referencedVertexIds(f).map((id) => JSON.stringify(vertices.get(id)?.coordinate ?? null));
    out.set(String(f.id), `${JSON.stringify(f)}|${coords.join(';')}`);
  }
  return out;
}

describe.skipIf(!existsSync(realPath))('実データを開く流れ — 下位領域の記録を下位領域ごとの歴史の錨へ揃える（B58）', () => {
  it('修復のダイアログを出さずに揃え（689 → 775 本）、件数を 1 回言い、どの年の見え方も読み込みの検査も変わらない', async () => {
    const t = transport();
    if (!t.ok || t.parse.outcome !== PARSE_OUTCOME.Ok) throw new Error('parse');
    const before = manifestToProject(t.parse.manifest);
    expect(before.histories).toHaveLength(689);
    expect(detectRecordsOutsideOwnSeries(before.histories)).toHaveLength(3);

    const reflectProject = vi.fn();
    const reportOwnSeriesMoved = vi.fn();
    const promptRepair = vi.fn(() => Promise.resolve(null));
    const ports: FileCommandPorts = {
      guard: {
        isDirty: () => false,
        promptUnsaved: () => Promise.resolve(UNSAVED_CHOICE.Cancel),
        save: () => Promise.resolve(true),
        settleSaves: () => Promise.resolve(),
      },
      save: () => Promise.reject(new Error('書かない')),
      saveAs: () => Promise.reject(new Error('書かない')),
      autoSave: () => Promise.reject(new Error('書かない')),
      savePending: () => false,
      load: () => Promise.resolve(t),
      loadDropped: () => Promise.resolve(t),
      listBackups: () => Promise.resolve({ basis: 'none' } as const),
      openBackup: () => Promise.resolve(t),
      endBackupChoice: () => {},
      toProject: (parse) => manifestToProject(parse.manifest),
      checkConsistency: (p, cal) => checkConsistency(p, cal),
      calendar,
      promptRepair,
      reflectProject,
      notify: () => {},
      reportOwnSeriesMoved,
    };
    await openCommand(ports);

    expect(promptRepair).not.toHaveBeenCalled();
    expect(reflectProject).toHaveBeenCalledOnce();
    const [after, , info] = reflectProject.mock.calls[0] as unknown as [DomainProject, string, unknown];
    expect(info).toEqual({ repaired: true });
    expect(after.histories).toHaveLength(775);
    expect(detectRecordsOutsideOwnSeries(after.histories)).toEqual([]);
    expect(reportOwnSeriesMoved).toHaveBeenCalledOnce();
    expect(reportOwnSeriesMoved).toHaveBeenCalledWith(86);

    const times = new Map<string, TimePoint>();
    for (const tp of [...distinctAnchorTimes(before.histories, calendar), ...distinctAnchorTimes(after.histories, calendar)]) {
      times.set(JSON.stringify(tp), tp);
    }
    expect(times.size).toBeGreaterThan(0);
    for (const tp of times.values()) {
      const a = visibleAt(before.histories, tp);
      const b = visibleAt(after.histories, tp);
      expect(b.size).toBe(a.size);
      for (const [id, v] of a) expect(b.get(id), `${id} の ${JSON.stringify(tp)}`).toBe(v);
    }
    // 揃える前の検査は置き場の検出 3 件（上位領域ごと）だけで、揃えた後は何も言わない。
    expect(checkConsistency(before, calendar).inconsistencies.map((i) => i.kind)).toEqual(
      Array(3).fill(INCONSISTENCY.RecordOutsideOwnSeries),
    );
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  }, 60_000);
});

// 置き場の違反は読み込みの検査に含まれている（B58 の段階 2 の後半）。実データの 4 ファイルは開くときに確認なしで
// 揃うため、置き場の行は修復のダイアログに表示されない。
const REAL_DATA_FILES = [
  'derle-world-full-2026-08-16.gimoza',
  'derle-world-2026-08-16.gimoza',
  'derle-world-full.gimoza',
  'derle-world.gimoza',
] as const;

describe('実データの 4 ファイルは、開くときに揃い、置き場の行が出ない（B58）', () => {
  for (const file of REAL_DATA_FILES) {
    const path = join(dataDir, file);
    it.skipIf(!existsSync(path))(`${file}`, () => {
      const res = loadTmapBytes(path, new Uint8Array(readFileSync(path)));
      if (!res.ok) throw new Error(`load failed: ${res.reason}`);
      const before = manifestToProject(res.manifest);
      const cal = getCalendar(before.settings.calendarId);
      expect(detectRecordsOutsideOwnSeries(before.histories).length).toBeGreaterThan(0);
      const auto = autoRepairOnLoad(before, cal);
      expect(auto.project).not.toBe(before);
      expect(auto.createdCount + auto.mergedCount).toBeGreaterThan(0);
      const kinds = checkConsistency(auto.project, cal).inconsistencies.map((i) => i.kind);
      expect(kinds.filter((k) => k === INCONSISTENCY.RecordOutsideOwnSeries)).toEqual([]);
    }, 60_000);
  }
});
