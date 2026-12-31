// 合体（結合）で選ぶ、結果地物の上位領域とプロパティの型。上位領域の選び方は、所属変更の
// {@link ParentDecision} をそのまま使う。

import type { NewFeatureProperties } from '../feature';
import type { FeatureId } from '../ids';

export {
  PARENT_DECISION,
  type ParentDecision,
  parentExisting,
  parentNone,
  parentCreate,
  parentCreateWithTerminal,
  CREATE_TERMINAL,
} from '../affiliation/decision';

export const PROPERTY_DECISION = {
  /** 結合対象いずれかのプロパティを引き継ぐ (どの対象かを ID で選ぶ)。 */
  Inherit: 'inherit',
  /** 新規にプロパティを入力する (追加時の入力フローを再利用)。 */
  New: 'new',
} as const;

/**
 * プロパティの決め方。`inherit` は合体する地物の 1 つから引き継ぎ、`new` は新しい値を使う。
 * 形は含まない。
 */
export type PropertyDecision =
  | { readonly kind: typeof PROPERTY_DECISION.Inherit; readonly sourceId: FeatureId }
  | { readonly kind: typeof PROPERTY_DECISION.New; readonly properties: NewFeatureProperties };

export function propertyInherit(sourceId: FeatureId): PropertyDecision {
  return { kind: PROPERTY_DECISION.Inherit, sourceId };
}

export function propertyNew(properties: NewFeatureProperties): PropertyDecision {
  return { kind: PROPERTY_DECISION.New, properties };
}
