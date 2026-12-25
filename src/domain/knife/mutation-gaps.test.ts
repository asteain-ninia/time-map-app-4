import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createOpenKnifeLine, KNIFE_LINE_KIND } from './knife-line';
import {
  INHERITANCE_SIDE,
  assembleSplitProposal,
  createInheritanceChoice,
  createInheritanceChoiceAt,
  toSharedEdgeCutSpecs,
  type SplitEditProposal,
} from './proposal';
import {
  KNIFE_PHASE,
  backToDrawing,
  confirmCut,
  confirmInheritor,
  idle,
  isFixedCircleVisible,
  placeCutPoint,
  selectTarget,
  startKnife,
  undoLastCutPoint,
  type KnifeState,
} from './session';
import { executeSplit, type SplitResult } from './split-geometry';
import { ATTRS, COLOR, freshIdPorts, unitSquare } from './fixtures';

const c = (lon: number, lat: number) => createCoordinate(lon, lat);
const tid = asFeatureId('leaf-1');

function drawingWith(points: readonly (readonly [number, number])[]): KnifeState {
  let s = selectTarget(startKnife(), tid);
  for (const [lon, lat] of points) s = placeCutPoint(s, c(lon, lat));
  return s;
}

describe('knife session — mutation gaps', () => {
  it('undoing a closed 4-point line to 3 points keeps it closed', () => {
    const s = drawingWith([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    if (s.phase !== KNIFE_PHASE.DrawingCut) throw new Error('expected drawing');
    const closed: KnifeState = {
      ...s,
      line: { kind: KNIFE_LINE_KIND.Closed, points: s.line.points },
    };
    const undone = undoLastCutPoint(closed);
    if (undone.phase !== KNIFE_PHASE.DrawingCut) throw new Error('expected drawing');
    expect(undone.line.kind).toBe(KNIFE_LINE_KIND.Closed);
    expect(undone.line.points).toHaveLength(3);
  });

  it('backToDrawing works from entering-properties and is a no-op while drawing', () => {
    const result: SplitResult = {
      pieces: [{ area: [[[c(0, 0), c(5, 0), c(5, 10), c(0, 10)]]] }],
      sideA: { area: [[[c(0, 0), c(5, 0), c(5, 10), c(0, 10)]]] },
      sideB: { area: [[[c(5, 0), c(10, 0), c(10, 10), c(5, 10)]]] },
      edgeCuts: [],
    };
    const drawing = drawingWith([
      [5, -5],
      [5, 15],
    ]);
    expect(backToDrawing(drawing)).toBe(drawing);
    const entering = confirmInheritor(confirmCut(drawing, result, 0));
    expect(entering.phase).toBe(KNIFE_PHASE.EnteringProperties);
    const back = backToDrawing(entering);
    expect(back.phase).toBe(KNIFE_PHASE.DrawingCut);
    if (back.phase === KNIFE_PHASE.DrawingCut) {
      expect(back.targetId).toBe(tid);
      expect(back.line.points).toHaveLength(2);
    }
  });

  it('the fixed circle shows only while drawing with at least one point', () => {
    expect(isFixedCircleVisible(idle())).toBe(false);
    expect(isFixedCircleVisible(startKnife())).toBe(false);
    expect(isFixedCircleVisible(drawingWith([]))).toBe(false);
    expect(isFixedCircleVisible(drawingWith([[1, 1]]))).toBe(true);
  });
});

function splitResult() {
  const { feature, store } = unitSquare('orig');
  const result = executeSplit(feature, store, createOpenKnifeLine([c(4, -5), c(4, 15)]));
  if (!result) throw new Error('expected splittable');
  return { feature, store, result };
}

function ringCoords(proposal: SplitEditProposal, shape: SplitEditProposal['inheritorShape']) {
  const byId = new Map(proposal.vertices.map((v) => [v.id, v.coordinate]));
  return shape.rings.map((ring) =>
    ring.vertexIds.map((id) => {
      const coord = byId.get(id);
      if (!coord) throw new Error('vertex not bundled');
      return `${coord.lon},${coord.lat}`;
    }),
  );
}

describe('knife proposal — mutation gaps', () => {
  it('inheritance choice factories map side and index consistently', () => {
    expect(createInheritanceChoice(INHERITANCE_SIDE.A)).toEqual({
      inherit: INHERITANCE_SIDE.A,
      inheritIndex: 0,
    });
    expect(createInheritanceChoice(INHERITANCE_SIDE.B)).toEqual({
      inherit: INHERITANCE_SIDE.B,
      inheritIndex: 1,
    });
    expect(createInheritanceChoiceAt(0)).toEqual({
      inherit: INHERITANCE_SIDE.A,
      inheritIndex: 0,
    });
    expect(createInheritanceChoiceAt(2)).toEqual({
      inherit: INHERITANCE_SIDE.B,
      inheritIndex: 2,
    });
  });

  it('a choice without inheritIndex derives the piece from the side', () => {
    const { feature, store, result } = splitResult();
    const base = {
      target: feature,
      store: store.byId,
      result,
      nonInherited: { attributes: ATTRS, color: COLOR },
    };
    const byA = assembleSplitProposal({
      ...base,
      choice: { inherit: INHERITANCE_SIDE.A },
      ids: freshIdPorts(),
    });
    const byB = assembleSplitProposal({
      ...base,
      choice: { inherit: INHERITANCE_SIDE.B },
      ids: freshIdPorts(),
    });
    // The B inheritor is the piece that A leaves as the new feature, and vice versa.
    expect(ringCoords(byB, byB.inheritorShape)).toEqual(
      ringCoords(byA, byA.newFeature.shape),
    );
    expect(ringCoords(byA, byA.inheritorShape)).toEqual(
      ringCoords(byB, byB.newFeature.shape),
    );
    expect(ringCoords(byA, byA.inheritorShape)).not.toEqual(
      ringCoords(byB, byB.inheritorShape),
    );
    // Absolute anchor: the south-to-north cut at lon 4 leaves side A east of
    // it (lon 4..10) and side B west of it (lon 0..4).
    const lonsOf = (p: SplitEditProposal) =>
      ringCoords(p, p.inheritorShape)
        .flat()
        .map((s) => Number(s.split(',')[0]));
    expect(Math.min(...lonsOf(byA))).toBe(4);
    expect(Math.max(...lonsOf(byA))).toBe(10);
    expect(Math.min(...lonsOf(byB))).toBe(0);
    expect(Math.max(...lonsOf(byB))).toBe(4);
  });

  it('an inheritIndex at the piece count falls back to piece 0', () => {
    const { feature, store, result } = splitResult();
    const pieceCount = result.pieces?.length ?? 2;
    const proposal = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(pieceCount),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    const byA = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoice(INHERITANCE_SIDE.A),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    expect(ringCoords(proposal, proposal.inheritorShape)).toEqual(
      ringCoords(byA, byA.inheritorShape),
    );
    expect(proposal.newFeatures).toHaveLength(pieceCount - 1);
  });

  it('triangle pieces (exactly 3 vertices per ring) assemble without rejection', () => {
    const { feature, store } = unitSquare('orig');
    const result: SplitResult = {
      pieces: [
        { area: [[[c(0, 0), c(10, 0), c(0, 10)]]] },
        { area: [[[c(10, 0), c(10, 10), c(0, 10)]]] },
      ],
      sideA: { area: [[[c(0, 0), c(10, 0), c(0, 10)]]] },
      sideB: { area: [[[c(10, 0), c(10, 10), c(0, 10)]]] },
      edgeCuts: [],
    };
    const proposal = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoice(INHERITANCE_SIDE.A),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    expect(proposal.inheritorShape.rings[0]?.vertexIds).toHaveLength(3);
    expect(proposal.newFeature.shape.rings[0]?.vertexIds).toHaveLength(3);
  });

  it('a partner ring sharing only one endpoint of the cut edge yields no spec', () => {
    const start = asVertexId('v-start');
    const end = asVertexId('v-end');
    const { feature, store, result } = splitResult();
    const assembled = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoice(INHERITANCE_SIDE.A),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    const proposal: SplitEditProposal = {
      ...assembled,
      sharedEdgeCuts: [
        {
          featureId: tid,
          ringId: asRingId('r0'),
          edgeStartIndex: 0,
          edgeStartVertexId: start,
          edgeEndVertexId: end,
          cutCoordinate: c(5, 5),
        },
      ],
    };
    const containers = new Map([
      ['ring:leaf-1:r0', [start, end, asVertexId('v-a')]],
      // Shares each endpoint separately but never the start-end edge itself.
      [
        'ring:other:r0',
        [start, asVertexId('v-x'), end, asVertexId('v-y')],
      ],
    ]);
    expect(toSharedEdgeCutSpecs(proposal, containers)).toEqual([]);
  });
});
