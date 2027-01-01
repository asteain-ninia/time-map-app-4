// ナイフツール（分割）の公開窓口。

export {
  KNIFE_LINE_KIND,
  type KnifeLine,
  createOpenKnifeLine,
  createClosedKnifeLine,
  MIN_POINTS_TO_CUT,
  shouldCloseOnCircleClick,
} from './knife-line';

export {
  SPLIT_REJECT,
  type SplitSide,
  SPLIT_CHECK_STATUS,
  type SplitResult,
  checkSplittable,
  prepareSplit,
  confirmedArea,
  largestPieceIndex,
  defaultInheritorIndex,
  smallestPieceIndex,
  pieceAreasKm2,
  splitsIntoManyPieces,
  sideAreaKm2,
} from './split-geometry';
export { cutsBreakNeighbour } from './neighbour-cuts';

export {
  INITIAL_PLACES,
  ISLAND_ARRANGEMENT_PROBLEM,
  islandArrangementProblem,
  ISLAND_PLACE,
  type IslandPlace,
  arrangeIslands,
  fixedCutsOnly,
  placeOf,
  placesFor,
} from './islands';

export { splitRefusalText } from './refusal-text';
export { inheritedSplit, inheritedPreview } from './split-inheritance';

export {
  PIECE_DIRECTION,
  type PieceDirection,
  summarizePieces,
} from './piece-summary';

export {
  createInheritanceChoiceAt,
  type SplitEditProposal,
  assembleSplitProposal,
  toEditProposal,
} from './proposal';

export {
  KNIFE_PHASE,
  type KnifeState,
  idle,
  startKnife,
  cancelKnife,
  selectTarget,
  placeCutPoint,
  circleCutLine,
  undoLastCutPoint,
  clickInsideCircle,
  confirmCut,
  selectInheritor,
  placeIsland,
  showIsland,
  confirmInheritor,
  backToDrawing,
  isOverlayVisible,
  isFixedCircleVisible,
} from './session';

export { knifeGuideText } from './messages';
