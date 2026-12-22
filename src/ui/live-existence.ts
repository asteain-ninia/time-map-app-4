// UI layer — the LIVE time-existence resolver over the committed DomainProject.
//
// WHY THIS FILE EXISTS (教訓 5.5 / 5.6 / 5.29 — 単一の真実源):
// The session store (U16) re-validates time-dependent selection on EVERY
// time-change through an injected {@link ExistenceResolver} (existence.ts). The
// store re-implements NO time logic — it calls the injected predicates opaquely.
// The composition root must therefore supply predicates bound to the LIVE domain
// root so a time change actually deselects a feature / vertex that ceased to
// exist at the new time (FR-64 / FR-66 / FR-70). Before this, App.tsx created the
// store with NO `existence` option, so it fell back to ALWAYS_PRESENT_RESOLVER
// and the documented re-validation funnel was a silent no-op in the shipped app:
// selecting a feature effective only in [t0, t1] then moving the timeline past t1
// left it the active selection (property panel / delete / edit-move all acted on
// a feature `resolveAt` no longer returned) even though the map had dropped it.
//
// The resolution rule is the SAME live-lookup the renderer / hit-test / knife use
// (featuresAt / verticesAt), so "exists for re-validation" == "drawn / hittable"
// — no second truth source that could drift. The resolver reads the root through
// an injected `getRoot` thunk (NOT a captured snapshot, 教訓 5.6): the store is
// created before its own state exists, so the root is read live at call time, the
// same getRoot-ref pattern recordCommit uses.

import { existenceIntervals } from '../domain/hierarchy/existence';
import type { DomainProject } from '../domain/persistence/index';
import { FEATURE_KIND, type Feature } from '../domain/feature';
import type { FeatureId, VertexId } from '../domain/ids';
import type { TimePoint } from '../domain/time/time-point';
import { hasVertex } from '../domain/vertex';

import type { ExistenceResolver } from './state/existence';
import { featureByIdAt, featureExistsAt, liveExistenceIndex, verticesAt } from './live-lookup';

/**
 * 地物の頂点の並び（リングごと。線は 1 本、点は 1 つ）。年の移動で同じ位置の
 * 頂点を選び直すための読み取りで、リングは id で対応付ける。
 */
function vertexSequences(feature: Feature): readonly { key: string; ids: readonly VertexId[] }[] {
  switch (feature.kind) {
    case FEATURE_KIND.Leaf:
      return feature.shape.rings.map((ring) => ({ key: ring.id, ids: ring.vertexIds }));
    case FEATURE_KIND.Line:
      return [{ key: 'line', ids: feature.vertexIds }];
    case FEATURE_KIND.Point:
      return [{ key: 'point', ids: [feature.vertexId] }];
    case FEATURE_KIND.Aggregate:
      return [];
  }
}

/**
 * Build an {@link ExistenceResolver} bound to the live domain root. The `getRoot`
 * thunk is read on every predicate call so the resolver always sees the CURRENT
 * committed root (a load / new / edit swaps it wholesale), never a stale capture.
 *
 * - `featureExistsAt(id, t)` — the feature is effective at `t` iff it appears in
 *   the union of every present anchor's snapshot at `t` (featuresAt). This is the
 *   exact set the renderer draws and the hit-test picks from (単一真実源).
 * - `vertexExistsAt(_owner, vid, t)` — the vertex body is effective at `t` iff it
 *   appears in the union of every present anchor's vertex store at `t` (verticesAt).
 *   The owner's own existence is already enforced by U22's revalidateForTime,
 *   which gates the vertex pass on `featureExistsAt(owner, t)` first; this predicate
 *   only answers the vertex-body time-existence question.
 */
export function createLiveExistenceResolver(
  getRoot: () => DomainProject,
): ExistenceResolver {
  return {
    featureExistsAt: (featureId: FeatureId, time: TimePoint): boolean =>
      featureExistsAt(getRoot(), time, featureId),
    vertexExistsAt: (
      _ownerFeatureId: FeatureId,
      vertexId: VertexId,
      time: TimePoint,
    ): boolean => hasVertex(verticesAt(getRoot(), time), vertexId),
    // B26: どこかの年に存在するか（地図・一覧と同じ読み取り。`featureExistsAt` をどの年で引いても偽なら偽）。
    // 歴史の錨が残っていても、どの年にも存在しない地物（下位領域が 1 つも無いままの集約地物など）は偽
    // （問 2 の段 Q2-2）。編集・取り消しのあとに 1 回だけ読む（年の移動では読まない）。
    featureExistsInAnyYear: (featureId: FeatureId): boolean =>
      existenceIntervals(liveExistenceIndex(getRoot()), featureId).length > 0,
    // 年の移動で、選んでいる頂点を同じ地物のリングの同じ位置の頂点へ選び直す。
    // 頂点を動かした年をまたぐと番号が変わるため、そのままでは選択が外れる。
    // リングの頂点数が違う年では同じ位置とは言えないので選び直さない。
    vertexAtSameRingPosition: (
      ownerFeatureId: FeatureId,
      vertexId: VertexId,
      fromTime: TimePoint,
      toTime: TimePoint,
    ): VertexId | undefined => {
      const root = getRoot();
      const before = featureByIdAt(root, fromTime, ownerFeatureId);
      const after = featureByIdAt(root, toTime, ownerFeatureId);
      if (before === undefined || after === undefined) return undefined;
      const afterByKey = new Map(vertexSequences(after).map((seq) => [seq.key, seq.ids]));
      for (const seq of vertexSequences(before)) {
        const index = seq.ids.indexOf(vertexId);
        if (index < 0) continue;
        const ids = afterByKey.get(seq.key);
        if (ids === undefined || ids.length !== seq.ids.length) return undefined;
        return ids[index];
      }
      return undefined;
    },
  };
}
