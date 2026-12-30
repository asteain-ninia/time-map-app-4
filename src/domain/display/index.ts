// 階層の深さによる表示の公開窓口。

export {
  DISPLAY_VERDICT,
  type DisplayDecision,
  type FocusConfig,
  depthRange,
  clampThreshold,
  buildDisplayDecisions,
} from './depth-focus';

export {
  type ResolvedDisplayShape,
  type ResolvedDisplayShapes,
  type DisplayShapeCache,
  resolveDisplayShapes,
  createDisplayShapeCache,
} from './resolve-display-shapes';
