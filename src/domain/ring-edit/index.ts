// 穴・飛び地の追加と削除の公開窓口。

export {
  RING_ADD_MODE,
  type RingAddMode,
  isPointInSolidFill,
  ringEncloses,
} from './auto-mode';

export {
  MIN_RING_VERTICES,
  type RingAddDraft,
  type RingVertexShare,
  type RingPreviewSnap,
  startDraft,
  resetDraft,
  placeFirstVertex,
  placeVertex,
  updatePreview,
  vertexReuse,
  drawnRing,
  placedRing,
  drawnToward,
  pressFirst,
  besideFirst,
  clearPreview,
  setGridSnap,
  UNDO_RESULT,
  undoVertex,
  canConfirm,
  readRingCircling,
  circleRing,
  canFlipRingSide,
  flipRingSide,
} from './draft';

export {
  type RingIdPorts,
  RING_COMMAND_STATUS,
  RING_REJECT,
  type RingRejectKind,
  type RingCommandResult,
  validateCandidate,
  ringPlacementAt,
  addEnclave,
  addRing,
  RING_DELETE_OUTCOME,
  type RingDeleteOutcome,
  deleteHoleRing,
  deleteTerritoryRing,
  deleteOuterSea,
  outerCoastlines,
  parentDepthOf,
} from './commands';

export { type DraftEdge, type RingDraftBreak, addDraftedRing, ringDraftBreak } from './live-check';

export {
  snapshotForLeaf,
  snapshotForDeletedFeature,
  confirmRingEdit,
} from './confirm';
