// U26 — knife tool (分割) public barrel. Pure domain layer (技術方針 2.13):
// the cut-line value, the分割可能検証 + 2 分割実行 geometry (delegating face boolean
// ops to U06), the継承先選択 + 編集案組み立て for U13, the interaction state machine,
// and the日本語ガイド文. Render / UI consume these; the dependency direction stays
// inward to domain (no render/ui/shell imports here).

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
  executeSplit,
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
