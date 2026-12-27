// 末端→集約遷移の世界シーム整列テスト (audit root cause A の横展開).
//
// unionChildAreas は獲得下位領域それぞれの派生面積を U06 union で合成し、その結果が
// 「元形状 − 下位領域の和」(直轄領差分) の被演算子になる。子は resolveFeatureArea →
// resolveLeafShape の RAW representative 座標由来なので、シームをまたいで隣接する 2 子
// (+179 付近 と −179 付近) は representative 空間で ~360° 離れて格納され得る。整列せず
// union に渡すと、隙間なくタイルしている子同士が逆回り ~358° で散らばり、childUnion が
// 元形状を覆い切らず偽の直轄領を生む / 遷移が誤拒否される。共有ヘルパ alignMultiPolygon /
// referenceLonForMultiPolygon (drill / 集約 union / unwrapShape と同一の単一真実源) で
// 共通 world-turn へ揃えてから演算することを固定する。アプリが通る入口（所属変更の編集案）から確かめる。

import { describe, expect, it } from 'vitest';

import { parentExisting } from '../affiliation/decision';
import { buildAffiliationProposalForTargets, type AffiliationProposal } from '../affiliation/proposal';
import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature, isDirectDomainLeaf, type Feature, type LeafFeature } from '../feature';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type VertexStore } from '../vertex';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { createIdGeneratorState } from '../id-generator';

const COLOR: ColorInfo = createColorInfo(true, '#112233', '#445566', '#778899');
const NOW = () => 1000;

let vSeq = 0;
function vid(): VertexId {
  vSeq += 1;
  return asVertexId(`sv-${vSeq}`);
}

/** Leaf from an explicit coordinate ring (controls seam placement). */
function leafFromRing(
  id: string,
  coords: readonly WorldCoordinate[],
): { leaf: LeafFeature; vertices: ReturnType<typeof createVertex>[] } {
  const vs = coords.map((c) => createVertex(vid(), c));
  const ring = createTerritoryRing(asRingId(`r-${id}`), vs.map((v) => v.id));
  const leaf = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 100),
    COLOR,
    createShape([ring]),
  );
  return { leaf, vertices: vs };
}

function storeOf(...groups: ReturnType<typeof createVertex>[][]): VertexStore {
  return createVertexStore(groups.flat());
}

/** `childIds` を末端地物 P の下へ移す所属変更の編集案（確定の前の検査まで通ったもの）。 */
function affiliate(
  features: readonly Feature[],
  vertices: VertexStore,
  childIds: readonly string[],
): AffiliationProposal {
  const r = buildAffiliationProposalForTargets(
    features,
    childIds.map(asFeatureId),
    parentExisting(asFeatureId('P')),
    { idState: createIdGeneratorState(), now: NOW, vertexStore: vertices },
  );
  if (r.status !== 'proposal') throw new Error(`編集案にならない: ${JSON.stringify(r)}`);
  return r.proposal;
}

describe('末端→集約遷移 — 世界シーム整列 (root cause A 横展開)', () => {
  it('シームをまたぐ親を、隙間なくタイルする 2 子で埋めると直轄領なしで確定する', () => {
    // 親 P: 連続フレーム [170,190]×[0,10] を 1 リングで (representative 折り畳み)。
    const parent = leafFromRing('P', [
      createCoordinate(170, 0),
      createCoordinate(-170, 0), // 連続 190
      createCoordinate(-170, 10),
      createCoordinate(170, 10),
    ]);
    // 子 C1: [170,180]×[0,10] (東端), 子 C2: [-180,-170]×[0,10] (西端, 連続 180..190)。
    // 2 子は連続フレームで 180==-180 を共有辺に隙間なく親全体をタイルする。
    const c1 = leafFromRing(
      'C1',
      [
        createCoordinate(170, 0),
        createCoordinate(180, 0),
        createCoordinate(180, 10),
        createCoordinate(170, 10),
      ],
    );
    const c2 = leafFromRing(
      'C2',
      [
        createCoordinate(-180, 0),
        createCoordinate(-170, 0),
        createCoordinate(-170, 10),
        createCoordinate(-180, 10),
      ],
    );
    const features: Feature[] = [parent.leaf, c1.leaf, c2.leaf];
    const vertices = storeOf(parent.vertices, c1.vertices, c2.vertices);

    const proposal = affiliate(features, vertices, ['C1', 'C2']);

    // 子の和が親全体を覆うとき、直轄領（差分）は空になる。整列がないと childUnion が散らばり、
    // 差分に残渣が出て偽の直轄領が生まれたり、遷移が誤って拒否されたりする。
    expect(proposal.nextFeatures.filter(isDirectDomainLeaf)).toEqual([]);
    expect(proposal.createdIds).toEqual([]);
    // 下位領域は獲得 2 子のみ。
    const promoted = proposal.nextFeatures.find((f) => f.id === asFeatureId('P'));
    expect(promoted?.kind).toBe('aggregate');
    expect(directChildIds(buildForest(proposal.nextFeatures), asFeatureId('P'))).toEqual([
      asFeatureId('C1'),
      asFeatureId('C2'),
    ]);
  });

  it('親の頂点列がシーム西側から始まり子が東フレームに整列しても直轄領を誤生成しない', () => {
    // 親 P: 連続フレーム [170,190]×[0,10] だが、頂点列を WEST (−170) から開始している（per-ring
    // 独立の unwrap は先頭頂点を基準にするため、親は ~−190..−170、子の和は +170..+190 の
    // 範囲になる。その結果、差分処理が両者を別の turn として扱い、偽の直轄領を生む — Codex finding
    // 2）。
    const parent = leafFromRing('P', [
      createCoordinate(-170, 0), // 先頭が西側
      createCoordinate(-170, 10),
      createCoordinate(170, 10),
      createCoordinate(170, 0),
    ]);
    const c1 = leafFromRing(
      'C1',
      [
        createCoordinate(170, 0),
        createCoordinate(180, 0),
        createCoordinate(180, 10),
        createCoordinate(170, 10),
      ],
    );
    const c2 = leafFromRing(
      'C2',
      [
        createCoordinate(-180, 0),
        createCoordinate(-170, 0),
        createCoordinate(-170, 10),
        createCoordinate(-180, 10),
      ],
    );
    const features: Feature[] = [parent.leaf, c1.leaf, c2.leaf];
    const vertices = storeOf(parent.vertices, c1.vertices, c2.vertices);

    const proposal = affiliate(features, vertices, ['C1', 'C2']);
    // 親 = 子の和 ⇒ 差分は空 ⇒ 直轄領なし。整列前は偽の直轄領が出ていた。
    expect(proposal.nextFeatures.filter(isDirectDomainLeaf)).toEqual([]);
    expect(proposal.createdIds).toEqual([]);
  });
});

import { buildDirectDomainForLeaf } from './promote';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { netLonLatArea } from './subtract-across-seam';
import { alignMultiPolygon } from '../geo/index';
it('B260: 直轄領の計算でも斜めの境の下位領域を足す順で記録が変わらない', () => {
  const parent = leafFromRing('P', [[170,-10],[-150,-10],[-150,30],[170,30]].map(([x,y])=>createCoordinate(x!,y!)));
  const input = [
    [[175.39512699004263,0.06350707216188312],[-174.3709709958639,-1.5122245866805315],[-172.58632221794687,16.938127766828984],[177.17977576795965,18.5138594256714]],
    [[-177.74332884233445,-3.6239672815427184],[-159.75802698009647,-1.0805667894892395],[-161.6777315440122,12.082886139396578],[-179.66303340625018,9.5394856473431]],
    [[178.52510030847043,-0.45945771178230643],[-170.1979923795443,1.4402399277314544],[-170.44477939303033,15.808636324014515],[178.2783132949844,13.908938684500754]],
  ];
  const children=input.map((coords,i)=>leafFromRing(`child-${String(i)}`,coords.map(([x,y])=>createCoordinate(x!,y!))));
  const forest=buildForest([parent.leaf,...children.map(c=>c.leaf)]);
  const store=storeOf(parent.vertices,...children.map(c=>c.vertices));
  const calculate=(indices:readonly number[])=>{
    let n=0;
    const x=buildDirectDomainForLeaf(parent.leaf,forest,indices.map(i=>children[i]!.leaf.id),store,{
      nextFeatureId:()=>asFeatureId('dd'),nextRingId:()=>asRingId(`dd-r${String(n++)}`),nextVertexId:()=>asVertexId(`dd-v${String(n++)}`),
    });
    if(x.kind!=='domain')throw new Error(x.kind);
    const area=resolveLeafShape(x.directDomain.shape,createVertexStore([...store.byId.values(),...x.newVertices]))!;
    expect(netLonLatArea(alignMultiPolygon(area))).toBeGreaterThan(1000);
    return area.flat(2).map(c=>`${c.lon},${c.lat}`).sort();
  };
  const result=calculate([0,1,2]);
  for(const indices of [[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]) expect(calculate(indices)).toEqual(result);
});
