// 性質テスト: 後の錨で頂点が動く履歴があっても、分ける・結ぶで同じ id の体が同じ年に食い違わない
// （B136 の直しへの GPT の審査の指摘。合成の形の単体テストは `apply-proposal.neighbour-anchors.test.ts`）。
//
// A=(0,0)-(10,10) と、右の辺 s1–s2 を共有する B=(10,0)-(20,10)。後の年 L に、4 角と共有辺の端の
// うち無作為に選んだ頂点を同じ id のまま動かす（共有頂点は A・B の両方で同じだけ動かす）。T 年
// （0 < T < L）に A を縦に分けるか、A と B を結ぶ。どの年でも座標のばらつき（VertexCoordinateDivergence）
// が無く、後の年の錨は元の値のまま、新しい持ち主の形は分けた・結んだときのまま。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature, type Feature, type LeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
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
import { INCONSISTENCY, checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { createVertexReuseCheck } from '../vertex-reuse';
import { applyMergeProposal, applySplitProposal } from './apply-proposal';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);

const A_IDS = ['a0', 's1', 's2', 'a3'] as const;
const B_IDS = ['s1', 'b1', 'b2', 's2'] as const;
const BASE: Record<string, [number, number]> = {
  a0: [0, 0],
  s1: [10, 0],
  s2: [10, 10],
  a3: [0, 10],
  b1: [20, 0],
  b2: [20, 10],
};

const leaf = (id: string, ids: readonly string[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
  );

function history(
  id: string,
  anchors: readonly (readonly [number, readonly Feature[], readonly Vertex[]])[],
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, features, vertices], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(year)}`),
            createAnchorSnapshot(features, createVertexStore(vertices)),
          ),
          timePointYear(year),
          i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
        ),
      ),
      CAL,
    ),
  };
}

const project = (histories: FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
});

/** 動かす頂点の集合と移動量から、年 `L` の体を作る（動かす頂点は右上へ +dx,+dy）。 */
function movedBodies(ids: readonly string[], moved: ReadonlySet<string>, dx: number, dy: number): Vertex[] {
  return ids.map((id) => {
    const [lon, lat] = BASE[id]!;
    return moved.has(id)
      ? createVertex(asVertexId(id), c(lon + dx, lat + dy))
      : createVertex(asVertexId(id), c(lon, lat));
  });
}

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

function divergenceCount(root: DomainProject): number {
  return checkConsistency(root, CAL).inconsistencies.filter(
    (x) => x.kind === INCONSISTENCY.VertexCoordinateDivergence,
  ).length;
}

/** 地物 `id` の `year` 年の座標の並び（その履歴の頂点表で解決）。 */
function coordsAt(root: DomainProject, id: string, year: number): string {
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
    if (f?.kind !== 'leaf') continue;
    return f.shape.rings[0]!.vertexIds
      .map((vid) => {
        const body = getVertex(r.entry.anchor.snapshot.vertices, vid)!;
        return `${String(body.coordinate.lon)},${String(body.coordinate.lat)}`;
      })
      .join(';');
  }
  return '';
}

const movedArb = fc.uniqueArray(fc.constantFrom('a0', 's1', 's2', 'a3', 'b1', 'b2'), { minLength: 1, maxLength: 6 });
const shiftArb = fc.record({ dx: fc.integer({ min: 1, max: 40 }), dy: fc.integer({ min: -5, max: 5 }) });
const timesArb = fc.record({ t: fc.integer({ min: 100, max: 900 }), l: fc.integer({ min: 1000, max: 2000 }) });

function world(moved: ReadonlySet<string>, dx: number, dy: number, l: number): DomainProject {
  const a = leaf('A', A_IDS);
  const b = leaf('B', B_IDS);
  return project([
    history('A', [
      [0, [a], movedBodies(A_IDS, new Set(), 0, 0)],
      [l, [a], movedBodies(A_IDS, moved, dx, dy)],
    ]),
    history('B', [
      [0, [b], movedBodies(B_IDS, new Set(), 0, 0)],
      [l, [b], movedBodies(B_IDS, moved, dx, dy)],
    ]),
  ]);
}

describe('後の錨で頂点が動いても、分ける・結ぶで同じ id の体が食い違わない（性質）', () => {
  it('分ける: どの年にもばらつきが無く、後の錨と新しい片の形はそのまま', () => {
    fc.assert(
      fc.property(movedArb, shiftArb, timesArb, fc.integer({ min: 2, max: 8 }), (movedList, { dx, dy }, { t, l }, cutX) => {
        const moved = new Set(movedList);
        const root = world(moved, dx, dy, l);
        const w = at(root, t);
        const a = w.features.find((f) => f.id === asFeatureId('A'));
        if (a?.kind !== 'leaf') throw new Error('A が居ない');
        const store = createVertexStore(w.vertices);
        const result = executeSplit(a, store, createOpenKnifeLine([c(cutX, -1), c(cutX, 11)]));
        if (result === undefined) return; // 分けられない線は対象外
        const proposal = assembleSplitProposal({
          target: a,
          store: store.byId,
          result,
          choice: createInheritanceChoiceAt(largestPieceIndex(result)),
          nonInherited: { attributes: createBasicAttributes('片', t, 3000), color: COLOR },
          ids: freshIdPorts(),
          reusable: createVertexReuseCheck(root.histories, timePointYear(t), CAL),
        });
        const after = applySplitProposal(root, toEditProposal(proposal, timePointYear(t)), CAL);
        expect(divergenceCount(after)).toBe(0);
        // 後の錨は元の値のまま。
        expect(coordsAt(after, 'A', l)).toBe(coordsAt(root, 'A', l));
        expect(coordsAt(after, 'B', l)).toBe(coordsAt(root, 'B', l));
        // 新しい片の形は分けたときのまま（後の年でも同じ座標）。
        const piece = String(proposal.newFeature.id);
        expect(coordsAt(after, piece, l + 1)).toBe(coordsAt(after, piece, t));
      }),
      { numRuns: 60 },
    );
  });

  it('結ぶ: どの年にもばらつきが無く、後の錨と結んだ国の形はそのまま', () => {
    fc.assert(
      fc.property(movedArb, shiftArb, timesArb, (movedList, { dx, dy }, { t, l }) => {
        const moved = new Set(movedList);
        const root = world(moved, dx, dy, l);
        const w = at(root, t);
        const built = buildMergeProposal({
          features: w.features,
          vertices: createVertexStore(w.vertices),
          targetIds: [asFeatureId('A'), asFeatureId('B')],
          atTime: t,
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('結', 0, 3000), color: COLOR }),
          ids: makeIdPorts(),
          reusable: createVertexReuseCheck(root.histories, timePointYear(t), CAL),
        });
        if (built.status !== MERGE_STATUS.Proposal) throw new Error('結べない');
        const after = applyMergeProposal(root, toMergeEditProposal(built.proposal, timePointYear(t)), CAL);
        expect(divergenceCount(after)).toBe(0);
        expect(coordsAt(after, 'A', l)).toBe(coordsAt(root, 'A', l));
        expect(coordsAt(after, 'B', l)).toBe(coordsAt(root, 'B', l));
        const result = String(built.proposal.resultFeatureId);
        expect(coordsAt(after, result, l + 1)).toBe(coordsAt(after, result, t));
      }),
      { numRuns: 60 },
    );
  });
});
