// 所属変更で選ぶ、新しい上位領域の型。割譲・連邦化・独立・帰属・直轄化・自治化・解体は、
// どれも「新しい上位領域をどう決めるか」の違いで表し、操作の種類としては持たない。
//
// - `existing`: 既にある地物を選ぶ。
// - `none`: 最上位にする。
// - `create`: 新しい集約地物を作って上位領域にする。その上も同じ型で決めるので、何段でも挟める。

import type { FeatureId } from '../ids';

export const PARENT_DECISION = {
  /** 既存面情報を新上位領域に選ぶ (割譲・帰属・直轄化)。 */
  Existing: 'existing',
  /** 親なし＝最上位領域へ (独立・解体の構成要素)。 */
  None: 'none',
  /** 新規上位領域 (集約地物) を作成して割り当てる (連邦化・自治化)。 */
  Create: 'create',
} as const;

/**
 * 新しく作る上位領域の、いちばん上の決め方。
 *
 * - `existing-top`: 既にある最上位の地物の下に置く（帰属）。
 * - `new-top`: 新しい上位領域を最上位にする（連邦化など）。
 */
export const CREATE_TERMINAL = {
  ExistingTop: 'existing-top',
  NewTop: 'new-top',
} as const;

/** 新しく作る上位領域の名前と種別ラベル。集約地物は形を持たない。種別ラベルは表示だけに使う。 */
export interface NewAggregateSpec {
  /** 集約地物の名称。 */
  readonly name: string;
  /** 種別ラベル。表示だけに使う。 */
  readonly kindLabel?: string;
}

/** 新しい上位領域の決め方。 */
export type ParentDecision =
  | { readonly kind: typeof PARENT_DECISION.Existing; readonly parentId: FeatureId }
  | { readonly kind: typeof PARENT_DECISION.None }
  | {
      readonly kind: typeof PARENT_DECISION.Create;
      /** 生成する集約地物の名称・種別ラベル。 */
      readonly spec: NewAggregateSpec;
      /** 新しく作る集約地物の、さらに上の決め方。`create` を重ねると、何段でも挟める。 */
      readonly above: ParentDecision;
    };

export function parentExisting(parentId: FeatureId): ParentDecision {
  return { kind: PARENT_DECISION.Existing, parentId };
}

export const parentNone: ParentDecision = { kind: PARENT_DECISION.None };

export function parentCreate(spec: NewAggregateSpec, above: ParentDecision): ParentDecision {
  return { kind: PARENT_DECISION.Create, spec, above };
}

/**
 * 新しい上位領域を作り、そのいちばん上を `terminal` で決める。`ExistingTop` は最上位の
 * `topId` の下に置き、`NewTop` は最上位にする。
 */
export function parentCreateWithTerminal(
  spec: NewAggregateSpec,
  terminal:
    | { readonly kind: typeof CREATE_TERMINAL.ExistingTop; readonly topId: FeatureId }
    | { readonly kind: typeof CREATE_TERMINAL.NewTop },
): ParentDecision {
  const above =
    terminal.kind === CREATE_TERMINAL.ExistingTop ? parentExisting(terminal.topId) : parentNone;
  return parentCreate(spec, above);
}
