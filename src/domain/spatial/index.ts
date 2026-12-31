// 空間の索引と、末端地物の重なりの検出の公開窓口。`rbush` を読み込むのは `./rtree` だけにする。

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
