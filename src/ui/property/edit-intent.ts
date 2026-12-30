// 右サイドバーの保存の中身（地物・時点・新しい値）を組み立てる。時点は呼び手が渡し、
// 時計は読まない。
//
// 値が元と同じなら確定へ渡さない。空の取り消しができてしまう。元の値は、入力欄の初めの値と同じ
// {@link valuesFromFeature} で作る。

import {
  basicAttributesEqual,
  colorInfoEqual,
  createBasicAttributes,
  createColorInfo,
} from '../../domain/attributes';
import {
  FEATURE_KIND,
  normalizeKindLabel,
  normalizeReferenceName,
  withAttributes,
  withColor,
  withDetailDocument,
  withKindLabel,
  withPointAppearance,
  withReferenceName,
  type Feature,
} from '../../domain/feature';
import { carriedAttributesOf } from '../../domain/editing/carry-forward';
import { pointIconOf, pointSizeOf } from '../../domain/point-appearance';
import type { TimePoint } from '../../domain/time/time-point';

import type { PropertyEditIntent, PropertyEditValues } from './contracts';

/** 全部の項目が等しいか。作業メモは 10 万字まであるので、文字列につないで比べない。 */
export function propertyValuesEqual(a: PropertyEditValues, b: PropertyEditValues): boolean {
  return (
    a.name === b.name &&
    kindLabelsEqual(a.kindLabel, b.kindLabel) &&
    referenceNamesEqual(a.referenceName, b.referenceName) &&
    a.detailDocument === b.detailDocument &&
    a.autoColorEnabled === b.autoColorEnabled &&
    a.fillColor === b.fillColor &&
    a.fillOpacity === b.fillOpacity &&
    a.selectedColor === b.selectedColor &&
    a.selectedOpacity === b.selectedOpacity &&
    a.borderColor === b.borderColor &&
    a.pointIcon === b.pointIcon &&
    a.pointSize === b.pointSize
  );
}

// 保存のときに整える項目は、変更があるかの判定でも、整えた値で比べる。
function kindLabelsEqual(a: string | undefined, b: string | undefined): boolean {
  return normalizeKindLabel(a) === normalizeKindLabel(b);
}

function referenceNamesEqual(a: string | undefined, b: string | undefined): boolean {
  return normalizeReferenceName(a) === normalizeReferenceName(b);
}

/** 文字を入力する項目の生の文字列が全部同じか（文字の履歴の基準を比べる）。 */
export function sameTextValues(a: PropertyEditValues, b: PropertyEditValues): boolean {
  return (
    a.name === b.name &&
    a.kindLabel === b.kindLabel &&
    a.referenceName === b.referenceName &&
    a.detailDocument === b.detailDocument
  );
}

/**
 * 入力途中の値を、新しい確定値へ移す。元の値 `from` から変えた項目だけを残し、ほかは
 * `to` に合わせる。変えていない項目まで残すと、保存したときに、自動配色などの変更を古い値で
 * 上書きする。
 */
export function rebasePropertyValues(
  draft: PropertyEditValues,
  from: PropertyEditValues,
  to: PropertyEditValues,
): PropertyEditValues {
  const pick = <K extends keyof PropertyEditValues>(key: K): PropertyEditValues[K] =>
    draft[key] === from[key] ? to[key] : draft[key];
  return {
    name: pick('name'),
    kindLabel: kindLabelsEqual(draft.kindLabel, from.kindLabel) ? to.kindLabel : draft.kindLabel,
    referenceName: referenceNamesEqual(draft.referenceName, from.referenceName) ? to.referenceName : draft.referenceName,
    detailDocument: pick('detailDocument'),
    autoColorEnabled: pick('autoColorEnabled'),
    fillColor: pick('fillColor'),
    fillOpacity: pick('fillOpacity'),
    selectedColor: pick('selectedColor'),
    selectedOpacity: pick('selectedOpacity'),
    borderColor: pick('borderColor'),
    ...(to.pointIcon === undefined ? {} : { pointIcon: pick('pointIcon') ?? to.pointIcon }),
    ...(to.pointSize === undefined ? {} : { pointSize: pick('pointSize') ?? to.pointSize }),
  };
}

/** 地物から、入力欄の値を作る。 */
export function valuesFromFeature(feature: Feature): PropertyEditValues {
  return carriedAttributesOf(feature);
}

/** `next` が地物のいまの値と同じか。 */
export function isNoOpEdit(feature: Feature, next: PropertyEditValues): boolean {
  // 種別と参照名は、保存するときに前後の空白が除かれる。同じように空白を除いてから比べないと、
  // 空白だけの入力で、何も変えない取り消しができる。
  if (!kindLabelsEqual(feature.kindLabel, next.kindLabel)) return false;
  if (!referenceNamesEqual(feature.referenceName, next.referenceName)) return false;
  if ((feature.detailDocument ?? '') !== next.detailDocument) return false;
  if (feature.kind === FEATURE_KIND.Point &&
      ((next.pointIcon !== undefined && pointIconOf(feature) !== next.pointIcon) ||
       (next.pointSize !== undefined && pointSizeOf(feature) !== next.pointSize))) return false;
  // 表示専用の開始年と終了年は保存の対象ではないので、地物の値をそのまま使う。
  const nextAttrs = createBasicAttributes(
    next.name,
    feature.attributes.startYear,
    feature.attributes.endYear,
  );
  const nextColor = createColorInfo(
    next.autoColorEnabled,
    next.fillColor,
    next.selectedColor,
    next.borderColor,
    next.fillOpacity,
    next.selectedOpacity,
  );
  return (
    basicAttributesEqual(feature.attributes, nextAttrs) &&
    colorInfoEqual(feature.color, nextColor)
  );
}

/** 欄の値を当てた地物（形は変えない）。保存の確定が使う。 */
export function featureWithEditValues(feature: Feature, v: PropertyEditValues): Feature {
  const edited = withReferenceName(
    withDetailDocument(
      withKindLabel(
        withColor(
          // 表示専用の開始年と終了年は、地物の値をそのまま持ち越す。
          withAttributes(
            feature,
            createBasicAttributes(v.name, feature.attributes.startYear, feature.attributes.endYear),
          ),
          createColorInfo(
            v.autoColorEnabled,
            v.fillColor,
            v.selectedColor,
            v.borderColor,
            v.fillOpacity,
            v.selectedOpacity,
          ),
        ),
        v.kindLabel,
      ),
      v.detailDocument,
    ),
    v.referenceName,
  );
  return edited.kind === FEATURE_KIND.Point
    ? withPointAppearance(edited, v.pointIcon ?? pointIconOf(edited), v.pointSize ?? pointSizeOf(edited))
    : edited;
}

/** 保存の中身を組み立てる。`editTime` は `decideEditPlan` が決めた時点。 */
export function buildEditIntent(
  feature: Feature,
  editTime: TimePoint,
  values: PropertyEditValues,
): PropertyEditIntent {
  return {
    featureId: feature.id,
    editTime,
    attributes: values,
  };
}
