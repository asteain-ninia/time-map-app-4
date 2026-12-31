// 追加ツールの公開窓口。

export {
  ADD_TOOL_KIND,
  type AddToolKind,
  minVerticesFor,
  chosenParentOf,
  parentSelectableFor,
  autoColorDefaultAppliesFor,
  type ParentSelection,
  PARENT_UNSET,
  PARENT_TOP_LEVEL,
  parentSelection,
  placedVertex,
  type AddSession,
  type PreviewSnap,
  startSession,
  resetSession,
  placeVertex,
  terminalAroundAll,
  updatePreview,
  clearPreview,
  UNDO_RESULT,
  undoVertex,
  setGridSnap,
  setParentSelection,
  revalidateParent,
  canConfirm,
} from './session';

export {
  canCircleWorld,
  drawnToward,
  drawnVertices,
  placedVertices,
  besideFirst,
  pressFirst,
  readCircling,
  circleWorld,
  flipLandSide,
  readPoleSpan,
  writtenVertices,
  firstPointWithin,
} from './circling-draft';

export {
  type ShapeDraft,
  draftLookupCoordinates,
  isClosedTool,
  SHAPE_REJECT,
  type ShapeRejection,
  CONFIRM_STATUS,
  confirmShape,
} from './shape-draft';

export {
  type ProximityCandidate,
  SNAP_SOURCE,
  resolveSnap,
} from './snap';

export {
  type ParentCandidate,
  parentCandidates,
} from './parent-candidates';

export {
  type AddSnapshot,
  type AddProposal,
  type AddIdPorts,
  assembleAddProposal,
  joinedFaceShape,
} from './proposal';
