// その年に地物・頂点が存在するかの判定のインターフェース。判定は歴史の錨の側にだけ置き、ストアでは
// 書き直さない。

import type { FeatureId, VertexId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

export type FeatureExistsAt = (featureId: FeatureId, time: TimePoint) => boolean;

export type VertexExistsAt = (
  featureId: FeatureId,
  vertexId: VertexId,
  time: TimePoint,
) => boolean;

/** 選択の見直しに使う判定の組。 */
export interface ExistenceResolver {
  readonly featureExistsAt: FeatureExistsAt;
  readonly vertexExistsAt: VertexExistsAt;
  /**
   * その地物がどこかの年に存在するか。編集・取り消しの後の見直しだけが使う。
   * 省くと「存在する」とみなし、選択を外さない。
   */
  readonly featureExistsInAnyYear?: (featureId: FeatureId) => boolean;
  /** 途中のすべての境で一対一と証明できた対応。証明できなければ `undefined`。 */
  readonly confirmedCornerForTimeMove?: (
    ownerFeatureId: FeatureId, vertexId: VertexId, fromTime: TimePoint, toTime: TimePoint,
  ) => VertexId | undefined;
  /**
   * 年の移動時に、選択中の頂点を同じ地物の同じ角に対応する別の番号へ選び直す処理
   * （`domain/selection/reresolve.ts` の `ExistenceAtTime.sameCornerVertexId`）。省略した実装では
   * 選び直さない（その年に存在しない頂点の選択は外れる）。
   */
  readonly sameCornerVertexId?: (
    ownerFeatureId: FeatureId,
    vertexId: VertexId,
    fromTime: TimePoint,
    toTime: TimePoint,
  ) => VertexId | undefined;
}

/** すべて存在するとみなす既定値。本体では必ず実物に差し替える。 */
export const ALWAYS_PRESENT_RESOLVER: ExistenceResolver = {
  featureExistsAt: () => true,
  vertexExistsAt: () => true,
};
