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

import { displayedIntervals } from '../domain/hierarchy/sole-direct-domain';
import type { DomainProject } from '../domain/persistence/index';
import { FEATURE_KIND } from '../domain/feature';
import type { FeatureId, VertexId } from '../domain/ids';
import type { TimePoint } from '../domain/time/time-point';
import { hasVertex } from '../domain/vertex';

import type { ExistenceResolver } from './state/existence';
import { featureByIdAt, featureExistsAt, liveExistenceIndex, verticesAt } from './live-lookup';

import { citedVertices, createOwnerSelectionCorrespondence } from './selection-boundaries';

/**
 * Build an {@link ExistenceResolver} bound to the live domain root. The `getRoot`
 * thunk is read on every predicate call so the resolver always sees the CURRENT
 * committed root (a load / new / edit swaps it wholesale), never a stale capture.
 *
 * - `featureExistsAt(id, t)` — the feature is effective at `t` iff it appears in
 *   the union of every present anchor's snapshot at `t` (featuresAt). This is the
 *   exact set the renderer draws and the hit-test picks from (単一真実源).
 * - `vertexExistsAt(owner, vid, t)` — その年の持ち主の地物が `vid` を引いているか。
 *   頂点の体がどこかに在るだけでは足りない ―― 持ち主がその番号を引いていない年で
 *   選択を保つと、別の頂点の選択になってしまう。集約地物は自分の形を持たないので、
 *   その場合だけ頂点の体の存在（verticesAt）で答える。
 */
export function createLiveExistenceResolver(
  getRoot: () => DomainProject,
): ExistenceResolver {
  // root の違う世代・Undo の対応を混ぜない。古い世代は Undo 履歴から外れれば回収できる。
  type RootMemo = {
    readonly markedOwners: ReadonlySet<FeatureId>;
    readonly byOwner: Map<FeatureId, ReturnType<typeof createOwnerSelectionCorrespondence>>;
  };
  const byRoot = new WeakMap<DomainProject, RootMemo>();
  function memo(root:DomainProject):RootMemo{
    let held=byRoot.get(root);
    if(held===undefined){
      held={markedOwners:new Set(root.selectionRenames?.map(m=>m.ownerFeatureId)),byOwner:new Map()};
      byRoot.set(root,held);
    }
    return held;
  }
  function correspondence(root: DomainProject, owner: FeatureId) {
    const byOwner=memo(root).byOwner;
    let held=byOwner.get(owner);
    if(held===undefined)byOwner.set(owner,held=createOwnerSelectionCorrespondence(root,owner));
    return held;
  }
  return {
    featureExistsAt: (featureId: FeatureId, time: TimePoint): boolean =>
      featureExistsAt(getRoot(), time, featureId),
    vertexExistsAt: (
      ownerFeatureId: FeatureId,
      vertexId: VertexId,
      time: TimePoint,
    ): boolean => {
      const root = getRoot();
      const owner = featureByIdAt(root, time, ownerFeatureId);
      if (owner === undefined) return false;
      if (owner.kind === FEATURE_KIND.Aggregate) {
        return hasVertex(verticesAt(root, time), vertexId);
      }
      return citedVertices(owner).has(vertexId);
    },
    // B26: どこかの年に存在するかを返す（地図や一覧と同じ判定。`featureExistsAt` をどの年で呼んでも偽なら
    // 偽）。歴史の錨が残っていても、どの年にも存在しない地物（下位領域が 1 つも無いままの集約地物など）は偽
    // （問 2 の段 Q2-2）。編集・取り消しのあとに 1 回だけ計算する（年の移動では再計算しない）。
    featureExistsInAnyYear: (featureId: FeatureId): boolean =>
      displayedIntervals(liveExistenceIndex(getRoot()), featureId).length > 0,
    // すべての境界で一意にたどれた場合だけ、途中で元の番号が別の角に使われても対応関係を優先する。
    // たどれない境界は undefined を返すので、元の番号や両端の規則は変わらない。
    confirmedCornerForTimeMove: (owner, vertexId, fromTime, toTime) => {
      const root=getRoot();
      if(!root.selectionRenames?.length || !memo(root).markedOwners.has(owner))return undefined;
      return correspondence(root,owner).confirmed(vertexId,fromTime,toTime);
    },
    // 年の移動で、選んでいる頂点が移動先の年に同じ番号で居ないとき、書き置きの
    // 対応で同じ角の別の番号を引く。輪の並びの位置では引かない ―― 削除と追加で
    // 並びが変わると、同じ位置には別の頂点が居て、選択がそちらへ移ってしまう。
    // 対応が無ければ undefined（選択は外れる）。
    sameCornerVertexId: (
      ownerFeatureId: FeatureId,
      vertexId: VertexId,
      fromTime: TimePoint,
      toTime: TimePoint,
    ): VertexId | undefined => {
      const root=getRoot();
      if(!root.snapMarks?.length && !root.selectionRenames?.length)return undefined;
      return correspondence(root,ownerFeatureId).resolve(vertexId,fromTime,toTime);
    },
  };
}
