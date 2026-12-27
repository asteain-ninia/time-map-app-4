// 描画層の公開バレル（U17）。
//
// 地図の描画層をまとめる。描画方式に依存しない `MapRenderer` の契約（技術方針 2.4 / R1）、
// 世界座標と画面座標を相互変換する純粋な VTransform（FR-05 / 07 / 08 / 11 / 17）、
// カメラと表示領域の値型（カメラ状態の実体は U16 で管理する）、および既定の Canvas 2D 実装を
// 提供する。UI や状態管理などの呼び出し側は、Canvas 2D の具象型を直接参照せず、
// インターフェースと純粋な変換関数のみに依存する（受け入れ基準 5）。
//
// インポート方向は描画層からドメイン層への一方向のみであり、lint で強制している。

// カメラと表示領域の値型、およびズーム値の制限関数。
export {
  type Camera,
  type Viewport,
  type ZoomRange,
  DEFAULT_ZOOM_RANGE,
  WORLD_LON_SPAN_DEG,
  WORLD_LAT_SPAN_DEG,
  WORLD_LAT_MIN_DEG,
  WORLD_LAT_MAX_DEG,
  clampZoom,
  clampLat,
} from './camera';

// 純粋な VTransform。描画方式に依存せず、どの描画バックエンドからも再利用できる。
export {
  type ScreenPoint,
  type WorldPoint,
  worldToScreen,
  screenToWorld,
  fitWorldZoom,
  initialCamera,
  zoomAtCursor,
  zoomStepAtCursor,
  wrapTurnsForViewport,
  wrapTurnsForLonSpan,
  representativeCenterLon,
} from './vtransform';

// 任意の世界座標の外接矩形にカメラを合わせる関数（HB5-3 錨起点の視点合わせ）。
// 純粋関数であり、選択中の地物の範囲を収める新しい U16 のカメラを提案する。
// 保存は U16 が writeCamera で行う。
export {
  type WorldBounds,
  type FitOptions,
  DEFAULT_FIT_PADDING_RATIO,
  cameraForBounds,
  cameraForFit,
} from './fit';

// 描画方式に依存しない描画契約と、描画バッチおよび当たり判定の型。
export {
  type MapRenderer,
  type RenderBatch,
  type DrawPrimitive,
  type PointPrimitive,
  type LinePrimitive,
  type PolygonPrimitive,
  type PolygonShapePrimitive,
  type GridLinePrimitive,
  type HandlePrimitive,
  type HandleRing,
  type LabelPrimitive,
  type PlacedNamePrimitive,
  type BaseMapPrimitive,
  type HitTestResult,
} from './map-renderer';

// 既定の Canvas 2D 実装。R1 に基づいて差し替え可能な具象実装である。
export { Canvas2DMapRenderer, type CanvasSurface } from './canvas2d-renderer';

// U18: 経緯線とベースマップの描画バッチ生成（FR-03 / FR-06 / FR-07 / FR-13 / FR-17）。
// 純粋関数であり、U18 のドメイン側のグリッドモデルとカメラ・表示領域から、`MapRenderer` 用の宣言
// 的な描画要素を生成する。ここでは Canvas API を使用しない。
export {
  type GridStyle,
  DEFAULT_GRID_STYLE,
  withOpacity,
  buildBaseMapPrimitive,
  viewportLonSpan,
  buildGridPrimitives,
} from './grid-layer';

// U19: 地物描画。点情報・線情報・面情報、穴の透過、飛び地の独立描画、集約地物の派生形状、ラベル、
// LOD、表示領域でのクリッピングを扱う。純粋関数であり、評価済み状態とカメラ・表示領域から宣言的な
// 描画要素を生成する（FR-17 / FR-21 / FR-71 / FR-86、NFR 5.1 / 5.2）。
// ここでは Canvas API を使用しない。
export {
  type ScreenSizes,
  type LabelThresholds,
  type FeatureStyle,
  type EvaluatedPoint,
  type EvaluatedLine,
  type EvaluatedArea,
  type EvaluatedFeature,
  type BuildOptions,
  type LodLevel,
  DEFAULT_SCREEN_SIZES,
  DEFAULT_LABEL_THRESHOLDS,
  LOD_LEVEL,
  viewportWorldRect,
  worldRectsIntersect,
  worldRectIntersectsViewWrapped,
  inflateViewRect,
  pointRect,
  pointsRect,
  shapeRect,
  featureIntersectsViewport,
  clipViewRect,
  selectVisibleFeatures,
  lodLevelForZoom,
  lodToleranceDeg,
  simplifyRing,
  pointLabelVisible,
  lineLabelVisible,
  ringOccupancy,
  areaRingLabelVisible,
  ringCentroid,
  buildFeaturePrimitives,
  buildFeaturePrimitivesWithVisible,
} from './feature-layer';
export type { FeaturePrimitivesResult } from './feature-layer';

// 面情報の名前を、土地の形に合わせて置く計算（FR-17 / FR-86）。計算は描画の合間に少しずつ進める。
export { NamePlanner, type NamePlannerOptions, type NameRequest } from './name-planner';
export { NAME_LAYOUT, placeName, type NamePlacement, type PlacedName } from './name-placement';

// U34 から U19 への描画境界ブリッジ。U34 が U08 で解決した集約地物や実形状
// （`ResolvedDisplayShape.shape`）をそのまま U19 の `EvaluatedArea.shape` に渡す。
// これにより、U19 が塗りつぶし・当たり判定・ラベル表示に使う形状は U34 が解決した形状と完全に
// 一致する（受け入れ基準 5、教訓 5.29 / 5.1 / 5.33）。依存方向は描画層からドメイン層である。
export {
  type DisplayPresentation,
  type PresentationFor,
  toEvaluatedArea,
  toEvaluatedAreas,
} from './display-bridge';

// U34 の表示パイプライン。ストアの表示制御入力（全体の階層深度 N / 個別の表示フォーカス M）を U19
// の `EvaluatedArea[]` 描画バッチへ変換し、スライダー操作から描画指示の再生成までを一貫して行う
// （FR-42 / FR-43、教訓 5.5 / 5.29）。
export {
  type DisplayControlInput,
  resolveDisplayControl,
  buildDisplayAreas,
} from './display-pipeline';

// U19: 単一の rAF による再描画のスロットリング（FR-71 / FR-110、受け入れ基準 5）。
export {
  type FrameSchedulerOptions,
  type ScheduleFrame,
  type CancelFrame,
  FrameScheduler,
  clampFps,
} from './frame-scheduler';

// U19: 合成データを用いた FPS および処理コストの計測ハーネス（NFR 5.1 / 5.2、受け入れ基準 5）。
export {
  type FrameMeasurement,
  type BenchmarkReport,
  generateSyntheticFeatures,
  measureFrame,
  runBenchmark,
} from './feature-benchmark';

// U23: 追加セッション中の仮表示描画。FR-78 の仮表示、面情報のクロージング線の半透明表示、
// FR-17 の画面上の一定サイズ表示に対応する。純粋関数であり、U23 のドメイン状態から、
// 確定済みの地物とは区別した宣言的な仮表示の描画要素を生成する。ここでは Canvas API を使用しない。
export {
  type AddStyle,
  DEFAULT_ADD_STYLE,
  buildAddPrimitives,
} from './add-batch';

// U24 から描画層への編集ハンドル描画（FR-87 / FR-17、HB3-9）。
// 純粋関数であり、ドメイン層の `computeHandles` が出力する世界座標から、選択中の地物に対する画面
// 固定サイズの `HandlePrimitive` を生成する。編集モードかつアクティブ地物があるときだけ合成される。
// Canvas API は使用しない。
export {
  type EditHandleStyle,
  type VertexRingStyle,
  type HandleHighlightInput,
  DEFAULT_EDIT_HANDLE_STYLE,
  buildEditHandlePrimitives,
} from './edit-handles-layer';

// U26: 分割ツールの仮表示描画。FR-90 の薄いオーバーレイと対象面の強調、FR-78 の分断線の仮表示、
// FR-92 と FR-17 のズームに依存しない固定円に対応する。純粋関数であり、分割ツールのセッション状態、
// 呼び出し側が解決した対象形状、およびズーム値から宣言的な描画要素を生成する。
// ここでは Canvas API を使用しない。
export {
  type KnifeStyle,
  type KnifeBatchInput,
  DEFAULT_KNIFE_STYLE,
  buildKnifePrimitives,
} from './knife-batch';
