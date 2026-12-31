// 監視と確定後の予告が、描かれている同じ対象を引く入口。
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { featureByIdAt, leafTargetShapeAt } from '../live-lookup';
import type { ResolveFeature, ResolveLeafShape } from './tool-ports';

export function createDrawnToolTargetReaders(
  getRoot: () => DomainProject,
  getTime: () => TimePoint,
  isDrawn: (id: FeatureId) => boolean,
): { readonly resolveFeature: ResolveFeature; readonly resolveLeafShape: ResolveLeafShape } {
  const read = <T>(id: FeatureId, resolve: (root: DomainProject, time: TimePoint, id: FeatureId) => T | undefined): T | undefined =>
    isDrawn(id) ? resolve(getRoot(), getTime(), id) : undefined;
  return {
    resolveFeature: (id) => read(id, featureByIdAt),
    resolveLeafShape: (id) => read(id, leafTargetShapeAt),
  };
}
