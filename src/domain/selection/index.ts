// U22 選択処理の公開バレル。
//
// 選択に関する単一の真実源である。アクティブ地物（0 件または 1 件）、頂点選択セット、
// そこから導かれる頂点選択コンテキスト、純粋な状態遷移リデューサー、同時移動の仕様、
// U19 が描画する視覚的フィードバックの分類、および構造変更・時間変更に伴う再解決を提供する。
// ここにあるコードはすべてフレームワークに依存しないドメインロジックである（技術方針 2.5、
// NFR 5.8）。

// 層をまたぐ契約型（U24、U20、U19）。
export {
  HIT_KIND,
  type HitResult,
  featureBodyHit,
  vertexHit,
  edgeHit,
  EMPTY_HIT,
  type VertexOwnerLookup,
  ownerLookupFromMap,
  type VertexMoveDelta,
  deltaBetween,
  isZeroDelta,
} from './contracts';

// 選択状態の値と生成関数。
export {
  type ActiveFeature,
  POINTER_PHASE,
  type Transient,
  IDLE_TRANSIENT,
  type SelectionState,
  EMPTY_SELECTION,
  withVertexSet,
  withoutVertexSet,
  replaceVertices,
  toggleVertex,
  addVertices,
  companionVertexIdsFor,
  withActiveFeature,
  selectActiveFeature,
  withTransient,
  discardTransient,
  isInteracting,
} from './state';

// 純粋リデューサーとイベント。
export {
  SELECTION_EVENT,
  type SelectionEvent,
  type RectangleHit,
  type RectangleResolver,
  EMPTY_RECTANGLE_RESOLVER,
  type ReduceOptions,
  reduceSelection,
} from './reducer';

// 頂点選択コンテキストの分析（FR-81、教訓 5.10）。
export {
  CONTEXT_KIND,
  type VertexContext,
  EMPTY_CONTEXT,
  analyzeVertexContext,
} from './context';

// 視覚的フィードバックの分類（FR-82、教訓 5.29）。
export {
  FEATURE_HIGHLIGHT,
  type FeatureHighlight,
  type FeatureHighlightInput,
  classifyFeatureHighlights,
} from './visual';

// 構造変更・時間変更・表示制御変更後の再解決（教訓 5.11、5.5）。
export {
  type NextTargetPreference,
  reresolveAfterStructureChange,
  type ExistenceAtTime,
  revalidateForTime,
  revalidateForTimeMove,
  revalidateAfterEdit,
  revalidateForDisplay,
} from './reresolve';
