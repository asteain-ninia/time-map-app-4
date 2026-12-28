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

import { resolveAt, type AnchorEntry } from '../anchor-series';
import type { AnchorSnapshot } from '../anchor';
import { samePointAcrossSeam } from '../geo/seam';
import { FEATURE_KIND } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { validateRingHierarchy } from '../ring-hierarchy';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex } from '../vertex';

/**
 * `before` から `after` への書き換えで、いずれかの歴史の錨における面情報の領土リングが、領土リングの検査に新たに
 * 違反するようになったかを判定する。書き換えた系列の錨だけを対象とし、錨の開始年に有効だった変更前の形がもともと
 * 違反していた場合は数えない。書き換え前後で系列の並びが同じであることを前提とする（`insertVertexIntoAreaEdge`
 * は系列ごとにコピーする）。純粋。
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
      if (entryBreaksRingHierarchy(prev, entry, calendar)) return true;
    }
  }
  return false;
}

/**
 * 書き換えによって新たに領土リングの検査に違反した歴史の錨について、書き換え前の錨の集合を返す
 * （B383）。書き換え前後で系列の並びと錨の並びが同じであることを前提とする（形を変えない頂点の
 * 処理は、錨を挿入せず系列ごとにコピーする）。違反する錨だけを外して書き直すために使う。純粋。
 */
export function ringHierarchyBreakingEntries(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): ReadonlySet<AnchorEntry> {
  const out = new Set<AnchorEntry>();
  for (let i = 0; i < after.length; i += 1) {
    const now = after[i]!;
    const prev = before[i];
    if (prev === now || prev === undefined) continue;
    now.series.entries.forEach((entry, e) => {
      const old = prev.series.entries[e];
      if (old !== undefined && entry !== old && entryBreaksRingHierarchy(prev, entry, calendar)) {
        out.add(old);
      }
    });
  }
  return out;
}

/**
 * スナップショット 1 枚の書き換えで、面情報の領土リングが新たに違反するようになったかを判定する
 * （B383）。もともと違反していた面情報は数えない。純粋。
 */
export function snapshotBreaksRingHierarchy(
  before: AnchorSnapshot,
  after: AnchorSnapshot,
): boolean {
  if (before === after) return false;
  for (const f of after.features) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    const oldF = before.features.find((x) => x.id === f.id);
    if (oldF === f) continue;
    if (validateRingHierarchy(f.shape, after.vertices).valid) continue;
    const wasValid =
      oldF === undefined ||
      oldF.kind !== FEATURE_KIND.Leaf ||
      validateRingHierarchy(oldF.shape, before.vertices).valid;
    if (wasValid) return true;
  }
  return false;
}

function entryBreaksRingHierarchy(
  prev: FeatureHistory,
  entry: AnchorEntry,
  calendar: Calendar,
): boolean {
  const snap = entry.anchor.snapshot;
  const was = resolveAt(prev.series, entry.start, calendar);
  const prevSnap = was.kind === 'present' ? was.entry.anchor.snapshot : undefined;
  if (prevSnap === snap) return false;
  if (prevSnap === undefined) {
    // 変更前の形が無い歴史の錨は、書き換え後の面情報が違反していれば新たに違反したものとして数える
    // （従来の breaksRingHierarchy と同じ扱い）。
    return snap.features.some(
      (f) => f.kind === FEATURE_KIND.Leaf && !validateRingHierarchy(f.shape, snap.vertices).valid,
    );
  }
  return snapshotBreaksRingHierarchy(prevSnap, snap);
}

/**
 * 頂点 `vertex` の id が、`time` に効いている錨か、`time` より後に始まる錨のどこかで、`vertex` と違う座標を持つか。純粋。
 *
 * 系列ごとに見るのは、その年に効いている錨（`resolveAt`）と、その年より後に始まる錨だけである（B357）。
 * 前に始まって後の錨に取って代わられた錨は、終わりの年が書かれていなくてもその年には効いていないので、その体は
 * 読まない。過去に動かして今の座標で止まっている頂点を「後の年に動く」と読むと、入れる処理の今までの書き方への
 * 戻りが止まり、削りが戻した頂点の輪の検査も要らない年まで回る。
 *
 * 比べは「同じ点か」（`samePointAcrossSeam`。開発ガイド §5.107）。後の錨が同じ点を別の表記（経度 180 と -180）で
 * 持つだけなら「動かない」と答える。入れる処理は、体を持たない錨に今の表記の体を足す前に、同じ点の体の表記を
 * 全部揃える（`shape-neutral-vertex.ts` の `alignVertexNotation`）ので、同じ年に同じ id の体の表記は割れない
 * （B357。`edge-insert-guards.test.ts`）。末尾の桁だけの違いも同じ点と読む。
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
      if (body !== undefined && !samePointAcrossSeam(body.coordinate, vertex.coordinate)) return true;
    }
  }
  return false;
}
