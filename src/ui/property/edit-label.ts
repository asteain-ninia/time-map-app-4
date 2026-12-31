// 右サイドバーの［保存］の操作名を、変えた項目に合わせて決める。
import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { pointAppearanceEqual } from '../../domain/point-appearance';
import { UI_COMMAND_LABEL, type UiCommandLabel } from '../shell/command-result';

/** 変えた欄が 1 種類だけならその欄の操作名、2 種類以上なら「基本情報の変更」。 */
export function propertyEditLabel(before: Feature, after: Feature): UiCommandLabel {
  const changed: UiCommandLabel[] = [];
  if (before.attributes.name !== after.attributes.name) changed.push(UI_COMMAND_LABEL.EditName);
  if (before.kindLabel !== after.kindLabel) changed.push(UI_COMMAND_LABEL.EditKind);
  if (before.referenceName !== after.referenceName) changed.push(UI_COMMAND_LABEL.EditReference);
  if (JSON.stringify(before.color) !== JSON.stringify(after.color)) changed.push(UI_COMMAND_LABEL.EditColor);
  if (before.kind === FEATURE_KIND.Point && after.kind === FEATURE_KIND.Point && !pointAppearanceEqual(before, after)) {
    changed.push(UI_COMMAND_LABEL.EditPointAppearance);
  }
  if (before.detailDocument !== after.detailDocument) changed.push(UI_COMMAND_LABEL.EditNote);
  return changed.length === 1 ? (changed[0] as UiCommandLabel) : UI_COMMAND_LABEL.Edit;
}
