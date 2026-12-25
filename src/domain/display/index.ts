// U34 の公開バレル。階層深度フォーカスおよび表示制御（FR-42 / FR-43）。
//
// 純粋なドメイン論理である。評価済みのフォレスト、U08 の派生深度、表示制御のしきい値（全体 N と個別
// フォーカス M）、および任意のフォーカス起点から、地物ごとの表示判定（実形状の描画、
// 集約形状へのまとめ、省略、強調）を生成する。集約形状の幾何計算は行わず、それは U08 の単一の派生
// 形状解決が担う。モード・選択状態・時間にも触れない（仕様 §やらないこと）。
//
// 依存方向はドメイン層のみであり、レンダリング層・UI 層・シェル層には依存しない。

export {
  DISPLAY_VERDICT,
  type DisplayVerdict,
  type DisplayDecision,
  type DisplayDecisionMap,
  type DepthRange,
  type FocusConfig,
  type DisplayDecisionInput,
  NO_FOCUS,
  classifyAtThreshold,
  depthRange,
  clampThreshold,
  verticalRegion,
  buildDisplayDecisions,
  drawableIds,
} from './depth-focus';

export {
  type ResolvedDisplayShape,
  type ResolvedDisplayFailure,
  type ResolvedDisplayShapes,
  type DisplayShapeCache,
  geometrySourceFor,
  resolveDisplayShapes,
  createDisplayShapeCache,
} from './resolve-display-shapes';
