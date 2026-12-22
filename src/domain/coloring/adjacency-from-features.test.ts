// U33 adjacency-from-features tests (FR-101): the neighbour graph handed to the
// four-color assignment is derived by SHARED-VERTEX co-citation, scoped to a
// single hierarchy layer (同一階層). These fix the contract that:
//   - two leaves are adjacent IFF a VertexId is cited by both of their rings,
//   - only leaves are nodes (point / line / aggregate are excluded),
//   - a leaf's own two rings citing one vertex is NOT a self-edge,
//   - cross-layer co-citation (aggregate child vs top-level leaf, FR-37 直轄領)
//     does NOT create an edge, and
//   - a split's uncut neighbour stays adjacent to the bordering piece, which
//     hinges on the split leaving neighbour and piece citing the SAME border ids.

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  referencedVertexIds,
  type Feature,
  type LeafFeature,
} from '../feature';
import {
  B191_ABSENT_YEAR,
  B191_CHILD,
  B191_NEIGHBOUR,
  B191_RETURNED_YEAR,
  b191Root,
} from '../hierarchy/fixtures-b191';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { createShape, createTerritoryRing, type Ring } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries } from '../anchor-series';
import { applySplitProposal } from '../editing/apply-carve-proposal';
import { freshIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../knife/proposal';
import { executeSplit } from '../knife/split-geometry';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import type { DomainProject } from '../persistence/index';
import { asAnchorId } from '../ids';
import { createVertexReuseCheck } from '../vertex-reuse';

import { neighborsOf } from './adjacency';
import { buildAdjacencyFromLeaves } from './adjacency-from-features';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

/** A single-ring leaf citing `vids`, optionally parented (its hierarchy layer). */
function leaf(id: string, vids: string[], parentId?: string): LeafFeature {
  const ring = createTerritoryRing(asRingId(`r-${id}`), vids.map((v) => asVertexId(v)));
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 0),
    color,
    createShape([ring]),
    parentId !== undefined ? { parentId: asFeatureId(parentId) } : {},
  );
}

/** A multi-ring leaf (rings cited in order) for the self-edge case. */
function multiRingLeaf(id: string, rings: string[][]): LeafFeature {
  const built: Ring[] = rings.map((vids, i) =>
    createTerritoryRing(asRingId(`r-${id}-${i}`), vids.map((v) => asVertexId(v))),
  );
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 0),
    color,
    createShape(built),
  );
}

function fid(id: string): FeatureId {
  return asFeatureId(id);
}

/** 層の検査で子が指す集約地物 G（同じ年に居る上位領域）。 */
const aggregateG = createAggregateFeature(fid('G'), createBasicAttributes('G', 0, 0), color, [fid('CHILD'), fid('S1'), fid('S2')]);

/** Undirected neighbour test over the built graph. */
function adjacent(features: readonly Feature[], a: string, b: string): boolean {
  const g = buildAdjacencyFromLeaves(features);
  return neighborsOf(g, fid(a)).includes(fid(b));
}

describe('buildAdjacencyFromLeaves — shared-vertex co-citation (FR-101)', () => {
  it('joins two leaves that cite a shared VertexId', () => {
    const a = leaf('A', ['a1', 's1', 's2', 'a4']);
    const b = leaf('B', ['s1', 'b2', 'b3', 's2']); // s1, s2 shared with A
    const g = buildAdjacencyFromLeaves([a, b]);
    expect(g.nodes).toEqual([fid('A'), fid('B')]);
    expect(neighborsOf(g, fid('A'))).toEqual([fid('B')]);
    expect(neighborsOf(g, fid('B'))).toEqual([fid('A')]);
  });

  it('leaves no edge when no VertexId is shared', () => {
    const a = leaf('A', ['a1', 'a2', 'a3', 'a4']);
    const b = leaf('B', ['b1', 'b2', 'b3', 'b4']);
    const g = buildAdjacencyFromLeaves([a, b]);
    expect(neighborsOf(g, fid('A'))).toEqual([]);
    expect(neighborsOf(g, fid('B'))).toEqual([]);
  });

  it('makes a tri-point (3 leaves sharing ONE vertex) a complete graph', () => {
    // A three-country corner: one vertex `t` cited by A, B and C.
    const a = leaf('A', ['a1', 'a2', 't']);
    const b = leaf('B', ['b1', 't', 'b3']);
    const c = leaf('C', ['t', 'c2', 'c3']);
    const g = buildAdjacencyFromLeaves([a, b, c]);
    expect(neighborsOf(g, fid('A'))).toEqual([fid('B'), fid('C')]);
    expect(neighborsOf(g, fid('B'))).toEqual([fid('A'), fid('C')]);
    expect(neighborsOf(g, fid('C'))).toEqual([fid('A'), fid('B')]);
  });

  it('excludes point / line / aggregate features from the node set', () => {
    const l = leaf('L', ['s1', 's2', 'l3']);
    const point = createPointFeature(
      fid('P'),
      createBasicAttributes('P', 0, 0),
      color,
      asVertexId('s1'), // same coordinate id as a leaf ring vertex
    );
    const line = createLineFeature(
      fid('N'),
      createBasicAttributes('N', 0, 0),
      color,
      [asVertexId('s1'), asVertexId('s2')], // cites the leaf's vertices
    );
    const agg = createAggregateFeature(
      fid('G'),
      createBasicAttributes('G', 0, 0),
      color,
      [fid('L')],
    );
    const g = buildAdjacencyFromLeaves([l, point, line, agg]);
    // Only the leaf is a node; the point/line sharing its vertices raise no edge.
    expect(g.nodes).toEqual([fid('L')]);
    expect(neighborsOf(g, fid('L'))).toEqual([]);
  });

  it('does not create a self-edge when one leaf cites a vertex in two of its rings', () => {
    const solo = multiRingLeaf('A', [
      ['a1', 'a2', 'shared'],
      ['shared', 'a4', 'a5'],
    ]);
    const g = buildAdjacencyFromLeaves([solo]);
    expect(g.nodes).toEqual([fid('A')]);
    expect(neighborsOf(g, fid('A'))).toEqual([]);
  });
});

describe('buildAdjacencyFromLeaves — same-layer (同一階層) scoping (FR-101 / FR-37)', () => {
  it('does NOT join an aggregate child leaf and a top-level leaf that share a vertex', () => {
    // FR-37 直轄領: an aggregate G owns a shape-bearing child leaf `child`; a
    // top-level leaf `top` shares a boundary vertex with it. Different layers →
    // no edge, so the cross-layer co-citation never constrains the colorer.
    const top = leaf('TOP', ['t1', 'x', 't3']); // top-level (no parent)
    const child = leaf('CHILD', ['x', 'c2', 'c3'], 'G'); // child of aggregate G
    // G 自身も同じ年に居る（居なければ CHILD はその年は最上位と読む。B191）。
    expect(adjacent([top, child, aggregateG], 'TOP', 'CHILD')).toBe(false);
  });

  it('joins two sibling child leaves of the same aggregate that share a vertex', () => {
    const s1 = leaf('S1', ['p', 'q', 's1a'], 'G');
    const s2 = leaf('S2', ['p', 'q', 's2a'], 'G'); // same parent G, shares p,q
    expect(adjacent([s1, s2, aggregateG], 'S1', 'S2')).toBe(true);
  });
});

// B191: 上位領域がその年に存在しないとき、その下位領域は最上位の層に入る（読む側で最上位と読む）。
describe('buildAdjacencyFromLeaves — その年に存在しない上位領域（B191）', () => {
  const slice = (year: number) => effectiveStateAt(b191Root(), timePointYear(year), getCalendar('gregorian'));
  const edgeCD = (year: number): boolean => {
    const { features } = slice(year);
    return neighborsOf(buildAdjacencyFromLeaves(features), B191_CHILD).includes(B191_NEIGHBOUR);
  };

  it('上位領域が存在しない年は、下位領域と隣の最上位の面が同じ層で隣り合う', () => {
    expect(edgeCD(B191_ABSENT_YEAR)).toBe(true);
  });

  it('上位領域が戻った年は、下位領域は上位領域の層に戻り、最上位の面と隣り合わない', () => {
    expect(edgeCD(B191_RETURNED_YEAR)).toBe(false);
  });
});

// --- split A|B|C: non-cut neighbour adjacency through the real split ----------
//
// A|B|C in a row: A shares its right border (p1,p2) with B's left; B shares its
// right border (q1,q2) with C's left. Splitting B down the middle mints a cut
// seam (s1,s2) shared by the two pieces, while each piece KEEPS the original
// border ids on its uncut side. The neighbour A must stay adjacent to the piece
// bordering it (B1), and C to B2 — never to the far piece.

function borderLeaf(id: string, left: [string, string], right: [string, string]): LeafFeature {
  // A quad citing its left pair (top,bottom) then its right pair (top,bottom).
  return leaf(id, [left[0], right[0], right[1], left[1]]);
}

describe('buildAdjacencyFromLeaves — split A|B|C non-cut neighbour (critique MED #5)', () => {
  it('detects A-B and B-C before the split, and A-B1 / B1-B2 / B2-C after', () => {
    const A = borderLeaf('A', ['aL1', 'aL2'], ['p1', 'p2']);
    const B = borderLeaf('B', ['p1', 'p2'], ['q1', 'q2']);
    const C = borderLeaf('C', ['q1', 'q2'], ['cR1', 'cR2']);
    const before = [A, B, C];
    expect(adjacent(before, 'A', 'B')).toBe(true);
    expect(adjacent(before, 'B', 'C')).toBe(true);
    expect(adjacent(before, 'A', 'C')).toBe(false);

    // Split B into B1 (keeps p1,p2 on its left) | B2 (keeps q1,q2 on its right),
    // sharing a fresh cut seam s1,s2. A and C are untouched (keep their ids).
    const B1 = borderLeaf('B1', ['p1', 'p2'], ['s1', 's2']);
    const B2 = borderLeaf('B2', ['s1', 's2'], ['q1', 'q2']);
    const after = [A, B1, B2, C];
    expect(adjacent(after, 'A', 'B1')).toBe(true); // uncut neighbour still detected
    expect(adjacent(after, 'B1', 'B2')).toBe(true); // the two pieces
    expect(adjacent(after, 'B2', 'C')).toBe(true); // uncut neighbour still detected
    expect(adjacent(after, 'A', 'B2')).toBe(false); // never the far piece
    expect(adjacent(after, 'B1', 'C')).toBe(false);
  });

  // reuse=true: B also has a record at 2000, so the split may NOT reuse B's border vertices for the
  // pieces (`createVertexReuseCheck`, as the screen does) — they are re-minted and the neighbours'
  // citations must follow through the remap. reuse=false: the pieces keep the original ids.
  it.each([false, true])('the real split (applySplitProposal) leaves the uncut neighbours adjacent to the bordering pieces (reuse check: %s)', (reuse) => {
    // A|B|C as real records at year 1000; B is split down x = 15 through the app's split path.
    const calendar = getCalendar('gregorian');
    const T = timePointYear(1000);
    const LATER = timePointYear(2000);
    const corners: Record<string, readonly [number, number]> = {
      aL1: [0, 10], aL2: [0, 0], p1: [10, 10], p2: [10, 0], q1: [20, 10], q2: [20, 0], cR1: [30, 10], cR2: [30, 0],
    };
    const A = borderLeaf('A', ['aL1', 'aL2'], ['p1', 'p2']);
    const B = borderLeaf('B', ['p1', 'p2'], ['q1', 'q2']);
    const C = borderLeaf('C', ['q1', 'q2'], ['cR1', 'cR2']);
    const history = (f: LeafFeature) => {
      const vertices = referencedVertexIds(f).map((id) => {
        const [lon, lat] = corners[id as unknown as string]!;
        return createVertex(id, { lon, lat });
      });
      const anchorAt = (at: typeof T, tag: string) =>
        createAnchorEntry(createAnchor(asAnchorId(`a-${f.id}-${tag}`), createAnchorSnapshot([f], createVertexStore(vertices))), at);
      const entries = reuse && f.id === fid('B') ? [anchorAt(T, 'early'), anchorAt(LATER, 'later')] : [anchorAt(T, 'early')];
      return { featureId: f.id, series: normalizeSeries(entries, calendar) };
    };
    const root: DomainProject = { histories: [A, B, C].map(history), settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };

    const before = effectiveStateAt(root, T, calendar);
    const target = before.features.find((f) => f.id === fid('B'));
    if (target?.kind !== 'leaf') throw new Error('B は末端');
    const result = executeSplit(target, before.store, createOpenKnifeLine([{ lon: 15, lat: 20 }, { lon: 15, lat: -10 }]));
    if (result === undefined) throw new Error('分けられない線');
    const proposal = assembleSplitProposal({
      target,
      store: before.store.byId,
      result,
      choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: createBasicAttributes('B2', 0, 0), color },
      ids: freshIdPorts(),
      ...(reuse ? { reusable: createVertexReuseCheck(root.histories, T, calendar) } : {}),
    });
    // With the reuse check the shared border p1/p2 (and q1/q2) is re-minted, so the remap is not empty.
    expect(proposal.vertexRemap.size > 0).toBe(reuse);
    const after = effectiveStateAt(applySplitProposal(root, toEditProposal(proposal, T), calendar), T, calendar);

    const leaves = after.features.filter((f) => f.kind === 'leaf');
    expect(leaves).toHaveLength(4);
    const graph = buildAdjacencyFromLeaves(after.features);
    const pieces = leaves.filter((f) => f.id !== fid('A') && f.id !== fid('C')).map((f) => f.id);
    const westPiece = pieces.filter((id) => neighborsOf(graph, fid('A')).includes(id));
    const eastPiece = pieces.filter((id) => neighborsOf(graph, fid('C')).includes(id));
    // Each uncut neighbour borders exactly one piece, and they are different pieces.
    expect(westPiece).toHaveLength(1);
    expect(eastPiece).toHaveLength(1);
    expect(westPiece[0]).not.toBe(eastPiece[0]);
    // The two pieces border each other along the cut.
    expect(neighborsOf(graph, westPiece[0]!)).toContain(eastPiece[0]);
  });
});

import { adjacencyBeforeFromDelta } from './adjacency-from-features';

function deltaEquals(before: readonly Feature[], after: readonly Feature[]): boolean {
  const current = buildAdjacencyFromLeaves(after);
  const previous = adjacencyBeforeFromDelta(before, after, current);
  return previous !== null && previous.signature === current.signature;
}

describe('B177: 前後で末端地物の集合が等しいときの差分', () => {
  it('1本の共有頂点を外しても別の共有頂点が残るなら同じ隣り合い', () => {
    const a = leaf('A', ['one','two','a']);
    const b = leaf('B', ['one','two','b']);
    expect(deltaEquals([a,b],[a,leaf('B',['one','new','b'])])).toBe(true);
    expect(deltaEquals([a,b],[a,leaf('B',['fresh','new','b'])])).toBe(false);
  });
  it('地物自身が同じ参照でも、上位領域の不在・再出現により隣り合いが変わる', () => {
    const a = leaf('A',['x','a1','a2'],'G');
    const b = leaf('B',['x','b1','b2']);
    expect(deltaEquals([a,b],[a,b,aggregateG])).toBe(false);
    expect(deltaEquals([a,b,aggregateG],[a,b])).toBe(false);
    expect(deltaEquals([a,b],[b,a])).toBe(true);
  });
  it('同じ頂点を複数リングから引用しても、同じ隣り合いを二重に数えない', () => {
    const a = multiRingLeaf('A',[['x','a','b'],['x','c','d']]);
    const b = leaf('B',['x','j','k']);
    const c = leaf('C',['c','p','q']);
    expect(deltaEquals([a,b,c],[multiRingLeaf('A',[['x','a','b'],['n','c','d']]),b,c])).toBe(true);
    expect(deltaEquals([a,b,c],[multiRingLeaf('A',[['n','a','b'],['n','c','d']]),b,c])).toBe(false);
  });
  it('同じリング ID や結合した鍵を含む不整合な入力は従来の構築と同じ', () => {
    const a=leaf('A:part',['x','a','b']);
    const b=leaf('A',['x','m','n']);
    const a1={...a,shape:createShape([createTerritoryRing(asRingId('tail'),[asVertexId('x'),asVertexId('a'),asVertexId('b')])])};
    const b1={...b,shape:createShape([createTerritoryRing(asRingId('part:tail'),[asVertexId('z'),asVertexId('m'),asVertexId('n')])])};
    for(const [first,second] of [[[a1,b1],[b1,a1]],[[a1,a1,b1],[b1,a1]],[[a1,b1],[a1,b1]]] as const){
      expect(deltaEquals(first,second)).toBe(buildAdjacencyFromLeaves(first).signature===buildAdjacencyFromLeaves(second).signature);
    }
  });
  it('固定乱数の1,000組で従来の全グラフの比較と一致する', () => {
    let state=8185;
    const rnd=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
    const make=(id:string)=>leaf(id,Array.from({length:3+Math.floor(rnd()*7)},()=>`v${String(Math.floor(rnd()*22))}`),[undefined,'G','H'][Math.floor(rnd()*3)]);
    const aggH=createAggregateFeature(fid('H'),createBasicAttributes('H',0,0),color,[]);
    for(let run=0;run<1000;run++){
      const base=Array.from({length:5+Math.floor(rnd()*25)},(_,i)=>make(`f${String(i)}`));
      const changed=base.map(f=>rnd()<0.35?make(String(f.id)):f);
      const a:Feature[]=[...base,...(rnd()<0.5?[aggregateG]:[]),...(rnd()<0.5?[aggH]:[])];
      const b:Feature[]=[...changed,...(rnd()<0.5?[aggregateG]:[]),...(rnd()<0.5?[aggH]:[])];
      if(rnd()<0.5)b.reverse();
      const expected=buildAdjacencyFromLeaves(a).signature===buildAdjacencyFromLeaves(b).signature;
      expect(deltaEquals(a,b),`case ${String(run)}`).toBe(expected);
      expect(deltaEquals(b,a),`reverse case ${String(run)}`).toBe(expected);
    }
  });
});
