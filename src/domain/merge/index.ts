// U30 — 合体 (結合) 機能の public barrel。純粋ドメインロジック (domain 層, 技術方針
// 2.13): 種別ごとの統合処理 (末端のみ / 集約のみ / 混在)、結合後の上位領域・プロパティ
// 決定の候補集合と適用、開始前・確定前の同一事前条件検証、不可分の単一アンドゥ単位
// コマンド、確定後の整合性維持 (U13) への編集案供給、共有頂点継続 (U11) の素材供給。
// Electron/React/Canvas に非依存。

export { validateMergePreconditions } from './precondition';

export {
  PARENT_DECISION,
  type ParentDecision,
  parentExisting,
  parentNone,
  parentCreateWithTerminal,
  CREATE_TERMINAL,
  PROPERTY_DECISION,
  type PropertyDecision,
  propertyInherit,
  propertyNew,
} from './decision';

export {
  type MergeCandidate,
  type MergeParentCandidate,
  allowedMergeParentCandidates,
  propertyInheritCandidates,
} from './candidates';

export {
  MERGE_STATUS,
  type MergeProposal,
  type MergeRejected,
  buildMergeProposal,
  mergeGainingParentId,
  toMergeEditProposal,
} from './proposal';

export { mergeRejectMessage } from './messages';

export { createNeighbourBorders, type NeighbourBorders } from './neighbour-borders';
