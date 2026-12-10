// 書いた .gimoza のバイト列を、アプリが開くときと同じ順で通し、見本として使えるかを確かめる。純粋。
//
// 開く流れ（`src/ui/file-ops/file-commands.ts` の completeLoad）と同じ部品を同じ順で呼ぶ:
//   ZIP を開いて Zod の関門を通す（`loadTmapBytes`）→ 領域の値にする（`manifestToProject`）→ 確かめずに揃える
//   （`autoRepairOnLoad`。B58）→ データ整合性チェック（`checkConsistency`）。
// 「食い違い 0・揃え直し 0・修復 0」は次の全部が成り立つこと:
//   - 読み込みが通る
//   - 歴史の錨に持ち主でない地物が載っていない（`detectRecordsOutsideOwnSeries`。まだ checkConsistency に入っていない）
//   - 開くときの揃え直しが 0 件（created・merged とも 0）
//   - データ整合性チェックの食い違いが 0 件（＝修復の板が出ない）
//   - 組み立てたプロジェクトと読み直したプロジェクトが同じ（`projectsEqual`。目盛りの外の座標や欄の落ちを拾う）
//   - 生成器の形の検査（topology.ts）が 0 件
//   - 下絵の画像がアプリの関門（`checkBaseMapImageBytes`）を通り、参照がプリセットでない

import {
  autoRepairOnLoad,
  checkConsistency,
  detectRecordsOutsideOwnSeries,
  manifestToProject,
  projectsEqual,
  type DomainProject,
  type Inconsistency,
} from '../../src/domain/persistence/index';
import { getCalendar } from '../../src/domain/time/calendar';
import { loadTmapBytes } from '../../src/shell/io/load';
import { REPLACED_BASEMAP_SOURCE } from '../../src/ui/file-ops/basemap-replace';
import { checkBaseMapImageBytes } from '../../src/ui/map/base-map-image-guard';

import { checkSampleTopology, type TopologyProblem } from './topology';

export interface VerifyReport {
  readonly ok: boolean;
  readonly loadError?: string;
  readonly recordsOutsideOwnSeries: number;
  readonly autoRealigned: number;
  readonly inconsistencies: readonly Inconsistency[];
  readonly roundTripEqual: boolean;
  readonly topology: readonly TopologyProblem[];
  readonly basemap: string;
}

export function verifySampleBytes(bytes: Uint8Array, built: DomainProject | undefined): VerifyReport {
  const loaded = loadTmapBytes('sample.gimoza', bytes);
  if (!loaded.ok) {
    return {
      ok: false,
      loadError: 'message' in loaded ? loaded.message : loaded.reason,
      recordsOutsideOwnSeries: 0,
      autoRealigned: 0,
      inconsistencies: [],
      roundTripEqual: false,
      topology: [],
      basemap: '読めない',
    };
  }
  const calendar = getCalendar('gregorian');
  const project = manifestToProject(loaded.manifest);
  const outside = detectRecordsOutsideOwnSeries(project.histories).length;
  const auto = autoRepairOnLoad(project, calendar);
  const realigned = auto.createdCount + auto.mergedCount;
  const report = checkConsistency(auto.project, calendar);
  const roundTripEqual = built === undefined ? true : projectsEqual(built, project);
  const topology = checkSampleTopology(project);
  const image = checkBaseMapImageBytes(loaded.baseMapImage);
  const basemap = !image.ok
    ? `画像が関門を通らない（${image.reason}）`
    : project.baseMap.source !== REPLACED_BASEMAP_SOURCE
      ? `参照が ${project.baseMap.source}（プリセットの出界図が映る）`
      : 'ok';
  return {
    ok:
      outside === 0 &&
      realigned === 0 &&
      report.inconsistencies.length === 0 &&
      roundTripEqual &&
      topology.length === 0 &&
      basemap === 'ok',
    recordsOutsideOwnSeries: outside,
    autoRealigned: realigned,
    inconsistencies: report.inconsistencies,
    roundTripEqual,
    topology,
    basemap,
  };
}
