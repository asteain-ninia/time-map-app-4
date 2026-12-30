// 編集ツールの土台の公開口。画面側はここから読み込む。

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
