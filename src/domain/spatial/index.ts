// 空間索引と、末端地物の重なり検出の公開インターフェース。`rbush` を読み込むのは `./rtree`
// だけにする。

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
