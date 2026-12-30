// 地物の歴史の錨を引く。右サイドバーの一覧と、時間軸の帯が、どちらもここを使う。
//
// 引くのは、その地物自身のもの。集約地物の下位領域も自分のものを持つ。その年に存在しなくても
// 同じものを返すので、年を動かしても変わらない。

import { resolveAt, type Resolution } from '../../domain/anchor-series';
import { findHistoryIn } from '../../domain/editing/containing-history';
import type { AnchorId, FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';

import type { GoverningAnchorSeries } from '../property/contracts';
import type { AnchorSnapshotSize } from '../property/edit-plan';

/** `at` に効いている歴史の錨の大きさ（増える保存量の目安）。無ければ null。 */
export function snapshotSizeOf(resolved: Resolution): AnchorSnapshotSize | null {
  if (resolved.kind !== 'present') return null;
  return {
    featureCount: resolved.entry.anchor.snapshot.features.length,
    vertexCount: resolved.entry.anchor.snapshot.vertices.byId.size,
  };
}

/** 地物の歴史の錨と、`at` に効いているものの id と大きさ。無ければ null。 */
export function resolveGoverningSeries(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): (GoverningAnchorSeries & { readonly recordedAnchorId: AnchorId | null }) | null {
  const own = findHistoryIn(root.histories, featureId);
  if (own === undefined) return null;
  const series = own.history.series;
  const resolved = resolveAt(series, at, calendar);
  return {
    series,
    effectiveSize: snapshotSizeOf(resolved),
    recordedAnchorId: resolved.kind === 'present' ? resolved.entry.anchor.id : null,
  };
}
