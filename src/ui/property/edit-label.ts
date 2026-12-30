// 右の欄の［保存］が、何を変えたかに合わせて操作名を決める（バグ狩り 2026-11-08 の 3 回目 1-11）。
// 以前は「その年の錨の書き換え」「その年に錨を作る記録」と、錨の側から言っていたので、
// 名前を変えても状態行と取り消しに「名前」が出なかった。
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
