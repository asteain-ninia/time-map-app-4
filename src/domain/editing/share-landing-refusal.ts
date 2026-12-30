// 1 本の輪・線が、吸着させる 2 つの頂点を両方引いているときの例外。同じ番号が 2 度並ぶので、
// 確定を断って理由を出す。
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
