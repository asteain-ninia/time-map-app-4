// UI layer (U21/U32 共有): 「その地物の歴史の錨（系列）」を 1 か所で引く（設計書 §C.6 / 裁定 §N-15）。
//
// **2 つの画面が同じ問いを持つ**ので 1 本に出した（教訓 5.44: 共通ロジックの写しを残さない）。
//   - 右の欄の錨の一覧と保存の行き先（`SidebarContent` が `AnchorSeriesLookup` として配線する）。
//   - 時間軸の錨の列（選択中の 1 地物の錨だけを描く）。
//
// 記録の置き場は **自分の系列だけ**（技術方針 §6.15。開くときに揃える）なので、引くのは自分の系列である。
// 集約地物の下位領域も自分の系列を持つ。その年に居なくても（B26: 年を動かして、選んだまま存在しない年を
// 見ている）同じ系列を返すので、右の欄と時間軸は年を動かしても同じ系列を見る（B60）。

import { resolveAt } from '../../domain/anchor-series';
import { findHistoryIn } from '../../domain/editing/containing-history';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';

import type { GoverningAnchorSeries } from '../property/contracts';

/**
 * その地物の歴史の錨（自分の系列）と、`at` の年に効いている錨の規模を引く。自分の系列が無ければ null。
 *
 * 5 番目の引数は使わない。`App.tsx` の呼び出し（B58-3b の範囲）が渡しているので残してある。
 * B58-3b を取り込んだ後に、呼び出しの引数と一緒に消す。
 */
export function resolveGoverningSeries(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 上の注記（B58-3b の後に消す）
  _unknownOwnerName?: string,
): GoverningAnchorSeries | null {
  const own = findHistoryIn(root.histories, featureId);
  if (own === undefined) return null;
  const series = own.history.series;
  const resolved = resolveAt(series, at, calendar);
  return {
    series,
    ownerFeatureId: featureId,
    ownerName: null,
    effectiveSize:
      resolved.kind === 'present'
        ? {
            featureCount: resolved.entry.anchor.snapshot.features.length,
            vertexCount: resolved.entry.anchor.snapshot.vertices.byId.size,
          }
        : null,
  };
}
