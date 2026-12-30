// 選択の状態から、右サイドバーに何を出すかを決める。選んでいる地物の id と、選んでいる頂点の
// 持ち主から直接決める。案内の文も、編集できるかも、編集の対象も、この結果だけを使う。

import type { FeatureId, VertexId } from '../../domain/ids';
import {
  CONTEXT_KIND,
  type VertexContext,
  type VertexOwnerLookup,
  analyzeVertexContext,
} from '../../domain/selection';

import { PROPERTY_STRINGS } from './messages';

export const DISPLAY_KIND = {
  ActiveFeature: 'activeFeature',
  ContextFeature: 'contextFeature',
  Multiple: 'multiple',
  Unknown: 'unknown',
  Empty: 'empty',
} as const;

/**
 * 何を出すか。`editable` は、編集する地物が 1 つに決まる 2 つの場合だけ真。ほかは案内の文を
 * 持ち、地物を持たない。
 */
export type DisplayDecision =
  | {
      readonly kind: typeof DISPLAY_KIND.ActiveFeature;
      readonly targetFeatureId: FeatureId;
      readonly editable: true;
    }
  | {
      readonly kind: typeof DISPLAY_KIND.ContextFeature;
      readonly targetFeatureId: FeatureId;
      readonly editable: true;
    }
  | {
      readonly kind: typeof DISPLAY_KIND.Multiple;
      readonly message: string;
      readonly editable: false;
    }
  | {
      readonly kind: typeof DISPLAY_KIND.Unknown;
      readonly message: string;
      readonly editable: false;
    }
  | {
      readonly kind: typeof DISPLAY_KIND.Empty;
      readonly message: string;
      readonly editable: false;
    };

export interface RawSelectionInput {
  readonly activeFeatureId: FeatureId | null;
  readonly vertexIds: ReadonlySet<VertexId>;
  readonly ownerLookup: VertexOwnerLookup;
}

/**
 * 選んでいる地物があれば、それを優先する。無ければ、選んでいる頂点の持ち主を
 * {@link analyzeVertexContext} で調べて決める。
 */
export function decideDisplay(input: RawSelectionInput): DisplayDecision {
  if (input.activeFeatureId !== null) {
    return {
      kind: DISPLAY_KIND.ActiveFeature,
      targetFeatureId: input.activeFeatureId,
      editable: true,
    };
  }

  // 全部の頂点の持ち主を調べる。持ち主の分からない頂点が混ざっていても、1 つの地物とみなさない。
  const context: VertexContext = analyzeVertexContext(
    input.vertexIds,
    input.ownerLookup,
  );

  switch (context.kind) {
    case CONTEXT_KIND.Single:
      return {
        kind: DISPLAY_KIND.ContextFeature,
        targetFeatureId: context.ownerFeatureId,
        editable: true,
      };
    case CONTEXT_KIND.Multi:
      return {
        kind: DISPLAY_KIND.Multiple,
        message: PROPERTY_STRINGS.multipleFeatures,
        editable: false,
      };
    case CONTEXT_KIND.Unknown:
      return {
        kind: DISPLAY_KIND.Unknown,
        message: PROPERTY_STRINGS.unknownOwner,
        editable: false,
      };
    case CONTEXT_KIND.Empty:
      return {
        kind: DISPLAY_KIND.Empty,
        message: PROPERTY_STRINGS.emptySelection,
        editable: false,
      };
    default: {
      const _never: never = context;
      return _never;
    }
  }
}

/** 編集する地物の id。案内だけのときは null。 */
export function targetFeatureIdOf(decision: DisplayDecision): FeatureId | null {
  return decision.kind === DISPLAY_KIND.ActiveFeature ||
    decision.kind === DISPLAY_KIND.ContextFeature
    ? decision.targetFeatureId
    : null;
}
