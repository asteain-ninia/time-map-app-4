// 辺の途中に頂点を入れる処理の周りに置く守り。
//   - `breaksRingHierarchy`: 記録の書き換えが、どこかの歴史の錨の面情報の領土リングを、領土リングの検査
//     （`validateRingHierarchy`。読み込みの検査と同じ 1 本）に新しく違反させたか。入れると領土リングを壊す頂点は
//     入れずに T 字のまま残す。重なりの競合解決の削り（`ui/consistency-resolution.ts` の `shareTrimmedCorners`）と、
//     直轄領の交点を下位領域の辺へ入れる処理（`promotion/direct-domain-crossings.ts`）が通る 1 本（開発ガイド §5.44）。
//   - `vertexMovesFrom`: 頂点がその年かその年より後に別の座標を持つか。3 か所で使う。
//     - 競合解決の削りが戻した、一直線上の頂点が後の年に滑るか（`ui/consistency-resolution.ts` の
//       `restoredMidEdgeMovingLater`。B310）。
//     - 辺へ入れる処理 `insertVertexIntoAreaEdge` が、形を変えない頂点の部品に断られて押した年に錨を立てる今までの書き方に
//       戻るとき（前の年に新しい重なりか T 字ができる形）。今までの書き方は入れた座標を後ろの錨へ引き継ぐので、後の年に
//       動く頂点は入れない。部品が入れるときは、部品が同じ id を別の座標で持つ錨と年が重なる錨を錨ごとに外す（B368）。
//     - 辺に足した頂点を配る処理 `applyEdgeInsertToHistories` で、吸着先の頂点が後の年に動くときだけ、端の動いていない
//       後の錨へ直接写し、端の動いた後の錨は部品に任せる形に分ける（`shared-edge-insert.ts`）。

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

/**
 * 頂点 `vertex` の id が、`time` に効いている錨か、`time` より後に始まる錨のどこかで、`vertex` と違う座標を持つか。純粋。
 *
 * 系列ごとに見るのは、その年に効いている錨（`resolveAt`）と、その年より後に始まる錨だけである（B357）。
 * 前に始まって後の錨に取って代わられた錨は、終わりの年が書かれていなくてもその年には効いていないので、その体は
 * 読まない。過去に動かして今の座標で止まっている頂点を「後の年に動く」と読むと、入れる処理の今までの書き方への
 * 戻りが止まり、削りが戻した頂点の輪の検査も要らない年まで回る。
 *
 * 問うのは「同じ点か」ではなく「入れると、同じ年に同じ id の体の記録が割れるか」なので、比べはデータ整合性チェックの
 * 食い違いの検出と同じ `quantizedEqual` にする（開発ガイド §5.107）。入れる処理は体を持たない錨に `vertex` の体を
 * そのまま足し、体を既に持つ錨は書き換えない。後の錨が同じ点を別の表記（経度 180 と -180）で持つ頂点を
 * `samePointAcrossSeam` で「動かない」と読んで入れると、相手の面の系列には今の表記が入り、後の錨には別の表記が
 * 残って、検出が食い違いを言う（`edge-insert-guards.test.ts`）。末尾の桁だけの違いは検出も同じ座標と読むので入れる。
 */
export function vertexMovesFrom(
  histories: readonly FeatureHistory[],
  vertex: Vertex,
  time: TimePoint,
  calendar: Calendar,
): boolean {
  for (const history of histories) {
    const effective = resolveAt(history.series, time, calendar);
    for (const entry of history.series.entries) {
      const isEffective = effective.kind === 'present' && effective.entry === entry;
      if (!isEffective && compare(entry.start, time, calendar) <= 0) continue;
      const body = getVertex(entry.anchor.snapshot.vertices, vertex.id);
      if (body !== undefined && !quantizedEqual(body.coordinate, vertex.coordinate)) return true;
    }
  }
  return false;
}
