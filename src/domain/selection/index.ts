// 選択処理の公開窓口。

// 層をまたぐ契約型。
export {
  HIT_KIND,
  type HitResult,
  featureBodyHit,
  vertexHit,
  edgeHit,
  EMPTY_HIT,
  type VertexOwnerLookup,
  ownerLookupFromMap,
} from './contracts';

// 選択状態の値と生成関数。
export {
  type ActiveFeature,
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
} from './state';

// 純粋リデューサーとイベント。
export {
  SELECTION_EVENT,
  type RectangleHit,
  type RectangleResolver,
  reduceSelection,
} from './reducer';

export {
  CONTEXT_KIND,
  type VertexContext,
  EMPTY_CONTEXT,
  analyzeVertexContext,
} from './context';

export {
  FEATURE_HIGHLIGHT,
  classifyFeatureHighlights,
} from './visual';

// 構造変更・時間変更・表示制御変更後の再解決。
export {
  type NextTargetPreference,
  reresolveAfterStructureChange,
  type ExistenceAtTime,
  revalidateForTime,
  revalidateForTimeMove,
  revalidateAfterEdit,
  revalidateForDisplay,
} from './reresolve';
