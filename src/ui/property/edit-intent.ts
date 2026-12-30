// UI layer (U32 / property panel): edit-intent assembly + no-op guard (FR-97 /
// FR-84, 教訓 5.24 / 5.15).
//
// The property panel does NOT apply edits — it assembles the INTENT (target
// feature, edit time, new values) and hands it to the command base (contracts.
// EditDispatch). Two rules are enforced here, purely and testably:
//   - 教訓 5.15: the edit TIME is **the CURRENT time**（地図が描いている時刻）,
//     never system time. The caller passes it in (already rounded to the year by
//     {@link decideEditPlan}); this module never reads a clock.
//     **増分 2 でここが変わった**: 以前は「選択中の錨の開始時刻」だったので、画面に
//     「1200年」と出ていても保存すると 0 年の錨が黙って書き換わった（設計書 §D.3 /
//     裁定 §N-2 の (A)。FR-57 must が FR-84 should の後半に優先する）。
//   - 教訓 5.24: a confirm whose values equal the baseline (the current feature
//     state) is a no-op — it must NOT be dispatched, so no ghost undo entry is
//     pushed. The baseline is derived from the SAME source the form syncs to
//     (the current feature), via {@link valuesFromFeature}.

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

/**
 * 2 つの値が **すべての項目で** 等しいか。下書きを作り直すかどうかの判定に使う。
 *
 * 以前は「キーを並べ替えて連結した署名文字列」で比べていたが、作業メモが値に加わって
 * 上限 10 万字の本文まで毎レンダー連結することになるので、項目ごとの比較に替えた
 * （意味は同じ・費用だけ下がる）。項目が増えたら型エラーになるよう、{@link
 * valuesFromFeature} と同じ形を明示的に並べる。
 */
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
    a.paletteTheme === b.paletteTheme &&
    a.pointIcon === b.pointIcon &&
    a.pointSize === b.pointSize
  );
}

// B1123: 保存時に正規化される項目は打ちかけの有無にも同じ同値性を使う。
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
 * 入力途中の値を、新しい確定値へ移す。元にした値（`from`）から変更した項目だけを残し、変更していない項目は
 * 新しい確定値（`to`）に合わせる。変更していない項目まで残すと、保存したときに自動配色などの変更を古い値で
 * 上書きしてしまう。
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
    paletteTheme: pick('paletteTheme'),
    ...(to.pointIcon === undefined ? {} : { pointIcon: pick('pointIcon') ?? to.pointIcon }),
    ...(to.pointSize === undefined ? {} : { pointSize: pick('pointSize') ?? to.pointSize }),
  };
}

/**
 * Project a feature's basic attributes + color into the editable form values
 * (FR-97). This is the SINGLE source both the form's initial sync and the no-op
 * baseline read from, so the baseline can never drift from what the form shows
 * (教訓 5.24).
 */
export function valuesFromFeature(feature: Feature): PropertyEditValues {
  return carriedAttributesOf(feature);
}

/**
 * True iff `next` equals the feature's current values (the no-op baseline). Uses
 * the domain value-equality helpers so the comparison matches the domain's own
 * notion of equality (教訓 5.24). Compared via real attribute/color objects so a
 * field-by-field drift cannot creep in.
 */
export function isNoOpEdit(feature: Feature, next: PropertyEditValues): boolean {
  // 種別ラベル・参照名・作業メモも保存の対象なので、no-op 判定に必ず含める（設計書 §C.6）。1 つだけ
  // 直したときに「何も起きない」ようでは、保存の対象と宣言した意味が無い。種別ラベル・参照名は
  // 保存処理が正規化する（前後の空白を除き、空なら未設定扱いになる）ので、同じ正規化を通して比べる。
  // 生の文字で比べると、空白だけを入力して保存したときに何も変えないコマンドが履歴に追加されてしまう
  // （§5.24）。
  if (!kindLabelsEqual(feature.kindLabel, next.kindLabel)) return false;
  if (!referenceNamesEqual(feature.referenceName, next.referenceName)) return false;
  if ((feature.detailDocument ?? '') !== next.detailDocument) return false;
  if (feature.kind === FEATURE_KIND.Point &&
      ((next.pointIcon !== undefined && pointIconOf(feature) !== next.pointIcon) ||
       (next.pointSize !== undefined && pointSizeOf(feature) !== next.pointSize))) return false;
  // 飾りの開始年／終了年は保存の対象ではない（A7）ので、地物が持っている値をそのまま
  // 使う。ここで下書きの値を混ぜると「触っていない飾りの年」で no-op 判定が動く。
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
    next.paletteTheme,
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
          // 飾りの開始年／終了年は保存の対象ではない（A7 / GPT#8）。地物が持って
          // いる値をそのまま持ち越す（画面では読み取り専用に出している）。
          withAttributes(
            feature,
            createBasicAttributes(v.name, feature.attributes.startYear, feature.attributes.endYear),
          ),
          createColorInfo(
            v.autoColorEnabled,
            v.fillColor,
            v.selectedColor,
            v.borderColor,
            v.paletteTheme,
            v.fillOpacity,
            v.selectedOpacity,
          ),
        ),
        // 空文字・空白だけ = 付いていない（withKindLabel が absent へ正規化する）。
        v.kindLabel,
      ),
      v.detailDocument,
    ),
    // 空文字 = 付いていない（withReferenceName が absent へ正規化する）。
    v.referenceName,
  );
  return edited.kind === FEATURE_KIND.Point
    ? withPointAppearance(edited, v.pointIcon ?? pointIconOf(edited), v.pointSize ?? pointSizeOf(edited))
    : edited;
}

/**
 * Assemble the edit intent for dispatch (教訓 5.15). `editTime` は呼び出し側
 * （{@link decideEditPlan}）が決める。時計は読まない。
 */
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
