// 描画層の公開口。

// カメラと表示領域の値型、およびズーム値の制限関数。
export {
  type Camera,
  type Viewport,
  type ZoomRange,
  DEFAULT_ZOOM_RANGE,
  WORLD_LON_SPAN_DEG,
  clampLat,
} from './camera';

// 純粋な VTransform。描画方式に依存せず、どの描画バックエンドからも再利用できる。
export {
  type ScreenPoint,
  worldToScreen,
  screenToWorld,
  initialCamera,
  zoomStepAtCursor,
  wrapTurnsForLonSpan,
} from './vtransform';

export {
  type WorldBounds,
  cameraForBounds,
  cameraForFit,
} from './fit';

// 描画方式に依存しない描画契約と、描画バッチおよび当たり判定の型。
export { type DrawPrimitive } from './map-renderer';

// 既定の Canvas 2D 実装。R1 に基づいて差し替え可能な具象実装である。
export { Canvas2DMapRenderer } from './canvas2d-renderer';

export {
  type EvaluatedFeature,
  type BuildOptions,
  DEFAULT_SCREEN_SIZES,
  DEFAULT_LABEL_THRESHOLDS,
  selectVisibleFeatures,
  buildFeaturePrimitives,
} from './feature-layer';

export {
  type DisplayControlInput,
  buildDisplayAreas,
} from './display-pipeline';
