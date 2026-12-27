// U29 — 末端→集約遷移 と 直轄領自動生成 (FR-35 / FR-36 / FR-37 / FR-39) の public barrel。純粋ドメインロジック
// (domain 層, 技術方針 2.13): 末端→集約遷移 (同一性保持・属性引き継ぎ・形状破棄), 直轄領の差分算出 (U06 委譲) と
// 複数領土リング (飛び地) 生成, 既定名称「<元名> 直轄領」+ダイアログ上書き合成, 年ごとの直轄領の作り替え。確定前検証
// (U08) は、これらを使う所属変更の編集案 (`affiliation/proposal.ts`) が行う。下位領域がない年の集約地物は、参照側で
// 存在しないものとして扱う (`hierarchy/existence.ts`)。Electron/React/Canvas 非依存。

export {
  DIRECT_DOMAIN_NAME_SUFFIX,
  defaultDirectDomainName,
  directDomainName,
  type DirectDomainIdPorts,
  type BuiltDirectDomainShape,
  buildDirectDomainShape,
} from './direct-domain';

export {
  type DirectDomainMintPorts,
  type DirectDomainForLeafResult,
  buildDirectDomainForLeaf,
} from './promote';

export {
  type DirectDomainOverTimeFailure,
  type MaterializeOverTimeOptions,
  type MaterializeOverTimeResult,
  materializeDirectDomainOverTime,
  tryMaterializeDirectDomainOverTime,
} from './materialize-over-time';

export {
  type MidEdgeContact,
  findMidEdgeContact,
  midEdgeIndexOnRing,
  stageMayComeFromMidEdge,
} from './mid-edge-contact';
