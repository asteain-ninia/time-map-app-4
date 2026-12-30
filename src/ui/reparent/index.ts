// U28 — 所属変更 (reparent / affiliation-change) UI barrel (FR-46〜FR-49 / FR-94).
//
// The React interaction layer for the reparent flow: the `useReparentTool` hook that
// wires the pure U28 domain logic (allowedParentCandidates / isLegalNewParent 検証 /
// buildAffiliationProposal / 編集案組み立て) to the store + the U13 process trigger, and
// the ReparentToolController that consumes it — the消費する ui コンシューマ the
// integration lens flagged as missing (教訓 5.7). Import direction ui → domain / render
// (allowed).

export {
  type ResolveReservedIds,
  type StartAffiliationProcess,
} from './useReparentTool';

export {
  REPARENT_CHOICE,
  type ReparentChoice,
} from './ReparentOptionsDialog';

export {
  ReparentToolController,
  type ReparentDrawSink,
} from './ReparentToolController';
