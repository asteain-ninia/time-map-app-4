
import { describe, expect, it } from 'vitest';

import { applyEditProposal } from './apply-proposal';
import { findHistoryIn } from './containing-history';
import { applyAddProposal } from './apply-add-proposal';
import { applyDrillProposal, applySplitProposal } from './apply-carve-proposal';
import { applyMergeProposal } from './apply-merge-proposal';
import { deriveAnchorId } from '../anchor-id';
import { createEditProposal } from '../consistency/types';
import { MERGE_STATUS, toMergeEditProposal } from '../merge/proposal';
import { parentNone, propertyNew } from '../merge/decision';
import { makeIdPorts } from '../merge/fixtures';
import { eachInOwnSeries } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createBasicAttributes } from '../attributes';
import { createColorInfo } from '../attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  withLeafShape,
  type Feature,
  type LeafFeature,
} from '../feature';
import type { FeatureSnapshot } from './edit-flow';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, setVertex, withVertexCoordinate } from '../vertex';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { changeStart, createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { checkConsistency, INCONSISTENCY } from '../persistence/consistency';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { validateSeries } from '../anchor-series';
import type { AddSnapshot } from '../add/proposal';
import type { SplitEditProposal } from '../knife/proposal';
import type { DrillEditProposal } from '../drill/proposal';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { mergeOnScreen } from '../../test-support/screen-proposals';
import { emptyProject } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

function squareLeaf(
  idRaw: string,
  vRaw: readonly string[],
  lons: readonly number[],
  lats: readonly number[] = [],
): {
  feature: LeafFeature;
  vertices: ReturnType<typeof createVertex>[];
} {
  const vertices = vRaw.map((v, i) => createVertex(asVertexId(v), { lon: lons[i] ?? 0, lat: lats[i] ?? 0 }));
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes('F', 0, 0),
    color,
    createShape([ring]),
  );
  return { feature, vertices };
}

describe('applyAddProposal', () => {
  it('appends a new FeatureHistory with a single anchor at the proposal time', () => {
    const root = emptyProject();
    const { feature, vertices } = squareLeaf('f-1', ['v-1', 'v-2', 'v-3'], [0, 1, 2]);
    const snapshot: AddSnapshot = {
      feature,
      vertices,
      sharedCandidateIds: new Map(),
    };
    const proposal = createEditProposal(feature.id, timePointYear(1000), snapshot);

    const next = applyAddProposal(root, proposal);

    expect(next).not.toBe(root);
    expect(root.histories).toHaveLength(0);
    expect(next.histories).toHaveLength(1);
    const history = next.histories[0] as FeatureHistory;
    expect(history.featureId).toBe(feature.id);
    expect(history.series.entries).toHaveLength(1);
    const entry = history.series.entries[0]!;
    expect(entry.start).toEqual(timePointYear(1000));
    expect(entry.end).toBeNull();
    expect(entry.anchor.snapshot.features[0]).toBe(feature);
    expect(entry.anchor.snapshot.vertices.byId.size).toBe(3);
    expect(validateSeries(history.series, calendar).ok).toBe(true);
  });

  it('preserves other histories and is idempotent on re-application', () => {
    const root = emptyProject();
    const a = squareLeaf('f-a', ['va-1', 'va-2', 'va-3'], [0, 1, 2]);
    const b = squareLeaf('f-b', ['vb-1', 'vb-2', 'vb-3'], [5, 6, 7]);
    const pa = createEditProposal(a.feature.id, timePointYear(100), {
      feature: a.feature,
      vertices: a.vertices,
      sharedCandidateIds: new Map(),
    } satisfies AddSnapshot);
    const pb = createEditProposal(b.feature.id, timePointYear(200), {
      feature: b.feature,
      vertices: b.vertices,
      sharedCandidateIds: new Map(),
    } satisfies AddSnapshot);

    const afterA = applyAddProposal(root, pa);
    const afterB = applyAddProposal(afterA, pb);
    expect(afterB.histories).toHaveLength(2);

    const afterAgain = applyAddProposal(afterB, pa);
    expect(afterAgain.histories).toHaveLength(2);
    expect(afterAgain.histories.filter((h) => h.featureId === a.feature.id)).toHaveLength(1);
  });

  it('derives a stable anchor id from feature id + time', () => {
    const id1 = deriveAnchorId(asFeatureId('f-1'), timePointYear(1000));
    const id2 = deriveAnchorId(asFeatureId('f-1'), timePointYear(1000));
    const id3 = deriveAnchorId(asFeatureId('f-1'), timePointYear(1001));
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
  });
});

describe('applySplitProposal', () => {
  it('updates the inheritor shape and creates the non-inherited new feature', () => {
    const inheritor = squareLeaf('f-inh', ['vi-1', 'vi-2', 'vi-3'], [0, 1, 2]);
    const seeded = applyAddProposal(emptyProject(), {
      featureId: inheritor.feature.id,
      anchorTime: timePointYear(0),
      snapshot: {
        feature: inheritor.feature,
        vertices: inheritor.vertices,
        sharedCandidateIds: new Map(),
      },
    });

    const newSide = squareLeaf('f-new', ['vn-1', 'vn-2', 'vn-3'], [10, 11, 12]);
    const newInheritorRing = createTerritoryRing(
      asRingId('r-inh-2'),
      ['vi-1', 'vi-2'].map(asVertexId),
    );
    const newInheritorShape = createShape([newInheritorRing]);
    const splitVertices = [...inheritor.vertices, ...newSide.vertices];
    const snapshot: SplitEditProposal = {
      inheritorFeatureId: inheritor.feature.id,
      inheritorShape: newInheritorShape,
      newFeatures: [newSide.feature],
      vertices: splitVertices,
      vertexRemap: new Map(),
      sharedEdgeCuts: [],
      touchedFeatureIds: [inheritor.feature.id, newSide.feature.id],
    };
    const proposal = createEditProposal(inheritor.feature.id, timePointYear(500), snapshot);

    const next = applySplitProposal(seeded, proposal, calendar);

    expect(next.histories).toHaveLength(2);
    const inhHistory = next.histories.find((h) => h.featureId === inheritor.feature.id)!;
    const newHistory = next.histories.find((h) => h.featureId === newSide.feature.id)!;
    expect(inhHistory).toBeDefined();
    expect(newHistory).toBeDefined();

    expect(validateSeries(inhHistory.series, calendar).ok).toBe(true);
    const at500 = inhHistory.series.entries.find((e) => e.start.year === 500)!;
    expect(at500).toBeDefined();
    const inhFeature = at500.anchor.snapshot.features.find(
      (f) => f.id === inheritor.feature.id,
    )!;
    expect(inhFeature.kind).toBe('leaf');
    if (inhFeature.kind === 'leaf') {
      expect(inhFeature.shape).toBe(newInheritorShape);
    }
    const at0 = inhHistory.series.entries.find((e) => e.start.year === 0)!;
    expect(at0).toBeDefined();

    expect(newHistory.series.entries).toHaveLength(1);
    expect(newHistory.series.entries[0]!.start.year).toBe(500);
    expect(validateSeries(newHistory.series, calendar).ok).toBe(true);
  });

  describe('その年に居ない地物の分割・穴あけ', () => {
    function splitChildSnapshot(): SplitEditProposal {
      const child = squareLeaf('child', ['c0', 'c1', 'c2'], [0, 1, 2]);
      const newSide = squareLeaf('child-new', ['n0', 'n1', 'n2'], [10, 11, 12]);
      return {
        inheritorFeatureId: asFeatureId('child'),
        inheritorShape: createShape([createTerritoryRing(asRingId('r-child-2'), ['c0', 'c1'].map(asVertexId))]),
        newFeatures: [newSide.feature],
        vertices: [...child.vertices, ...newSide.vertices],
        vertexRemap: new Map(),
        sharedEdgeCuts: [],
        touchedFeatureIds: [asFeatureId('child'), newSide.feature.id],
      };
    }

    function drillChildSnapshot(): DrillEditProposal {
      const child = squareLeaf('child', ['c0', 'c1', 'c2'], [0, 1, 2]);
      const hole = squareLeaf('hole', ['h0', 'h1', 'h2'], [0.5, 0.6, 0.7], [0.1, 0.2, 0.1]);
      return {
        originalFeatureId: asFeatureId('child'),
        holedShape: child.feature.shape,
        newFeature: hole.feature,
        vertices: [...child.vertices, ...hole.vertices],
        vertexRemap: new Map(),
        sharedEdgeCuts: [],
      };
    }

    // 確定処理は時刻の検査より前に試しの確定を作るため、その年に存在しない地物の提案でも例外を
    // 投げず、そのまま返す（検査で「その年には居ない」として拒否される）。
    it('分割・穴あけ: その年に居ない地物（自分の歴史が後の年から）なら、何も書かずにそのまま返す', () => {
      const child = squareLeaf('child', ['c0', 'c1', 'c2'], [0, 1, 2]);
      const root: DomainProject = {
        ...emptyProject(),
        histories: [
          {
            featureId: asFeatureId('child'),
            series: { entries: [createAnchorEntry(createAnchor(asAnchorId('child-1000'), createAnchorSnapshot([child.feature], createVertexStore(child.vertices))), timePointYear(1000), null)] },
          },
        ],
      };
      const at = timePointYear(500);
      expect(applySplitProposal(root, createEditProposal(asFeatureId('child'), at, splitChildSnapshot()), calendar)).toBe(root);
      expect(applyDrillProposal(root, createEditProposal(asFeatureId('child'), at, drillChildSnapshot()), calendar)).toBe(root);
      expect(applySplitProposal(emptyProject(), createEditProposal(asFeatureId('child'), at, splitChildSnapshot()), calendar).histories).toEqual([]);
      expect(applyDrillProposal(emptyProject(), createEditProposal(asFeatureId('child'), at, drillChildSnapshot()), calendar).histories).toEqual([]);
    });
  });

  it('transfers 共有頂点継続 to a neighbour history via vertexRemap (FR-95 / regression)', () => {
    // 共有頂点 sv を sv-new に付け替える。隣の地物の参照も同じ分割で付け替えないと境目が裂ける。
    const target = squareLeaf('f-tgt', ['sv', 't1', 't2'], [0, 1, 2]);
    const neighbour = squareLeaf('f-nbr', ['sv', 'b1', 'b2'], [0, -1, -2]);

    let root = applyAddProposal(emptyProject(), {
      featureId: target.feature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: target.feature, vertices: target.vertices, sharedCandidateIds: new Map() },
    });
    root = applyAddProposal(root, {
      featureId: neighbour.feature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: neighbour.feature, vertices: neighbour.vertices, sharedCandidateIds: new Map() },
    });

    const svNew = createVertex(asVertexId('sv-new'), { lon: 0, lat: 0 });
    const newSide = squareLeaf('f-new', ['sv-new', 'n1', 'n2'], [0, 11, 12]);
    const inheritorShape = createShape([
      createTerritoryRing(asRingId('r-tgt-2'), ['sv-new', 't1'].map(asVertexId)),
    ]);
    const snapshot: SplitEditProposal = {
      inheritorFeatureId: target.feature.id,
      inheritorShape,
      newFeatures: [newSide.feature],
      vertices: [svNew, ...newSide.vertices.filter((v) => v.id !== svNew.id)],
      vertexRemap: new Map([[asVertexId('sv'), asVertexId('sv-new')]]),
      sharedEdgeCuts: [],
      touchedFeatureIds: [target.feature.id, newSide.feature.id],
    };
    const proposal = createEditProposal(target.feature.id, timePointYear(500), snapshot);

    const next = applySplitProposal(root, proposal, calendar);

    const nbrHistory = next.histories.find((h) => h.featureId === neighbour.feature.id)!;
    const nbrAt500 = resolveAt(nbrHistory.series, timePointYear(500), calendar);
    expect(nbrAt500.kind).toBe('present');
    if (nbrAt500.kind !== 'present') return;
    const nbrSnapshot = nbrAt500.entry.anchor.snapshot;
    const nbrFeature = nbrSnapshot.features.find((f) => f.id === neighbour.feature.id)!;
    expect(nbrFeature.kind).toBe('leaf');
    if (nbrFeature.kind !== 'leaf') return;
    const nbrIds = nbrFeature.shape.rings[0]!.vertexIds.map((v) => v as string);
    expect(nbrIds).toContain('sv-new');
    expect(nbrIds).not.toContain('sv');
    expect(nbrIds).toContain('b1');
    expect(nbrIds).toContain('b2');
    expect(nbrSnapshot.vertices.byId.has(asVertexId('sv-new'))).toBe(true);
    expect(nbrSnapshot.vertices.byId.has(asVertexId('sv'))).toBe(false);

    // 角は同じ点を持つ全ての錨で付け替えるため、隣に分割年の錨は増えない。
    expect(nbrHistory.series.entries.map((e) => e.start.year)).toEqual([0]);

    const inhHistory = next.histories.find((h) => h.featureId === target.feature.id)!;
    const inhAt500 = resolveAt(inhHistory.series, timePointYear(500), calendar);
    expect(inhAt500.kind).toBe('present');
  });

  it('cuts a neighbour shared edge mid-way via sharedEdgeCuts (FR-95 / regression)', () => {
    // 共有辺 e0-e1 の途中で切れるため、隣の辺にも同じ切り口 cut0 を入れる。面積のある三角形にする。
    // 一直線に並べると相手の3つ目の角が共有辺の途中に乗り、e0 と e1 が続かなくなる。
    const target = squareLeaf('f-tgt', ['e0', 'e1', 't2'], [0, 10, 5], [0, 0, 5]);
    const neighbour = squareLeaf('f-nbr', ['e0', 'e1', 'b2'], [0, 10, 5], [0, 0, -5]);

    let root = applyAddProposal(emptyProject(), {
      featureId: target.feature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: target.feature, vertices: target.vertices, sharedCandidateIds: new Map() },
    });
    root = applyAddProposal(root, {
      featureId: neighbour.feature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: neighbour.feature, vertices: neighbour.vertices, sharedCandidateIds: new Map() },
    });

    const seamCoord = { lon: 5, lat: 0 };
    const cut0 = createVertex(asVertexId('cut0'), seamCoord);
    const newSide = squareLeaf('f-new', ['n0', 'n1', 'n2'], [20, 21, 22]);
    const inheritorShape = createShape([
      createTerritoryRing(asRingId('r-tgt-2'), ['e0', 'cut0', 'e1'].map(asVertexId)),
    ]);
    const snapshot: SplitEditProposal = {
      inheritorFeatureId: target.feature.id,
      inheritorShape,
      newFeatures: [newSide.feature],
      vertices: [cut0, ...newSide.vertices],
      vertexRemap: new Map(),
      sharedEdgeCuts: [
        {
          featureId: target.feature.id,
          ringId: asRingId('r-f-tgt'),
          edgeStartIndex: 0,
          edgeStartVertexId: asVertexId('e0'),
          edgeEndVertexId: asVertexId('e1'),
          cutCoordinate: seamCoord,
        },
      ],
      touchedFeatureIds: [target.feature.id, newSide.feature.id],
    };
    const proposal = createEditProposal(target.feature.id, timePointYear(500), snapshot);

    const next = applySplitProposal(root, proposal, calendar);

    const nbrHistory = next.histories.find((h) => h.featureId === neighbour.feature.id)!;
    const nbrAt500 = resolveAt(nbrHistory.series, timePointYear(500), calendar);
    expect(nbrAt500.kind).toBe('present');
    if (nbrAt500.kind !== 'present') return;
    const nbrSnapshot = nbrAt500.entry.anchor.snapshot;
    const nbrFeature = nbrSnapshot.features.find((f) => f.id === neighbour.feature.id)!;
    expect(nbrFeature.kind).toBe('leaf');
    if (nbrFeature.kind !== 'leaf') return;
    const nbrIds = nbrFeature.shape.rings[0]!.vertexIds.map((v) => v as string);
    const i0 = nbrIds.indexOf('e0');
    const iCut = nbrIds.indexOf('cut0');
    const i1 = nbrIds.indexOf('e1');
    expect(iCut).toBeGreaterThanOrEqual(0);
    expect(iCut).toBe(i0 + 1);
    expect(i1).toBe(iCut + 1);
    expect(nbrSnapshot.vertices.byId.has(asVertexId('cut0'))).toBe(true);

    // 隣に錨は増えず、切り口は0年の錨に入る。
    expect(nbrHistory.series.entries.map((e) => e.start.year)).toEqual([0]);
  });

  it('cuts a neighbour shared edge at MULTIPLE points, all seams transferred in edge order (FR-95 / bughunt regression)', () => {
    // 共有辺 e0-e1 を2点で切る。切り口を1つずつ入れると、1つ目を入れた時点で e0 と e1 が続かなくなり
    // 2つ目が入らないため、辺に沿った順で両方入れる。
    const target = squareLeaf('f-tgt', ['e0', 'e1', 't2'], [0, 10, 5], [0, 0, 5]);
    const neighbour = squareLeaf('f-nbr', ['e0', 'e1', 'b2'], [0, 10, 5], [0, 0, -5]);

    let root = applyAddProposal(emptyProject(), {
      featureId: target.feature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: target.feature, vertices: target.vertices, sharedCandidateIds: new Map() },
    });
    root = applyAddProposal(root, {
      featureId: neighbour.feature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: neighbour.feature, vertices: neighbour.vertices, sharedCandidateIds: new Map() },
    });

    const coord3 = { lon: 3, lat: 0 };
    const coord7 = { lon: 7, lat: 0 };
    const cut3 = createVertex(asVertexId('cut3'), coord3);
    const cut7 = createVertex(asVertexId('cut7'), coord7);
    const newSide = squareLeaf('f-new', ['n0', 'n1', 'n2'], [20, 21, 22]);
    const inheritorShape = createShape([
      createTerritoryRing(asRingId('r-tgt-2'), ['e0', 'cut3', 'cut7', 'e1'].map(asVertexId)),
    ]);
    const snapshot: SplitEditProposal = {
      inheritorFeatureId: target.feature.id,
      inheritorShape,
      newFeatures: [newSide.feature],
      vertices: [cut3, cut7, ...newSide.vertices],
      vertexRemap: new Map(),
      // 逆順に並べる。辺に沿った順への並べ替えを見るため。
      sharedEdgeCuts: [
        {
          featureId: target.feature.id,
          ringId: asRingId('r-f-tgt'),
          edgeStartIndex: 0,
          edgeStartVertexId: asVertexId('e0'),
          edgeEndVertexId: asVertexId('e1'),
          cutCoordinate: coord7,
        },
        {
          featureId: target.feature.id,
          ringId: asRingId('r-f-tgt'),
          edgeStartIndex: 0,
          edgeStartVertexId: asVertexId('e0'),
          edgeEndVertexId: asVertexId('e1'),
          cutCoordinate: coord3,
        },
      ],
      touchedFeatureIds: [target.feature.id, newSide.feature.id],
    };
    const proposal = createEditProposal(target.feature.id, timePointYear(500), snapshot);

    const next = applySplitProposal(root, proposal, calendar);

    const nbrHistory = next.histories.find((h) => h.featureId === neighbour.feature.id)!;
    const nbrAt500 = resolveAt(nbrHistory.series, timePointYear(500), calendar);
    expect(nbrAt500.kind).toBe('present');
    if (nbrAt500.kind !== 'present') return;
    const nbrSnapshot = nbrAt500.entry.anchor.snapshot;
    const nbrFeature = nbrSnapshot.features.find((f) => f.id === neighbour.feature.id)!;
    expect(nbrFeature.kind).toBe('leaf');
    if (nbrFeature.kind !== 'leaf') return;
    const nbrIds = nbrFeature.shape.rings[0]!.vertexIds.map((v) => v as string);
    const i0 = nbrIds.indexOf('e0');
    const i3 = nbrIds.indexOf('cut3');
    const i7 = nbrIds.indexOf('cut7');
    const i1 = nbrIds.indexOf('e1');
    expect(i3).toBeGreaterThanOrEqual(0);
    expect(i7).toBeGreaterThanOrEqual(0);
    expect(i3).toBe(i0 + 1);
    expect(i7).toBe(i3 + 1);
    expect(i1).toBe(i7 + 1);
    expect(nbrSnapshot.vertices.byId.has(asVertexId('cut3'))).toBe(true);
    expect(nbrSnapshot.vertices.byId.has(asVertexId('cut7'))).toBe(true);

    expect(nbrHistory.series.entries.map((e) => e.start.year)).toEqual([0]);
  });

  /** f-inh を500年で分け、f-new は vi-1 だけを共有する。 */
  function splitSharingOneCorner() {
    const inheritor = squareLeaf('f-inh', ['vi-1', 'vi-2', 'vi-3'], [0, 1, 2]);
    const seeded = applyAddProposal(emptyProject(), {
      featureId: inheritor.feature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: inheritor.feature, vertices: inheritor.vertices, sharedCandidateIds: new Map() },
    });

    const vn1 = createVertex(asVertexId('vn-1'), { lon: 10, lat: 0 });
    const vn2 = createVertex(asVertexId('vn-2'), { lon: 11, lat: 0 });
    const newSideFeature = createLeafFeature(
      asFeatureId('f-new'),
      createBasicAttributes('F', 0, 0),
      color,
      createShape([createTerritoryRing(asRingId('r-f-new'), ['vi-1', 'vn-1', 'vn-2'].map(asVertexId))]),
    );
    const newInheritorShape = createShape([
      createTerritoryRing(asRingId('r-inh-2'), ['vi-1', 'vi-2', 'vi-3'].map(asVertexId)),
    ]);
    const snapshot: SplitEditProposal = {
      inheritorFeatureId: inheritor.feature.id,
      inheritorShape: newInheritorShape,
      newFeatures: [newSideFeature],
      vertices: [...inheritor.vertices, vn1, vn2],
      vertexRemap: new Map(),
      sharedEdgeCuts: [],
      touchedFeatureIds: [inheritor.feature.id, newSideFeature.id],
    };
    const next = applySplitProposal(
      seeded,
      createEditProposal(inheritor.feature.id, timePointYear(500), snapshot),
      calendar,
    );
    return { inheritor, newSideFeature, next };
  }

  // 新地物の錨に参照しない頂点の写しを入れると、継承地物がその頂点を動かした時に座標が食い違い、
  // 偽の VertexCoordinateDivergence が出る。参照する頂点だけを残し、共有する頂点は保持する。
  it('新地物履歴アンカーの store は新地物が cite する id のみ（継承地物の非共有頂点の孤児なし・共有 cut 境界は保持）', () => {
    const { newSideFeature, next } = splitSharingOneCorner();

    const nfHist = next.histories.find((h) => h.featureId === newSideFeature.id)!;
    const nfSnap = nfHist.series.entries.find((e) => e.start.year === 500)!.anchor.snapshot;

    const citedIds = newSideFeature.shape.rings.flatMap((r) => r.vertexIds);
    const citedStrings = citedIds.map((v) => v as string);
    const storeStrings = [...nfSnap.vertices.byId.keys()].map((v) => v as string);

    expect([...storeStrings].sort()).toEqual([...citedStrings].sort());
  });

  it('分割後に継承地物の非共有頂点を移動しても偽 VertexCoordinateDivergence が出ない', () => {
    const { inheritor, next } = splitSharingOneCorner();

    // vi-3 を動かす（id の並びは変えず、座標だけ変える）。
    const inhHist = next.histories.find((h) => h.featureId === inheritor.feature.id)!;
    const oSnap = inhHist.series.entries.find((e) => e.start.year === 500)!.anchor.snapshot;
    const oFeat = oSnap.features.find((f) => f.id === inheritor.feature.id)!;
    expect(oFeat.kind).toBe('leaf');
    if (oFeat.kind !== 'leaf') return;
    const movedId = asVertexId('vi-3');
    const movedBody = createVertex(movedId, { lon: -7, lat: -7 });
    const movedFeature = withLeafShape(oFeat, oFeat.shape);
    const moveSnapshot: FeatureSnapshot = { feature: movedFeature, vertices: [movedBody] };
    const afterMove = applyEditProposal(
      next,
      createEditProposal(inheritor.feature.id, timePointYear(500), moveSnapshot),
      calendar,
    );

    const nInhHist = afterMove.histories.find((h) => h.featureId === inheritor.feature.id)!;
    const nInhSnap = nInhHist.series.entries.find((e) => e.start.year === 500)!.anchor.snapshot;
    expect(nInhSnap.vertices.byId.get(movedId)!.coordinate.lon).toBeCloseTo(-7);
    expect(nInhSnap.vertices.byId.get(movedId)!.coordinate.lat).toBeCloseTo(-7);

    const report = checkConsistency(afterMove, calendar);
    const divergence = report.inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
    expect(divergence).toBeUndefined();
  });

  // 逆方向も同じで、継承地物の錨に参照しない頂点の写しを入れない。
  it('継承地物 step1 アンカーの store は継承地物が cite する id のみ（新地物私的頂点の孤児なし・共有 cut 境界は保持）', () => {
    const { inheritor, next } = splitSharingOneCorner();

    const inhHist = next.histories.find((h) => h.featureId === inheritor.feature.id)!;
    const inhSnap = inhHist.series.entries.find((e) => e.start.year === 500)!.anchor.snapshot;

    const inhFeat = inhSnap.features.find((f) => f.id === inheritor.feature.id)!;
    const citedIds = inhFeat.kind === 'leaf'
      ? inhFeat.shape.rings.flatMap((r) => r.vertexIds)
      : [];
    const citedStrings = citedIds.map((v) => v as string);
    const storeStrings = [...inhSnap.vertices.byId.keys()].map((v) => v as string);

    expect([...storeStrings].sort()).toEqual([...citedStrings].sort());
    expect(inhSnap.vertices.byId.has(asVertexId('vn-1'))).toBe(false);
    expect(inhSnap.vertices.byId.has(asVertexId('vn-2'))).toBe(false);
    expect(inhSnap.vertices.byId.has(asVertexId('vi-1'))).toBe(true);
  });

  it('分割後に新地物の私的頂点を移動しても偽 VertexCoordinateDivergence が出ない（step1 逆方向）', () => {
    const { newSideFeature, next } = splitSharingOneCorner();

    // vn-1 を動かす（id の並びは変えず、座標だけ変える）。
    const nfHist = next.histories.find((h) => h.featureId === newSideFeature.id)!;
    const nSnap = nfHist.series.entries.find((e) => e.start.year === 500)!.anchor.snapshot;
    const nFeat = nSnap.features.find((f) => f.id === newSideFeature.id)!;
    expect(nFeat.kind).toBe('leaf');
    if (nFeat.kind !== 'leaf') return;
    const movedId = asVertexId('vn-1');
    const movedBody = createVertex(movedId, { lon: -9, lat: -9 });
    const movedFeature = withLeafShape(nFeat, nFeat.shape);
    const moveSnapshot: FeatureSnapshot = { feature: movedFeature, vertices: [movedBody] };
    const afterMove = applyEditProposal(
      next,
      createEditProposal(newSideFeature.id, timePointYear(500), moveSnapshot),
      calendar,
    );

    const mHist = afterMove.histories.find((h) => h.featureId === newSideFeature.id)!;
    const mSnap = mHist.series.entries.find((e) => e.start.year === 500)!.anchor.snapshot;
    expect(mSnap.vertices.byId.get(movedId)!.coordinate.lon).toBeCloseTo(-9);
    expect(mSnap.vertices.byId.get(movedId)!.coordinate.lat).toBeCloseTo(-9);

    const report = checkConsistency(afterMove, calendar);
    const divergence = report.inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
    expect(divergence).toBeUndefined();
  });
});

describe('applyMergeProposal', () => {
  // 錨が参照する全ての頂点 id を集める。store に無い id を参照すると、参照先が見つからない。
  function citedVertexIds(features: readonly Feature[]): Set<string> {
    const cited = new Set<string>();
    for (const f of features) {
      if (f.kind === 'leaf') {
        for (const ring of f.shape.rings) for (const v of ring.vertexIds) cited.add(v as string);
      } else if (f.kind === 'line') {
        for (const v of f.vertexIds) cited.add(v as string);
      } else if (f.kind === 'point') {
        cited.add(f.vertexId as string);
      }
    }
    return cited;
  }

  it('結合の境目の頂点を共有する隣は、id がそのままなので触られない（FR-95 / B136 / dangling regression）', () => {
    // A・B は角 sc だけを共有し、C も sc を参照するが結合の対象ではない。座標の変わらない頂点は元の
    // id のまま結果地物が参照するため、C は変更されない。
    const sc = asVertexId('sc');
    const va0 = createVertex(asVertexId('a-v0'), { lon: 0, lat: 0 });
    const va1 = createVertex(asVertexId('a-v1'), { lon: 10, lat: 0 });
    const vscBody = createVertex(sc, { lon: 10, lat: 10 });
    const va3 = createVertex(asVertexId('a-v3'), { lon: 0, lat: 10 });
    const vb1 = createVertex(asVertexId('b-v1'), { lon: 20, lat: 10 });
    const vb2 = createVertex(asVertexId('b-v2'), { lon: 20, lat: 20 });
    const vb3 = createVertex(asVertexId('b-v3'), { lon: 10, lat: 20 });
    const vc1 = createVertex(asVertexId('c-v1'), { lon: 20, lat: 0 });
    const vc2 = createVertex(asVertexId('c-v2'), { lon: 20, lat: 10 });
    const vc3 = createVertex(asVertexId('c-v3'), { lon: 10, lat: 0 });

    const aRing = createTerritoryRing(asRingId('a-r0'), [va0.id, va1.id, sc, va3.id]);
    const bRing = createTerritoryRing(asRingId('b-r0'), [sc, vb1.id, vb2.id, vb3.id]);
    const cRing = createTerritoryRing(asRingId('c-r0'), [vc3.id, vc1.id, vc2.id, sc]);
    // 存続期間は結合年500年を含む。
    const a = createLeafFeature(asFeatureId('a'), createBasicAttributes('a', 0, 1000), color, createShape([aRing]));
    const b = createLeafFeature(asFeatureId('b'), createBasicAttributes('b', 0, 1000), color, createShape([bRing]));
    const cFeature = createLeafFeature(asFeatureId('c'), createBasicAttributes('c', 0, 1000), color, createShape([cRing]));

    const features: Feature[] = [a, b, cFeature];
    const store = createVertexStore([va0, va1, vscBody, va3, vb1, vb2, vb3, vc1, vc2, vc3]);

    let root: DomainProject = emptyProject();
    for (const f of [a, b, cFeature]) {
      const fStore = createVertexStore(
        [...store.byId.values()].filter((v) => citedVertexIds([f]).has(v.id as string)),
      );
      root = applyAddProposal(root, {
        featureId: f.id,
        anchorTime: timePointYear(0),
        snapshot: { feature: f, vertices: [...fStore.byId.values()], sharedCandidateIds: new Map() },
      });
    }

    const built = mergeOnScreen(root, timePointYear(500), {
      features,
      vertices: store,
      targetIds: [asFeatureId('a'), asFeatureId('b')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({
        attributes: createBasicAttributes('merged', 0, 100),
        color,
      }),
      ids: makeIdPorts(),
    });
    expect(built.status).toBe(MERGE_STATUS.Proposal);
    if (built.status !== MERGE_STATUS.Proposal) return;
    const mergeProposal = built.proposal;
    expect(mergeProposal.vertexRemap.size).toBe(0);
    const resultLeaf = mergeProposal.nextFeatures.find((f) => f.id === mergeProposal.resultFeatureId);
    expect(resultLeaf?.kind).toBe('leaf');
    if (resultLeaf?.kind === 'leaf') {
      expect(resultLeaf.shape.rings.flatMap((r) => r.vertexIds.map((v) => v as string))).toContain('sc');
    }
    expect(mergeProposal.deletedIds).toContain(asFeatureId('a'));
    expect(mergeProposal.deletedIds).toContain(asFeatureId('b'));
    expect(mergeProposal.deletedIds).not.toContain(asFeatureId('c'));
    expect(mergeProposal.survivedTouchedIds).not.toContain(asFeatureId('c'));
    expect(mergeProposal.createdIds).not.toContain(asFeatureId('c'));

    const editProposal = toMergeEditProposal(mergeProposal, timePointYear(500));
    const next = applyMergeProposal(root, editProposal, calendar);

    // 結合後、どの地物も自分の錨の store に無い頂点を参照しないこと。
    for (const history of next.histories) {
      const at = resolveAt(history.series, timePointYear(500), calendar);
      if (at.kind !== 'present') continue;
      const snap = at.entry.anchor.snapshot;
      const cited = citedVertexIds(snap.features);
      for (const vid of cited) {
        expect(
          snap.vertices.byId.has(asVertexId(vid)),
          `feature in history ${history.featureId as string} cites vertex ${vid} absent from its store (dangling)`,
        ).toBe(true);
      }
    }

    // C の歴史は同じ値のままで、sc の体も自分の store にある。
    const cHistory = next.histories.find((h) => h.featureId === asFeatureId('c'))!;
    expect(cHistory).toBe(root.histories.find((h) => h.featureId === asFeatureId('c')));
    const cAt500 = resolveAt(cHistory.series, timePointYear(500), calendar);
    expect(cAt500.kind).toBe('present');
    if (cAt500.kind !== 'present') return;
    expect(cAt500.entry.start.year).toBe(0);
    const cSnap = cAt500.entry.anchor.snapshot;
    const cAfter = cSnap.features.find((f) => f.id === asFeatureId('c'))!;
    expect(cAfter.kind).toBe('leaf');
    if (cAfter.kind !== 'leaf') return;
    const cIds = cAfter.shape.rings[0]!.vertexIds.map((v) => v as string);
    expect(cIds).toContain('sc');
    expect(cSnap.vertices.byId.has(sc)).toBe(true);
  });

  it('a merge with NO sharing neighbour leaves unrelated histories untouched (no-op repoint)', () => {
    // D は A・B と頂点を共有しないため、付け替えは D に何もしない。
    const sc = asVertexId('sc');
    const va0 = createVertex(asVertexId('a-v0'), { lon: 0, lat: 0 });
    const va1 = createVertex(asVertexId('a-v1'), { lon: 10, lat: 0 });
    const vscBody = createVertex(sc, { lon: 10, lat: 10 });
    const va3 = createVertex(asVertexId('a-v3'), { lon: 0, lat: 10 });
    const vb1 = createVertex(asVertexId('b-v1'), { lon: 20, lat: 10 });
    const vb2 = createVertex(asVertexId('b-v2'), { lon: 20, lat: 20 });
    const vb3 = createVertex(asVertexId('b-v3'), { lon: 10, lat: 20 });

    const aRing = createTerritoryRing(asRingId('a-r0'), [va0.id, va1.id, sc, va3.id]);
    const bRing = createTerritoryRing(asRingId('b-r0'), [sc, vb1.id, vb2.id, vb3.id]);
    const a = createLeafFeature(asFeatureId('a'), createBasicAttributes('a', 0, 1000), color, createShape([aRing]));
    const b = createLeafFeature(asFeatureId('b'), createBasicAttributes('b', 0, 1000), color, createShape([bRing]));
    const d = squareLeaf('d', ['d0', 'd1', 'd2'], [100, 110, 120]);

    const store = createVertexStore([va0, va1, vscBody, va3, vb1, vb2, vb3, ...d.vertices]);

    let root: DomainProject = emptyProject();
    root = applyAddProposal(root, {
      featureId: a.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: a, vertices: [va0, va1, vscBody, va3], sharedCandidateIds: new Map() },
    });
    root = applyAddProposal(root, {
      featureId: b.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: b, vertices: [vscBody, vb1, vb2, vb3], sharedCandidateIds: new Map() },
    });
    root = applyAddProposal(root, {
      featureId: d.feature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: d.feature, vertices: d.vertices, sharedCandidateIds: new Map() },
    });

    const dHistoryBefore = root.histories.find((h) => h.featureId === d.feature.id)!;

    const built = mergeOnScreen(root, timePointYear(500), {
      features: [a, b, d.feature],
      vertices: store,
      targetIds: [asFeatureId('a'), asFeatureId('b')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({
        attributes: createBasicAttributes('merged', 0, 100),
        color,
      }),
      ids: makeIdPorts(),
    });
    expect(built.status).toBe(MERGE_STATUS.Proposal);
    if (built.status !== MERGE_STATUS.Proposal) return;

    const next = applyMergeProposal(root, toMergeEditProposal(built.proposal, timePointYear(500)), calendar);

    const dHistoryAfter = next.histories.find((h) => h.featureId === d.feature.id)!;
    expect(dHistoryAfter).toBe(dHistoryBefore);
    const dAt = resolveAt(dHistoryAfter.series, timePointYear(500), calendar);
    expect(dAt.kind).toBe('present');
    if (dAt.kind !== 'present') return;
    const dSnap = dAt.entry.anchor.snapshot;
    const dCited = citedVertexIds(dSnap.features);
    for (const vid of dCited) expect(dSnap.vertices.byId.has(asVertexId(vid))).toBe(true);
  });

  it('does NOT leak an unrelated feature\'s private vertices into the result history (第7波 divergence)', () => {
    // 結合の入力に無関係な N が含まれていても、結果地物の store には N の頂点の写しを入れない。
    // 入れると、後で N を動かした時に座標が食い違い、偽の VertexCoordinateDivergence が出る。
    const rectLeaf = (
      id: string,
      corners: readonly [number, number][],
    ): { feature: LeafFeature; vertices: ReturnType<typeof createVertex>[] } => {
      const vertices = corners.map((c, i) => createVertex(asVertexId(`${id}-v${i}`), { lon: c[0], lat: c[1] }));
      const ring = createTerritoryRing(asRingId(`${id}-r0`), vertices.map((v) => v.id));
      const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 1000), color, createShape([ring]));
      return { feature, vertices };
    };
    const a = rectLeaf('a', [[0, 0], [10, 0], [10, 10], [0, 10]]);
    const b = rectLeaf('b', [[10, 0], [20, 0], [20, 10], [10, 10]]);
    const n = rectLeaf('n', [[100, 100], [110, 100], [110, 110], [100, 110]]);
    const features: Feature[] = [a.feature, b.feature, n.feature];
    const store = createVertexStore([...a.vertices, ...b.vertices, ...n.vertices]);

    let root: DomainProject = emptyProject();
    for (const { feature, vertices } of [a, b, n]) {
      root = applyAddProposal(root, {
        featureId: feature.id,
        anchorTime: timePointYear(0),
        snapshot: { feature, vertices, sharedCandidateIds: new Map() },
      });
    }

    const built = mergeOnScreen(root, timePointYear(500), {
      features,
      vertices: store,
      targetIds: [asFeatureId('a'), asFeatureId('b')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('merged', 0, 100), color }),
      ids: makeIdPorts(),
    });
    expect(built.status).toBe(MERGE_STATUS.Proposal);
    if (built.status !== MERGE_STATUS.Proposal) return;
    const proposal = built.proposal;
    const merged = applyMergeProposal(root, toMergeEditProposal(proposal, timePointYear(500)), calendar);

    const resultHistory = merged.histories.find((h) => h.featureId === proposal.resultFeatureId)!;
    const rAt = resolveAt(resultHistory.series, timePointYear(500), calendar);
    expect(rAt.kind).toBe('present');
    if (rAt.kind !== 'present') return;
    const rStore = rAt.entry.anchor.snapshot.vertices;
    for (const nv of n.vertices) expect(rStore.byId.has(nv.id)).toBe(false);
    const rCited = citedVertexIds(rAt.entry.anchor.snapshot.features);
    for (const vid of rCited) expect(rStore.byId.has(asVertexId(vid))).toBe(true);

    // N の頂点を動かしても、写しが無いため座標は食い違わない。
    const nHistory = merged.histories.find((h) => h.featureId === n.feature.id)!;
    const movedSeries = normalizeSeries(
      nHistory.series.entries.map((entry) => {
        const snap = entry.anchor.snapshot;
        const moved = setVertex(snap.vertices, withVertexCoordinate(n.vertices[0]!, { lon: 999, lat: 999 }));
        return createAnchorEntry(
          createAnchor(entry.anchor.id, createAnchorSnapshot(snap.features, moved)),
          entry.start,
          entry.end,
        );
      }),
      calendar,
    );
    const afterMove: DomainProject = {
      ...merged,
      histories: merged.histories.map((h) =>
        h.featureId === n.feature.id ? { featureId: h.featureId, series: movedSeries } : h,
      ),
    };
    const report = checkConsistency(afterMove, calendar);
    const divergence = report.inconsistencies.find(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
    expect(divergence).toBeUndefined();
  });
});

describe('applyEditProposal — 保存した属性を前へ引き継ぐ（A1 / 反証 F1）', () => {
  // より新しい年の錨には旧名が書かれているため、引き継がないと改名した年より新しい年で旧名に戻る。
  function aggregateProject(): {
    root: DomainProject;
    childA: ReturnType<typeof asFeatureId>;
    childB: ReturnType<typeof asFeatureId>;
    aggId: ReturnType<typeof asFeatureId>;
  } {
    const a = squareLeaf('c-a', ['va-1', 'va-2', 'va-3'], [0, 1, 2]);
    const b = squareLeaf('c-b', ['vb-1', 'vb-2', 'vb-3'], [5, 6, 7]);
    const childA = { ...a.feature, parentId: asFeatureId('agg'), attributes: createBasicAttributes('旧名', 0, 0) };
    const childB = { ...b.feature, parentId: asFeatureId('agg'), attributes: createBasicAttributes('兄弟', 0, 0) };
    const agg = createAggregateFeature(
      asFeatureId('agg'),
      createBasicAttributes('集約地物', 0, 0),
      color,
    );
    const store = createVertexStore([...a.vertices, ...b.vertices]);
    const anchor = createAnchor(
      deriveAnchorId(agg.id, timePointYear(0)),
      createAnchorSnapshot([childA, childB, agg] as readonly Feature[], store),
    );
    const root: DomainProject = {
      ...emptyProject(),
      histories: eachInOwnSeries(
        [
          {
            featureId: agg.id,
            series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], calendar),
          },
        ],
        calendar,
      ),
    };
    return { root, childA: childA.id, childB: childB.id, aggId: agg.id };
  }

  function renameAt(
    root: DomainProject,
    featureId: ReturnType<typeof asFeatureId>,
    year: number,
    name: string,
  ): DomainProject {
    const at = timePointYear(year);
    const found = findHistoryIn(root.histories, featureId)!;
    const res = resolveAt(found.history.series, at, calendar);
    if (res.kind !== 'present') throw new Error('居ない');
    const f = res.entry.anchor.snapshot.features.find((x) => x.id === featureId)!;
    const snapshot: FeatureSnapshot = {
      feature: { ...f, attributes: createBasicAttributes(name, f.attributes.startYear, f.attributes.endYear) },
      vertices: [],
    };
    return applyEditProposal(root, createEditProposal(featureId, at, snapshot), calendar);
  }

  function nameAt(
    root: DomainProject,
    featureId: ReturnType<typeof asFeatureId>,
    year: number,
  ): string | undefined {
    const found = findHistoryIn(root.histories, featureId);
    if (found === undefined) return undefined;
    const res = resolveAt(found.history.series, timePointYear(year), calendar);
    if (res.kind !== 'present') return undefined;
    return res.entry.anchor.snapshot.features.find((f) => f.id === featureId)?.attributes.name;
  }

  it('兄弟を 2000 年で直したあと 1000 年で改名すると、2000 年でも 3000 年でも新名になる', () => {
    const { root, childA, childB } = aggregateProject();
    let p = renameAt(root, childB, 2000, '兄弟（改）');
    p = renameAt(p, childB, 3000, '兄弟（再改）');
    expect(nameAt(p, childA, 2000)).toBe('旧名');

    p = renameAt(p, childA, 1000, '新名');

    expect(nameAt(p, childA, 1000)).toBe('新名');
    expect(nameAt(p, childA, 2000)).toBe('新名');
    expect(nameAt(p, childA, 3000)).toBe('新名');
    expect(nameAt(p, childA, 500)).toBe('旧名');
    expect(nameAt(p, childB, 2000)).toBe('兄弟（改）');
    expect(nameAt(p, childB, 3000)).toBe('兄弟（再改）');
  });

  it('本当に改名されている年より先へは引き継がない', () => {
    const { root, childA } = aggregateProject();
    let p = renameAt(root, childA, 2500, '中世の名前');
    p = renameAt(p, childA, 1000, '新名');
    expect(nameAt(p, childA, 1000)).toBe('新名');
    expect(nameAt(p, childA, 2500)).toBe('中世の名前');
  });
});

describe('applyEditProposal — 錨 ID の衝突で錨が黙って消えない（A2 / 反証 F4）', () => {
  it('存続期間で開始を動かした錨があっても、元の年に新設して消えない', () => {
    const { feature, vertices } = squareLeaf('f-x', ['vx-1', 'vx-2', 'vx-3'], [0, 1, 2]);
    const named = { ...feature, attributes: createBasicAttributes('もとの名前', 0, 0) };
    let root: DomainProject = applyAddProposal(emptyProject(), {
      featureId: named.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: named, vertices, sharedCandidateIds: new Map() } satisfies AddSnapshot,
    });

    const save = (year: number, name: string): void => {
      const at = timePointYear(year);
      const res = resolveAt(root.histories[0]!.series, at, calendar);
      if (res.kind !== 'present') throw new Error('居ない');
      const f = res.entry.anchor.snapshot.features.find((x) => x.id === named.id)!;
      root = applyEditProposal(
        root,
        createEditProposal(named.id, at, {
          feature: { ...f, attributes: createBasicAttributes(name, 0, 0) },
          vertices: [],
        } satisfies FeatureSnapshot),
        calendar,
      );
    };

    save(1000, '1000年の名前');
    save(2000, '2000年の名前');

    // 1000年の錨を1500年へ動かす（錨 ID は変わらない）。
    const moved = changeStart(
      root.histories[0]!.series,
      deriveAnchorId(named.id, timePointYear(1000)),
      timePointYear(1500),
      calendar,
    );
    expect(moved.ok).toBe(true);
    if (moved.ok !== true) return;
    root = { ...root, histories: [{ featureId: named.id, series: moved.series }] };
    expect(root.histories[0]!.series.entries.map((e) => e.start.year)).toEqual([0, 1500, 2000]);

    save(1000, 'もう一度 1000 年');

    expect(root.histories[0]!.series.entries.map((e) => e.start.year)).toEqual([0, 1000, 1500, 2000]);
    expect(validateSeries(root.histories[0]!.series, calendar).ok).toBe(true);
  });
});
