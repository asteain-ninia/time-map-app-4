// U24 public barrel — the edit-tool foundation (FR-87 / FR-88 / FR-89 / FR-28 /
// FR-31). Pure `domain` operation-layer logic: handle model, edge-slide collision,
// screen-space snap, the press→move→release drag session, feature-edit ops, move
// helpers, and the confirm-time edit flow that drives U13. Upper layers (render /
// ui wiring) import from here; the actual hit-test / pointer routing / highlight
// rendering lives in those layers and depends on these pure functions (依存方向は
// domain へ内向き固定, 技術方針 2.13 / 5.4).

export {
  type BoundaryEdge,
  type CandidateTerminal,
  type ParentContainment,
  type SlideBoundary,
  type SlideResult,
  type MovingVertexConstraint,
  constrainSlide,
  constrainSetSlide,
  setDeltaAdmitsSnap,
} from './slide';

export { rigidMoveDelta } from './rigid-delta';

export {
  type WorldToScreen,
  type SnapCandidate,
  type SnapDecision,
  decideSnap,
  snapRadiusPx,
} from './snap';

export {
  EDIT_TOOL,
  type EditTool,
  type DragTarget,
  type DragSession,
  beginDrag,
  updateDrag,
  movingVertexIds,
  discardDrag,
} from './drag-session';

export {
  deleteVertices,
  ringIdForVertexInFeature,
} from './edit-ops';

export {
  featureVertexIds,
  moveDraggedVertexSet,
  type AggregateMovePlan,
} from './move';

export {
  type FeatureSnapshot,
  RELEASE_OUTCOME,
  type ReleaseOutcome,
  EDIT_REFUSAL,
  type EditRefusalKind,
  type MovingRing,
  type ReleaseProcess,
  confirmRelease,
  prepareRelease,
  runReleaseProcess,
  buildSnapshot,
} from './edit-flow';
