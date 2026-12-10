// 辺の途中に頂点を入れる処理（`insertVertexIntoAreaEdge`）の前後に置く守り。
//   - `breaksRingHierarchy`: 記録の書き換えが、どこかの歴史の錨の面情報の領土リングを、領土リングの検査
//     （`validateRingHierarchy`。読み込みの検査と同じ 1 本）に新しく違反させたか。入れると領土リングを壊す頂点は
//     入れずに T 字のまま残す。
//   - `vertexMovesFrom`: 頂点がその年より後に別の座標を持つか。入れた錨はその座標のまま後ろへ引き継ぐので、後の年に
//     動く頂点を入れると、同じ id が同じ年に 2 つの座標を持つ。重なりの競合解決の削り（`ui/consistency-binding.ts`
// の `shareTrimmedCorners`）と、直轄領の交点を下位領域の辺へ入れる処理（`promotion/direct-domain-crossings.ts`）が
// 通る 1 本（開発ガイド §5.44）。

import { resolveAt } from '../anchor-series';
import { quantizedEqual } from '../geometry/index';
import { FEATURE_KIND } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { validateRingHierarchy } from '../ring-hierarchy';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex } from '../vertex';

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

/** 頂点 `vertex` の id が、`time` に効いている錨か後の錨のどこかで、`vertex` と違う座標を持つか。純粋。 */
export function vertexMovesFrom(
  histories: readonly FeatureHistory[],
  vertex: Vertex,
  time: TimePoint,
  calendar: Calendar,
): boolean {
  for (const history of histories) {
    for (const entry of history.series.entries) {
      if (entry.end !== null && compare(entry.end, time, calendar) <= 0) continue;
      const body = getVertex(entry.anchor.snapshot.vertices, vertex.id);
      if (body !== undefined && !quantizedEqual(body.coordinate, vertex.coordinate)) return true;
    }
  }
  return false;
}
