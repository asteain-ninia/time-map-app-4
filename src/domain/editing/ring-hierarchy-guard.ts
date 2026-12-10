// 記録の書き換えが、どこかの歴史の錨の面情報の領土リングを、領土リングの検査（`validateRingHierarchy`。読み込みの
// 検査と同じ 1 本）に新しく違反させたかを見る守り。辺の途中に頂点を入れる処理（`insertVertexIntoAreaEdge`）が、
// 入れると領土リングを壊す頂点を入れずに T 字のまま残すために使う。重なりの競合解決の削り（`ui/consistency-binding.ts`
// の `shareTrimmedCorners`）と、直轄領の交点を下位領域の辺へ入れる処理（`promotion/direct-domain-crossings.ts`）が
// 通る 1 本（開発ガイド §5.44）。

import { resolveAt } from '../anchor-series';
import { FEATURE_KIND } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { validateRingHierarchy } from '../ring-hierarchy';
import type { Calendar } from '../time/calendar';

/**
 * `before` から `after` への書き換えで、どこかの錨の面情報の領土リングが、領土リングの検査に新しく違反するように
 * なったか。書き換えた系列の錨だけを見て、錨の開始の年に効いていた前の形がもともと違反していたなら数えない。
 * 系列の並びは同じであること（`insertVertexIntoAreaEdge` は系列ごとに写す）。純粋。
 */
export function breaksRingHierarchy(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): boolean {
  for (let i = 0; i < after.length; i += 1) {
    const now = after[i]!;
    const prev = before[i];
    if (prev === now || prev === undefined) continue;
    for (const entry of now.series.entries) {
      const snap = entry.anchor.snapshot;
      const was = resolveAt(prev.series, entry.start, calendar);
      const prevSnap = was.kind === 'present' ? was.entry.anchor.snapshot : undefined;
      if (prevSnap === snap) continue;
      for (const f of snap.features) {
        if (f.kind !== FEATURE_KIND.Leaf) continue;
        const oldF = prevSnap?.features.find((x) => x.id === f.id);
        if (oldF === f) continue;
        if (validateRingHierarchy(f.shape, snap.vertices).valid) continue;
        const wasValid =
          oldF === undefined ||
          oldF.kind !== FEATURE_KIND.Leaf ||
          prevSnap === undefined ||
          validateRingHierarchy(oldF.shape, prevSnap.vertices).valid;
        if (wasValid) return true;
      }
    }
  }
  return false;
}
