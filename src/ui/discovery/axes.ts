// 表示の設定で地物をまとめる種類（点・線・面）。

import { FEATURE_KIND, type FeatureKind } from '../../domain/feature';

/** 末端の面と集約地物は、どちらも「面」として扱う。 */
export const FEATURE_KIND_AXIS = {
  Point: FEATURE_KIND.Point,
  Line: FEATURE_KIND.Line,
  Area: 'area',
} as const;

export type FeatureKindAxis =
  (typeof FEATURE_KIND_AXIS)[keyof typeof FEATURE_KIND_AXIS];

export const ALL_FEATURE_KIND_AXES: readonly FeatureKindAxis[] = [
  FEATURE_KIND_AXIS.Point,
  FEATURE_KIND_AXIS.Line,
  FEATURE_KIND_AXIS.Area,
] as const;

export function kindAxisOf(kind: FeatureKind): FeatureKindAxis {
  switch (kind) {
    case FEATURE_KIND.Point:
      return FEATURE_KIND_AXIS.Point;
    case FEATURE_KIND.Line:
      return FEATURE_KIND_AXIS.Line;
    case FEATURE_KIND.Leaf:
    case FEATURE_KIND.Aggregate:
      return FEATURE_KIND_AXIS.Area;
  }
}
