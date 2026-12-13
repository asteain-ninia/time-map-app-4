// 単体の材料: 右の欄の口（`AnchorSeriesLookup`）の偽物が返す、存在する区間の索引。
//
// 本体は `SidebarContent` が記録 1 式の索引（`liveExistenceIndex`）を配線する。単体の偽物の多くは「この系列だけの
// 世界」なので、その系列から索引を作る。索引は歴史の錨に載っている地物から作るので、系列の持ち主の id は効かない。

import type { AnchorSeries } from '../../domain/anchor-series';
import { existenceIndexOf, type ExistenceIndex } from '../../domain/hierarchy/existence';
import { asFeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';

/** 系列 `series` だけがある世界の、存在する区間の索引。 */
export function existenceIndexOfSeries(calendar: Calendar, series: readonly AnchorSeries[]): ExistenceIndex {
  return existenceIndexOf(
    series.map((s, i) => ({ featureId: asFeatureId(`fixture-series-${String(i)}`), series: s })),
    calendar,
  );
}
