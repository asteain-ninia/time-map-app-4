// 表示の設定で地物をまとめる種類（点・線・面）。

/** 末端の面と集約地物は、どちらも「面」として扱う。 */
export const FEATURE_KIND_AXIS = {
  Point: 'point',
  Line: 'line',
  Area: 'area',
} as const;

export type FeatureKindAxis =
  (typeof FEATURE_KIND_AXIS)[keyof typeof FEATURE_KIND_AXIS];

export const ALL_FEATURE_KIND_AXES: readonly FeatureKindAxis[] = [
  FEATURE_KIND_AXIS.Point,
  FEATURE_KIND_AXIS.Line,
  FEATURE_KIND_AXIS.Area,
] as const;

/** ドメインの `FEATURE_KIND` と同じ値。ずれは単体テストが止める。 */
export type DomainFeatureKind = 'point' | 'line' | 'leaf' | 'aggregate';

export function kindAxisOf(kind: DomainFeatureKind): FeatureKindAxis {
  switch (kind) {
    case 'point':
      return FEATURE_KIND_AXIS.Point;
    case 'line':
      return FEATURE_KIND_AXIS.Line;
    case 'leaf':
    case 'aggregate':
      return FEATURE_KIND_AXIS.Area;
  }
}
