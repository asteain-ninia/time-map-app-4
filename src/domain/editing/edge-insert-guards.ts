// 辺の途中に頂点を入れる処理を止める条件。
//
// - {@link breaksRingHierarchy}: 入れると、領土の輪の検査（読み込みと同じ
//   `validateRingHierarchy`）に新しく違反するか。違反するなら入れずに、隣の辺の途中に乗ったまま
//   残す。
// - {@link vertexMovesFrom}: 頂点が、その年かより新しい年に別の座標を持つか。座標を全部の年へ
//   配ってよいかを決める。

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
 * `before` から `after` への書き換えで、領土の輪の検査に新しく違反した錨があるか。
 * もともと違反していた形は数えない。前後で系列の並びが同じこと。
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
 * 書き換えで新しく違反した錨の、書き換える前の値。その錨だけを外して書き直すのに使う。
 * 前後で系列と錨の並びが同じこと。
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

/** {@link breaksRingHierarchy} の、錨 1 つの記録についての版。 */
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
    // 前の形が無い面は、違反していれば新しい違反と数える。
    return snap.features.some(
      (f) => f.kind === FEATURE_KIND.Leaf && !validateRingHierarchy(f.shape, snap.vertices).valid,
    );
  }
  return snapshotBreaksRingHierarchy(prevSnap, snap);
}

/**
 * `time` に効いている錨か、より新しい錨のどこかで、同じ番号の頂点が `vertex` と違う座標を
 * 持つか。
 *
 * より古い錨は、終わりが書かれていなくても読まない。古い年に動かして今の座標で止まった頂点を
 * 「この先で動く」と読んでしまう。
 *
 * 「同じ点か」は `samePointAcrossSeam` で比べる（開発ガイド §5.107）。経度 180 と
 * -180 の違いや、末尾の桁の違いは、動いたことにしない。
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
