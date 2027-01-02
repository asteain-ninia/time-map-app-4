// 選択の見直しに使う、いまの根での存在の判定。描画や当たり判定と同じ関数を使うので、描かれるものと
// 食い違わない。根は呼ばれるたびに `getRoot` で読む。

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
 * いまの根に結び付けた {@link ExistenceResolver} を作る。
 *
 * - `featureExistsAt(id, t)`: 地物がその年に存在するか。
 * - `vertexExistsAt(owner, vid, t)`: その年に、持ち主の地物が `vid` を引いているか。
 *   頂点がどこかに在るだけでは足りない。持ち主が引いていない年で選択を保つと、
 *   別の頂点の選択になる。集約地物は自分の形を持たないので、頂点の存在だけで答える。
 */
export function createLiveExistenceResolver(
  getRoot: () => DomainProject,
): ExistenceResolver {
  // ルートごとにキャッシュを分ける。取り消しの履歴から外れたルート分は回収される。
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
    // どこかの年に存在するか。歴史の錨が残っていても、どの年にも存在しない地物（下位領域が
    // 1 つも無い集約地物など）は偽。編集や取り消しの後に 1 度だけ計算し、年の移動では計算し
    // 直さない。
    featureExistsInAnyYear: (featureId: FeatureId): boolean =>
      displayedIntervals(liveExistenceIndex(getRoot()), featureId).length > 0,
    // 全部の境で一意にたどれたときだけ、途中で元の番号が別の角に使われていても、対応を優先する。
    // たどれなければ undefined。
    confirmedCornerForTimeMove: (owner, vertexId, fromTime, toTime) => {
      const root=getRoot();
      if(!root.selectionRenames?.length || !memo(root).markedOwners.has(owner))return undefined;
      return correspondence(root,owner).confirmed(vertexId,fromTime,toTime);
    },
    // 移動先の年に同じ番号の頂点が無いとき、記録された対応から、同じ角の別の番号を取得する。
    // 無ければ undefined（選択は外れる）。輪の並び順の位置からは取得しない。頂点の追加や削除で
    // 並びが変わると、別の頂点に選択が移る。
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
