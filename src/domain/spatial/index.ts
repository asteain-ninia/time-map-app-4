// U10 の公開用バレルである。RBush をラップした空間インデックスと、末端地物の組に対する排他検出
// （FR-26 / FR-27、NFR 5.1 / 5.2）を提供する。RBush への依存は ./rtree の内部だけに閉じ込める。
// 上位の処理はここか各ファイルからインポートし、`rbush` を直接参照しない。
// これは仕様書 §実装方針 / 層境界に基づく。

export { type BBox } from './bbox';

export {
  type TerminalShape,
  type OverlapPair,
  type OverlapRecall,
  createOverlapRecall,
  detectTerminalOverlaps,
  detectTerminalOverlapSteps,
  type OverlapProgress,
  seamContinuousShape,
} from './overlap';

export {
  extractTerminalShapes,
  extractTerminalShapesSince,
  createTerminalShapeCache,
  terminalShapeOf,
  worldTerminal,
  type TerminalShapeCache,
} from './terminals';
