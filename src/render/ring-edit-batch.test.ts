// U25 — ring-edit render-batch builder tests (FR-22 仮表示 / クロージング線半透明 /
// FR-17). Mirrors add-batch's coverage: a null draft is an empty frame; placed
// vertices draw markers + edges; the closing line appears only at ≥3 vertices; the
// preview follows the cursor; the accent colour switches by hole/enclave mode.

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../domain/coordinate';
import { asFeatureId, asVertexId } from '../domain/ids';
import { placeVertex, RING_ADD_MODE, updatePreview, type RingAddDraft } from '../domain/ring-edit/index';

import { buildRingEditPrimitives, DEFAULT_RING_EDIT_STYLE } from './ring-edit-batch';

const FID = asFeatureId('f');

function draft(partial: Partial<RingAddDraft>): RingAddDraft {
  return {
    targetFeatureId: FID,
    mode: RING_ADD_MODE.Hole,
    vertices: [],
    shares: [],
    preview: null,
    previewSnap: null,
    gridSnap: false,
    circledByUser: false,
    circlingSide: null,
    containerSide: null,
    returnedToFirst: false,
    afterFirst: [],
    previewCorner: null,
    ...partial,
  };
}

describe('buildRingEditPrimitives', () => {
  it('a null draft yields an empty frame (教訓 5.18)', () => {
    expect(buildRingEditPrimitives(null)).toEqual([]);
  });

  it('one placed vertex draws a single marker, no edge / closing line', () => {
    const prims = buildRingEditPrimitives(draft({ vertices: [createCoordinate(1, 1)] }));
    expect(prims.filter((p) => p.kind === 'point')).toHaveLength(1);
    expect(prims.filter((p) => p.kind === 'line')).toHaveLength(0);
  });

  it('two vertices draw an edge but no closing line (< 3, 教訓 5.18)', () => {
    const prims = buildRingEditPrimitives(
      draft({ vertices: [createCoordinate(0, 0), createCoordinate(2, 0)] }),
    );
    expect(prims.filter((p) => p.kind === 'line')).toHaveLength(1);
    expect(prims.filter((p) => p.kind === 'point')).toHaveLength(2);
  });

  it('three vertices add a translucent closing line (spec §クロージング線半透明)', () => {
    const prims = buildRingEditPrimitives(
      draft({
        vertices: [createCoordinate(0, 0), createCoordinate(2, 0), createCoordinate(1, 2)],
      }),
    );
    const lines = prims.filter((p) => p.kind === 'line');
    // placed polyline + closing line.
    expect(lines).toHaveLength(2);
    // The closing line uses a translucent (alpha-suffixed) stroke.
    const strokes = lines.map((l) => (l.kind === 'line' ? l.stroke : ''));
    expect(strokes.some((s) => s.length > 7)).toBe(true);
  });

  it('a preview point adds a preview edge + marker when ≥1 vertex placed', () => {
    const withPreview = buildRingEditPrimitives(
      draft({ vertices: [createCoordinate(0, 0)], preview: createCoordinate(3, 3) }),
    );
    // placed marker + preview marker = 2 points; preview edge = 1 line.
    expect(withPreview.filter((p) => p.kind === 'point')).toHaveLength(2);
    expect(withPreview.filter((p) => p.kind === 'line')).toHaveLength(1);
  });

  it('カーソルを追う辺と点は、最後の点から短いほうに描く（FR-07）', () => {
    const prims = buildRingEditPrimitives(
      draft({ vertices: [createCoordinate(170, 0)], preview: createCoordinate(-170, 3) }),
    );
    const at = { lon: 190, lat: 3 };
    expect(prims.filter((p) => p.kind === 'line').map((p) => p.points)).toEqual([[{ lon: 170, lat: 0 }, at]]);
    expect(prims.filter((p) => p.kind === 'point').map((p) => p.at)).toContainEqual(at);
  });

  it('hole vs enclave modes use different accent strokes (対概念; 教訓 2.10)', () => {
    const vs = [createCoordinate(0, 0), createCoordinate(2, 0)];
    const holeLine = buildRingEditPrimitives(draft({ mode: RING_ADD_MODE.Hole, vertices: vs }))
      .find((p) => p.kind === 'line');
    const enclaveLine = buildRingEditPrimitives(
      draft({ mode: RING_ADD_MODE.Enclave, vertices: vs }),
    ).find((p) => p.kind === 'line');
    const holeStroke = holeLine?.kind === 'line' ? holeLine.stroke : '';
    const enclaveStroke = enclaveLine?.kind === 'line' ? enclaveLine.stroke : '';
    expect(holeStroke).toBe(DEFAULT_RING_EDIT_STYLE.holeStroke);
    expect(enclaveStroke).toBe(DEFAULT_RING_EDIT_STYLE.enclaveStroke);
    expect(holeStroke).not.toBe(enclaveStroke);
  });

  it('世界を一周する輪郭は 1 周の破線にし、土地になる側は飛び地だけ塗る（FR-07）', () => {
    const point = { vertices: [createCoordinate(20, 60)], shares: [null] };
    expect(buildRingEditPrimitives(draft(point)).map((p) => p.kind)).toEqual(['point']);
    for (const [mode, kinds] of [
      [RING_ADD_MODE.Hole, ['line', 'point']],
      [RING_ADD_MODE.Enclave, ['shape', 'line', 'point']],
    ] as const) {
      const prims = buildRingEditPrimitives(draft({ ...point, mode, circledByUser: true }));
      expect(prims.map((p) => p.kind)).toEqual(kinds);
      const coast = prims.find((p) => p.kind === 'line');
      expect(coast).toMatchObject({ points: [{ lon: 20, lat: 60 }, { lon: 380, lat: 60 }] });
    }
  });

  it('一周した輪の最初の点へ戻ると、琥珀の輪を出す', () => {
    const vertices = [-150, -30, 90].map((lon) => createCoordinate(lon, 60));
    const at = (preview: ReturnType<typeof createCoordinate>) =>
      buildRingEditPrimitives(draft({ vertices, shares: [null, null, null], preview })).filter((p) => p.kind === 'handle');
    expect(at(createCoordinate(210, 60))).toHaveLength(1);
    expect(at(createCoordinate(150, 60))).toEqual([]);
  });

  it('吸着の予告があれば、吸着先の座標に琥珀の輪を最前面に描く。無ければ描かない（B671）', () => {
    const at = createCoordinate(5, 5);
    const prims = buildRingEditPrimitives(
      draft({
        vertices: [createCoordinate(0, 0)],
        preview: createCoordinate(4, 4),
        previewSnap: { coordinate: at, featureId: FID, vertexId: asVertexId('x') },
      }),
    );
    expect(prims.at(-1)).toEqual({
      kind: 'handle',
      at: { lon: 5, lat: 5 },
      radiusPx: DEFAULT_RING_EDIT_STYLE.snapRingRadiusPx,
      fill: 'rgba(0, 0, 0, 0)',
      stroke: DEFAULT_RING_EDIT_STYLE.snapRingStroke,
      strokeWidthPx: DEFAULT_RING_EDIT_STYLE.snapRingWidthPx,
      handleKind: 'vertex',
    });
    const without = buildRingEditPrimitives(draft({ vertices: [createCoordinate(0, 0)], preview: createCoordinate(4, 4) }));
    expect(without.filter((p) => p.kind === 'handle')).toEqual([]);
  });

  it('最初の点を押して閉じた後の仮の線は、置いた後と同じに、右の端の角を通る（B665）', () => {
    const at = ([lon, lat]: readonly [number, number]) => createCoordinate(lon, lat);
    const line = draft({
      vertices: ([[-180, 50], [-90, 55], [0, 50], [90, 55]] as const).map(at), shares: [null, null, null, null], returnedToFirst: true,
    });
    const paths = (d: RingAddDraft) => buildRingEditPrimitives(d).flatMap((p) => (p.kind === 'line' ? [p.points] : []));
    const pole = at([180, 90]);
    expect(placeVertex(line, pole).vertices.slice(4)).toEqual([at([180, 50]), pole]);
    expect(paths(updatePreview(line, pole))).toContainEqual([at([180, 50]), pole]);
    // 角を足さない所（最後の点と最初の点の間）では、最後の点から直に伸びる。
    expect(paths(updatePreview(line, at([140, 52])))).toContainEqual([at([90, 55]), at([140, 52])]);
  });
});
