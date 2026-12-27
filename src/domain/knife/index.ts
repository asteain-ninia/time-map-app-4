// U26 — knife tool (分割) public barrel. Pure domain layer (技術方針 2.13):
// the cut-line value, the分割可能検証 + 2 分割実行 geometry (delegating face boolean
// ops to U06), the継承先選択 + 編集案組み立て for U13, the interaction state machine,
// and the日本語ガイド文. Render / UI consume these; the dependency direction stays
// inward to domain (no render/ui/shell imports here).

export {
  KNIFE_LINE_KIND,
  type KnifeLineKind,
  type KnifeLine,
  createOpenKnifeLine,
  createClosedKnifeLine,
  isKnifeLineEmpty,
  MIN_POINTS_TO_CLOSE,
  MIN_POINTS_TO_CUT,
  shouldCloseOnCircleClick,
  withoutLastPoint,
  withAppendedPoint,
} from './knife-line';

export {
  SPLIT_REJECT,
  type SplitRejectKind,
  SPLIT_REJECT_MESSAGE,
  MIN_POLYGON_VERTICES,
  type SplitSide,
  type EdgeCutPoint,
  SPLIT_CHECK_STATUS,
  type SplitCheckResult,
  type SplitResult,
  checkSplittable,
  executeSplit,
  confirmedArea,
  smallerSide,
  largestPieceIndex,
  smallestPieceIndex,
  pieceAreasKm2,
  splitsIntoManyPieces,
  sideAreaKm2,
} from './split-geometry';
export { cutsBreakNeighbour } from './neighbour-cuts';

export {
  INITIAL_PLACES,
  ISLAND_PLACE,
  type IslandPlace,
  type IslandPlaces,
  type SplitOutline,
  type SplitOutlines,
  arrangeIslands,
  fixedCutsOnly,
  placeOf,
  placesFor,
  withIslandPlace,
} from './islands';

export { splitRefusalText } from './refusal-text';

export {
  PIECE_DIRECTION,
  type PieceDirection,
  type PieceSummary,
  summarizePieces,
} from './piece-summary';

export {
  INHERITANCE_SIDE,
  type InheritanceSide,
  type InheritanceChoice,
  createInheritanceChoice,
  createInheritanceChoiceAt,
  type SplitEditProposal,
  type SplitSharedEdgeCut,
  type AssembleSplitInput,
  assembleSplitProposal,
  inheritorFeature,
  toEditProposal,
} from './proposal';

export {
  KNIFE_PHASE,
  type InactiveState,
  type SelectingTargetState,
  type DrawingCutState,
  type ChoosingInheritorState,
  type EnteringPropertiesState,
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

export { KNIFE_GUIDE, knifeGuideText } from './messages';
