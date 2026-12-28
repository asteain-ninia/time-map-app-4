// B483 / FR-32: 1 本の輪・線が、吸着させる 2 頂点をどちらも参照している。同じ番号を 2
// 度並べることになるため、確定を拒否して利用者に理由を表示する。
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
