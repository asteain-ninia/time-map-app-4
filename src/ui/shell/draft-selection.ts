import type { FeatureId } from '../../domain/ids';

/** 選択を外すだけなら、その道具の打ちかけは手放さない。 */
export function selectionDisplacesDrawing(previous: FeatureId | null, next: FeatureId | null): boolean {
  return next !== null && next !== previous;
}
