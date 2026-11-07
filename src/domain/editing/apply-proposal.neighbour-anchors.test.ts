// B136: 分ける・結ぶで、形（座標の並び）の変わらない隣の地物に錨を増やさない。
//
// 以前は分割・結合が元の地物の頂点を全部新しい id に作り直し、その頂点を共有する隣の地物を
// 新しい id へ付け替えるために隣の履歴へ錨を立てていた（座標は同じで id だけ違う錨）。隣を子に
// 持つ集約地物の履歴にも同じ錨が立った。座標の変わらない頂点は元の id と体をそのまま使う
// （穴あけと同じ作法）ので、付け替えが無く、隣の履歴は同じ値のまま。切り口が隣の共有辺の途中に
// できる場合だけは、隣の辺へ切り口の点を入れる（FR-95）ので、その隣には錨が立つ。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import {
  assembleSplitProposal,
  createInheritanceChoiceAt,
  toEditProposal,
} from '../knife/proposal';
import { executeSplit, largestPieceIndex } from '../knife/split-geometry';
import { parentNone, propertyNew } from '../merge/decision';
import { makeIdPorts } from '../merge/fixtures';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { applyMergeProposal, applySplitProposal } from './apply-proposal';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), c(lon, lat));

const leaf = (id: string, ids: readonly string[], parentId?: FeatureId): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
    parentId === undefined ? {} : { parentId },
  );

/** 0 年に 1 本の錨を持つ履歴（錨の中身は複数の地物でもよい）。 */
function history(id: string, features: readonly Feature[], vertices: readonly Vertex[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      [
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-0`), createAnchorSnapshot(features, createVertexStore(vertices))),
          timePointYear(0),
          null,
        ),
      ],
      CAL,
    ),
  };
}

const project = (histories: FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
});

function historyOf(root: DomainProject, id: string): FeatureHistory {
  const h = root.histories.find((x) => x.featureId === asFeatureId(id));
  if (h === undefined) throw new Error(`${id} の履歴が無い`);
  return h;
}

/** その年に効いている地物と頂点表（確定の口が読むのと同じ断面）。 */
function at(root: DomainProject, year: number): { features: Feature[]; vertices: Vertex[] } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vertices.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return { features, vertices };
}

/** 地物 `id` が `year` 年に引く頂点 id（領土の輪の順）。 */
function ringIdsAt(root: DomainProject, id: string, year: number): string[] {
  const f = at(root, year).features.find((x) => x.id === asFeatureId(id));
  if (f?.kind !== 'leaf') throw new Error(`${id} は ${String(year)} 年に末端として居ない`);
  return f.shape.rings[0]!.vertexIds.map((x) => String(x));
}

function splitAt(root: DomainProject, targetId: string, year: number, line: readonly WorldCoordinate[]) {
  const world = at(root, year);
  const feature = world.features.find((f) => f.id === asFeatureId(targetId));
  if (feature?.kind !== 'leaf') throw new Error(`${targetId} が居ない`);
  const store = createVertexStore(world.vertices);
  const result = executeSplit(feature, store, createOpenKnifeLine([...line]));
  if (result === undefined) throw new Error('分けられない線');
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(largestPieceIndex(result)),
    nonInherited: { attributes: createBasicAttributes('新しい片', year, 3000), color: COLOR },
    ids: freshIdPorts(),
  });
  return { proposal, after: applySplitProposal(root, toEditProposal(proposal, timePointYear(year)), CAL) };
}

function mergeAt(root: DomainProject, targetIds: readonly string[], year: number) {
  const world = at(root, year);
  const built = buildMergeProposal({
    features: world.features,
    vertices: createVertexStore(world.vertices),
    targetIds: targetIds.map((x) => asFeatureId(x)),
    atTime: year,
    parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: createBasicAttributes('結んだ国', 0, 3000), color: COLOR }),
    ids: makeIdPorts(),
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(built).slice(0, 200));
  return {
    proposal: built.proposal,
    after: applyMergeProposal(root, toMergeEditProposal(built.proposal, timePointYear(year)), CAL),
  };
}

// A=(0,0)-(10,10)。右の辺 s1(10,0)–s2(10,10) を B と、上の辺 a3(0,10)–s2(10,10) を C と共有する。
const A_V = [v('a0', 0, 0), v('s1', 10, 0), v('s2', 10, 10), v('a3', 0, 10)];
const B_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 10), v('s2', 10, 10)];
const C_V = [v('a3', 0, 10), v('s2', 10, 10), v('c2', 10, 20), v('c3', 0, 20)];
const A = leaf('A', ['a0', 's1', 's2', 'a3']);
const B = leaf('B', ['s1', 'b1', 'b2', 's2']);
const C = leaf('C', ['a3', 's2', 'c2', 'c3']);

describe('分ける — 形の変わらない隣には錨を増やさない（B136）', () => {
  // 左下の角を落とす斜めの線 y = 2 − x。左の辺と下の辺（どちらも共有していない）だけを切る。
  const CORNER_CUT = [c(-1, 3), c(3, -1)] as const;

  it('共有辺に触れない線で分けると、隣の履歴は同じ値のままで、共有頂点の id も変わらない', () => {
    const root = project([history('A', [A], A_V), history('B', [B], B_V), history('C', [C], C_V)]);
    const { proposal, after } = splitAt(root, 'A', 1500, CORNER_CUT);
    // 付け替えが無い（座標の変わらない頂点は元の id のまま）。
    expect(proposal.vertexRemap.size).toBe(0);
    // 隣の履歴は触られない（錨が増えない。同じ値）。
    expect(historyOf(after, 'B')).toBe(historyOf(root, 'B'));
    expect(historyOf(after, 'C')).toBe(historyOf(root, 'C'));
    // 分けた片は元の共有頂点を元の id で引く（隣との共有が続く）。
    const pieceIds = at(after, 1500)
      .features.filter((f) => f.kind === 'leaf' && f.id !== asFeatureId('B') && f.id !== asFeatureId('C'))
      .flatMap((f) => (f.kind === 'leaf' ? f.shape.rings[0]!.vertexIds.map((x) => String(x)) : []));
    for (const id of ['a0', 's1', 's2', 'a3']) expect(pieceIds).toContain(id);
    expect(ringIdsAt(after, 'B', 1500)).toEqual(['s1', 'b1', 'b2', 's2']);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });

  it('共有辺の途中を切る線では、切られた辺を持つ隣だけに錨が立ち、ほかの隣は同じ値のまま', () => {
    const root = project([history('A', [A], A_V), history('B', [B], B_V), history('C', [C], C_V)]);
    const { proposal, after } = splitAt(root, 'A', 1500, [c(-1, 5), c(11, 5)]);
    expect(proposal.vertexRemap.size).toBe(0);
    // B の右の辺 s1–s2 は (10,5) で切られるので、B には切り口の点が入る（錨 1 本）。
    const bEntries = historyOf(after, 'B').series.entries;
    expect(bEntries.map((e) => e.start.year)).toEqual([0, 1500]);
    expect(ringIdsAt(after, 'B', 1500).length).toBe(5);
    expect(ringIdsAt(after, 'B', 0)).toEqual(['s1', 'b1', 'b2', 's2']);
    // C の上の辺は切られないので同じ値のまま。
    expect(historyOf(after, 'C')).toBe(historyOf(root, 'C'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });

  it('隣を子に持つ集約地物の履歴（錨の中身に子が入る）も同じ値のまま', () => {
    // G は B を子に持ち、G の錨の中身は [G, B]。
    const gId = asFeatureId('G');
    const bChild = leaf('B', ['s1', 'b1', 'b2', 's2'], gId);
    const g = createAggregateFeature(gId, createBasicAttributes('G国', 0, 3000), COLOR, [bChild.id]);
    const root = project([history('A', [A], A_V), history('G', [g, bChild], B_V)]);
    const { after } = splitAt(root, 'A', 1500, CORNER_CUT);
    expect(historyOf(after, 'G')).toBe(historyOf(root, 'G'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });
});

describe('結ぶ — 形の変わらない隣には錨を増やさない（B136）', () => {
  // B' は A の右の辺の下半分だけに接する (10,0)-(20,5)。結んだ形の角 s2(10,10)・a3(0,10) は
  // 残るので、C との共有頂点は座標が変わらない。
  const B2_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 5), v('b3', 10, 5)];
  const B2 = leaf('B', ['s1', 'b1', 'b2', 'b3']);

  it('結んだ形の境目に残る共有頂点は元の id のままで、隣の履歴は同じ値のまま', () => {
    const root = project([history('A', [A], A_V), history('B', [B2], B2_V), history('C', [C], C_V)]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 1500);
    expect(proposal.vertexRemap.size).toBe(0);
    expect(historyOf(after, 'C')).toBe(historyOf(root, 'C'));
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 1500);
    expect(resultIds).toContain('s2');
    expect(resultIds).toContain('a3');
    expect(ringIdsAt(after, 'C', 1500)).toEqual(['a3', 's2', 'c2', 'c3']);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });

  it('隣を子に持つ集約地物の履歴も同じ値のまま', () => {
    const gId = asFeatureId('G');
    const cChild = leaf('C', ['a3', 's2', 'c2', 'c3'], gId);
    const g = createAggregateFeature(gId, createBasicAttributes('G国', 0, 3000), COLOR, [cChild.id]);
    const root = project([history('A', [A], A_V), history('B', [B2], B2_V), history('G', [g, cChild], C_V)]);
    const { after } = mergeAt(root, ['A', 'B'], 1500);
    expect(historyOf(after, 'G')).toBe(historyOf(root, 'G'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });
});
