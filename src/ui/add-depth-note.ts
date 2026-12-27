// B589: 追加した下位領域を選んでいる間だけ見えるとき、保存の結果に深さの知らせを続ける。
import { FEATURE_KIND } from '../domain/feature';
import { derivedDepths, isDepthUndefined } from '../domain/hierarchy';
import type { FeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/serialize';
import type { TimePoint } from '../domain/time/time-point';
import type { DisplayControlInput } from '../render/display-pipeline';
import type { FilterState } from './discovery/index';
import { resolveDisplayFor } from './map/display-resolution-cache';
import { resolveFilteredDisplay } from './map/filtered-display';
import { APP_STRINGS } from './shell/strings';

/** 選択による上描きなしの表示を、描画側と同じ解決結果で確かめる。深さを上げても絞り込み等で隠れるなら、この文は出さない。 */
export function addDepthNote(
  root: DomainProject,
  id: FeatureId,
  time: TimePoint,
  control: DisplayControlInput,
  filter: FilterState,
): string | null {
  if (control.globalDepth !== 0) return null;
  const current = resolveDisplayFor(root, time, control);
  const feature = current.areaFeaturesById.get(id);
  if (feature?.kind !== FEATURE_KIND.Leaf || feature.parentId === undefined) return null;
  if (current.resolved.shapes.some((shape) => shape.featureId === id)) return null;
  const depth = derivedDepths(current.forest).get(id);
  if (depth === undefined || isDepthUndefined(depth) || depth <= 0) return null;
  const expanded = resolveDisplayFor(root, time, { ...control, globalDepth: depth });
  if (!expanded.resolved.shapes.some((shape) => shape.featureId === id)) return null;
  const filtered = resolveFilteredDisplay(expanded, filter);
  if (filtered !== null && !filtered.visibleIds.has(id)) return null;
  return APP_STRINGS.addedHiddenByDepth(depth);
}
