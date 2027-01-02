// 直轄領の生成、すべての年の作り替え、辺の途中に乗る頂点の検出のエントリーポイント。

export {
  type DirectDomainMintPorts,
  type DirectDomainForLeafResult,
  buildDirectDomainForLeaf,
} from './promote';

export { materializeDirectDomainOverTime } from './materialize-over-time';

export {
  findMidEdgeContact,
  stageMayComeFromMidEdge,
} from './mid-edge-contact';
