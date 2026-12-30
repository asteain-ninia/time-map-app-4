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

// 任意の世界座標の外接矩形にカメラを合わせる関数（HB5-3 錨起点の視点合わせ）。
// 純粋関数であり、選択中の地物の範囲を収める新しい U16 のカメラを提案する。
// 保存は U16 が writeCamera で行う。
export {
  type WorldBounds,
  cameraForBounds,
  cameraForFit,
} from './fit';

// 描画方式に依存しない描画契約と、描画バッチおよび当たり判定の型。
export { type DrawPrimitive } from './map-renderer';

// 既定の Canvas 2D 実装。R1 に基づいて差し替え可能な具象実装である。
export { Canvas2DMapRenderer } from './canvas2d-renderer';

// U19: 地物描画。点情報・線情報・面情報、穴の透過、飛び地の独立描画、集約地物の派生形状、ラベル、
// LOD、表示領域でのクリッピングを扱う。純粋関数であり、評価済み状態とカメラ・表示領域から宣言的な
// 描画要素を生成する（FR-17 / FR-21 / FR-71 / FR-86、NFR 5.1 / 5.2）。
// ここでは Canvas API を使用しない。
export {
  type EvaluatedFeature,
  type BuildOptions,
  DEFAULT_SCREEN_SIZES,
  DEFAULT_LABEL_THRESHOLDS,
  selectVisibleFeatures,
  buildFeaturePrimitives,
} from './feature-layer';

// U34 の表示パイプライン。ストアの表示制御入力（全体の階層深度 N / 個別の表示フォーカス M）を U19
// の `EvaluatedArea[]` 描画バッチへ変換し、スライダー操作から描画指示の再生成までを一貫して行う
// （FR-42 / FR-43、教訓 5.5 / 5.29）。
export {
  type DisplayControlInput,
  buildDisplayAreas,
} from './display-pipeline';
