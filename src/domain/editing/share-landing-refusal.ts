// B483 / FR-32: 1本の輪・線が吸着させる2頂点をどちらも引いている。
// 同じ番号を2度並べることになるので、確定を断って利用者に理由を言う。
import type { FeatureId, VertexId } from '../ids';

export class ShareLandingCollapseError extends Error {
  constructor(
    readonly featureId: FeatureId,
    readonly featureName: string | null,
    readonly container: 'ring' | 'line',
    readonly dragged: VertexId,
    readonly target: VertexId,
  ) {
    super(`share pair collapses a ring or line: ${dragged} -> ${target} in ${featureId}`);
    this.name = 'ShareLandingCollapseError';
  }
}
