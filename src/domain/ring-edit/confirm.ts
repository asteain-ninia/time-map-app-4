// 輪の追加と削除の結果を、1 つの編集案にして確定の手続きへ渡す。競合の解決まで含めて、1 回で元に
// 戻せる。歴史の錨を記録する時点は、呼び出し側が渡す現在表示している時点とする。

import type { TimePoint } from '../time/time-point';
import type { LeafFeature } from '../feature';
import { asFeatureId, type FeatureId } from '../ids';
import type { Vertex } from '../vertex';
import {
  buildSnapshot,
  prepareRelease,
  type FeatureSnapshot,
  type PreparedRelease,
} from '../editing/edit-flow';
import {
  EDIT_TOOL,
  beginDrag,
  type DragSession,
  type DragTarget,
} from '../editing/drag-session';
import { createCoordinate } from '../coordinate';

/**
 * {@link prepareRelease} に渡す仮の地物 id。編集の中身が空のときだけ使われ、そのときは何も
 * 確定しない。
 */
const PLACEHOLDER_FEATURE_ID: FeatureId = asFeatureId('ring-edit:no-feature');

/**
 * ドラッグではない確定のための、動きの無いドラッグの状態。{@link prepareRelease} が変更の有無を
 * 見るときにだけ使い、その判定は `forceChanged` で上書きする。
 */
function nonDragSession(featureId: FeatureId): DragSession {
  const target: DragTarget = { tool: EDIT_TOOL.FeatureMove, featureId };
  return beginDrag(target, createCoordinate(0, 0));
}

/**
 * 地物が残るときの編集の中身。地物の全体と、操作で作った頂点をまとめる。`reusedVertices` は、
 * 足した輪が使う既存の頂点（`FeatureSnapshot.reusedVertices`）。
 */
export function snapshotForLeaf(
  feature: LeafFeature,
  vertices: readonly Vertex[],
  reusedVertices: readonly Vertex[] = [],
): FeatureSnapshot {
  return buildSnapshot({ feature, vertices, reusedVertices });
}

/** 地物ごと消えるときの編集の中身。 */
export function snapshotForDeletedFeature(featureId: FeatureId): FeatureSnapshot {
  return buildSnapshot({ vertices: [], deletedFeatureId: featureId });
}

/** 輪の操作の提案を作る。確定は呼び出し元が行う。追加も削除も必ず変更になるので、変更ありとして扱う。 */
export function prepareRingEdit(snapshot: FeatureSnapshot, anchorTime: TimePoint): PreparedRelease {
  const featureId = snapshot.deletedFeatureId ?? snapshot.feature?.id ?? PLACEHOLDER_FEATURE_ID;
  return prepareRelease({ session: nonDragSession(featureId), anchorTime, snapshot, forceChanged: true });
}
