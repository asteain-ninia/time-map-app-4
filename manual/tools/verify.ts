// 書いた .gimoza を、アプリが開くときと同じ関数・同じ順（`src/ui/file-ops/file-commands.ts` の
// completeLoad）で読み、見本として使えるかを確かめる。次の全部が成り立つこと。
//
// - 読み込める（`loadTmapBytes` → `manifestToProject`）。
// - 歴史の錨に、持ち主でない地物が載っていない（`detectRecordsOutsideOwnSeries`。
//   `checkConsistency` には入っていない）。
// - 開くときに自動で直すもの（`autoRepairOnLoad`）が 0 件。
// - 読み込みの検査（`checkConsistency`）が 0 件。
// - 組み立てたプロジェクトと、読み直したものが同じ（`projectsEqual`）。目盛りに合わない座標や、
//   抜けた値を見つける。
// - topology.ts の検査が 0 件。
// - 下絵の画像がアプリの検査（`checkBaseMapImageBytes`）を通り、プリセットを参照していない。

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
    ? `画像が読み込み時の検査に通らない（${image.reason}）`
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
