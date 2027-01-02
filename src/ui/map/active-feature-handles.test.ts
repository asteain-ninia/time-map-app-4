// 選んでいる地物のハンドルと、ドラッグ中の下書き（ハンドルと輪郭が引いた位置へ動くこと）の検査。
// 実物の部品と保存まわりの作例から組み立てる。

import { afterEach, describe, expect, it } from 'vitest';

import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { createCoordinate } from '../../domain/coordinate';
import type { DomainProject } from '../../domain/persistence/index';
import { pointFeature, squareLeaf, singleAnchorHistory, projectOf } from '../../domain/persistence/fixtures';
import { createLeafFeature, createLineFeature } from '../../domain/feature';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { unwrapLonSequence } from '../../domain/geo/longitude';
import { unwrapRingClosed } from '../../domain/geo/seam';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { DEFAULT_EDIT_HANDLE_STYLE } from '../../render/edit-handles-layer';
import {
  EDIT_TOOL,
  beginDrag,
  updateDrag,
  type DragSession,
} from '../../domain/editing/drag-session';
import type { HandlePrimitive, LinePrimitive } from '../../render/map-renderer';
import type { DisplayControlInput } from '../../render/display-pipeline';

import {
  DEFAULT_FILTER_STATE,
  setFeatureEmphasized,
  setIndividualHidden,
  type FilterState,
} from '../discovery/index';

import {
  DEFAULT_CONTEXT_OUTLINE_STYLE,
  buildActiveFeatureHandlePrimitives,
  buildContextOutlinePrimitives,
  buildEditPreviewPrimitives,
  buildFeatureMovePreviewPrimitives,
  type HandleSelectionInput,
  type HandleView,
} from './active-feature-handles';
import { clearDisplayResolutionCache } from './display-resolution-cache';
import { clearFilteredDisplayCache } from './filtered-display';

const DISPLAY: DisplayControlInput = {
  globalDepth: 0,
  focus: { originId: null, depth: 0, emphasize: false },
};

function leafProject() {
  const leaf = squareLeaf('leaf-1', 'A国', 0, 0, 10);
  const root: DomainProject = projectOf([
    singleAnchorHistory('leaf-1', [leaf.feature], createVertexStore(leaf.vertices), 0),
  ]);
  return { root, leaf };
}

afterEach(() => {
  clearDisplayResolutionCache();
  clearFilteredDisplayCache();
});

/** 0 年で `active` を選んだときのハンドル。省略した欄は本体の既定値を使う。 */
function handlesOf(
  root: DomainProject,
  active: string | null,
  opts?: {
    readonly session?: DragSession | null;
    readonly cap?: number | undefined;
    readonly filter?: FilterState;
    readonly selection?: HandleSelectionInput | undefined;
    readonly view?: HandleView;
  },
) {
  return buildActiveFeatureHandlePrimitives(
    root,
    timePointYear(0),
    active === null ? null : asFeatureId(active),
    DISPLAY,
    // 本体はドラッグが無い状態を、省略と null のどちらでも受け付ける。両方の渡し方を検査する。
    opts && (opts.session ?? null),
    undefined,
    undefined,
    opts?.cap,
    opts?.filter,
    opts?.selection,
    undefined,
    opts?.view,
  );
}

function handles(prims: readonly { kind: string }[]): HandlePrimitive[] {
  return prims.filter((p): p is HandlePrimitive => p.kind === 'handle');
}
function vertexHandles(prims: readonly { kind: string }[]): HandlePrimitive[] {
  return handles(prims).filter((h) => h.handleKind === 'vertex');
}
function lines(prims: readonly { kind: string }[]): LinePrimitive[] {
  return prims.filter((p): p is LinePrimitive => p.kind === 'line');
}
/** The LAST index of a primitive kind, or -1 — for whole-frame 描画順 assertions. */
function lastIndexOfKind(prims: readonly { kind: string }[], kind: string): number {
  return prims.reduce((acc, p, i) => (p.kind === kind ? i : acc), -1);
}

describe('buildActiveFeatureHandlePrimitives (HB3-9 static handles)', () => {
  it('emits a vertex handle per vertex + edge handles for the active leaf', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1');
    expect(vertexHandles(prims)).toHaveLength(4);
    expect(handles(prims)).toHaveLength(8);
    expect(lines(prims)).toHaveLength(0);
  });

  it('returns no primitives when there is no active feature', () => {
    const { root } = leafProject();
    expect(
      handlesOf(root, null),
    ).toEqual([]);
  });

  it('FR-113 (F2): draws NO handles when the display filter HIDES the active feature', () => {
    const { root } = leafProject();
    const hidden = setIndividualHidden(DEFAULT_FILTER_STATE, asFeatureId('leaf-1'), true);
    const prims = handlesOf(root, 'leaf-1', { filter: hidden });
    expect(prims).toEqual([]);
  });
});

describe('buildActiveFeatureHandlePrimitives (FR-110 vertexMarkerCap perf gate)', () => {
  it('draws ALL handles when the vertex count is <= cap', () => {
    const { root } = leafProject(); // 4-vertex square
    const prims = handlesOf(root, 'leaf-1', {
      cap: 4, // cap == count → still all handles
    });
    expect(vertexHandles(prims)).toHaveLength(4);
    expect(handles(prims)).toHaveLength(8);
  });

  it('suppresses ALL handles WHOLESALE (vertex + edge) when count > cap', () => {
    const { root } = leafProject(); // 4-vertex square
    const prims = handlesOf(root, 'leaf-1', {
      cap: 3, // 4 > 3 → nothing drawn (not a leading-N slice)
    });
    expect(handles(prims)).toHaveLength(0);
    expect(prims).toHaveLength(0);
  });

  it('cap === 0 suppresses all handles', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', { cap: 0 });
    expect(handles(prims)).toHaveLength(0);
    expect(prims).toHaveLength(0);
  });

  it('gates the live-drag PREVIEW OUTLINE and every un-dragged handle when over cap', () => {
    const { root } = leafProject();
    // 上限を超えると下書きの輪郭とドラッグしていないハンドルは表示されないが、ドラッグ中の
    // 頂点だけは残る。当たり判定には上限が無いため、残さないと大きな地物を何の手応えもなく
    // ドラッグすることになる。
    let session: DragSession = beginDrag(
      {
        tool: EDIT_TOOL.VertexMove,
        featureId: asFeatureId('leaf-1'),
        vertexId: asVertexId('leaf-1-0'),
      } as const,
      { lon: 0, lat: 0 },
    );
    session = updateDrag(session, { preview: { lon: 3, lat: 4 } });
    const prims = handlesOf(root, 'leaf-1', {
      session,
      cap: 1, // 4 > 1
    });
    expect(lines(prims)).toHaveLength(0);
    expect(handles(prims).filter((h) => h.handleKind === 'edge')).toHaveLength(0);
    const vh = vertexHandles(prims);
    expect(vh).toHaveLength(1);
    expect(vh[0]!.at).toEqual({ lon: 3, lat: 4 });
    expect(vh[0]!.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke);
  });
});

describe('buildActiveFeatureHandlePrimitives (HB3-4 live drag preview)', () => {
  it('moves the dragged vertex handle to the preview position (follows the cursor)', () => {
    const { root } = leafProject();
    // Drag vertex leaf-1-0 (committed at (0,0)) to (3,4).
    const target = {
      tool: EDIT_TOOL.VertexMove,
      featureId: asFeatureId('leaf-1'),
      vertexId: asVertexId('leaf-1-0'),
    } as const;
    let session: DragSession = beginDrag(target, { lon: 0, lat: 0 });
    session = updateDrag(session, { preview: { lon: 3, lat: 4 } });

    const prims = handlesOf(root, 'leaf-1', { session });

    const vh = vertexHandles(prims);
    expect(vh.some((h) => h.at.lon === 3 && h.at.lat === 4)).toBe(true);
    expect(vh.some((h) => h.at.lon === 0 && h.at.lat === 0)).toBe(false);
    // A live drag also draws a preview outline (so the SHAPE follows, not just handles).
    expect(lines(prims).length).toBeGreaterThanOrEqual(1);
    expect(
      lines(prims).some((l) => l.points.some((p) => p.lon === 3 && p.lat === 4)),
    ).toBe(true);
  });

  it('a whole-feature move shifts EVERY vertex handle by the drag delta', () => {
    const { root } = leafProject();
    const target = {
      tool: EDIT_TOOL.FeatureMove,
      featureId: asFeatureId('leaf-1'),
    } as const;
    let session: DragSession = beginDrag(target, { lon: 1, lat: 1 });
    session = updateDrag(session, { preview: { lon: 6, lat: 3 } });

    const prims = handlesOf(root, 'leaf-1', { session });
    const vh = vertexHandles(prims);
    const moved = vh.map((h) => `${h.at.lon},${h.at.lat}`).sort();
    expect(moved).toEqual(['5,2', '15,2', '15,12', '5,12'].sort());
  });

  it('ignores a session that targets a DIFFERENT feature (no stale bleed)', () => {
    const { root } = leafProject();
    const session = beginDrag(
      {
        tool: EDIT_TOOL.VertexMove,
        featureId: asFeatureId('other'),
        vertexId: asVertexId('x'),
      } as const,
      { lon: 99, lat: 99 },
    );
    const prims = handlesOf(root, 'leaf-1', { session });
    expect(lines(prims)).toHaveLength(0);
    expect(vertexHandles(prims).some((h) => h.at.lon === 0 && h.at.lat === 0)).toBe(true);
  });

  // 頂点は、選んでいる地物に限らず、描かれているどの地物のものもつかめる。
  it.each([
    ['何も選んでいない', null, undefined],
    ['別の地物を選んでいる', 'other', undefined],
    ['引いている地物の別の頂点を選んでいる', null, { selectedVertexIds: new Set([asVertexId('leaf-1-2')]), ownerFeatureId: asFeatureId('leaf-1') }],
  ] as const)('%sときも、引いている頂点の橙の輪と作成中の形を描く', (_, active, selection) => {
    const { root } = leafProject();
    const session = updateDrag(
      beginDrag({ tool: EDIT_TOOL.VertexMove, featureId: asFeatureId('leaf-1'), vertexId: asVertexId('leaf-1-0') }, { lon: 0, lat: 0 }),
      { preview: { lon: 3, lat: 4 } },
    );
    const prims = handlesOf(root, active, { session, selection });
    const dragged = vertexHandles(prims).filter((h) => h.at.lon === 3 && h.at.lat === 4);
    expect(dragged).toHaveLength(1);
    expect(dragged[0]!.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke);
    expect(lines(prims).length).toBeGreaterThan(0);
    for (const l of lines(prims)) {
      expect(l.points.some((p) => p.lon === 3 && p.lat === 4)).toBe(true);
      expect(l.points.some((p) => p.lon === 0 && p.lat === 0)).toBe(false);
    }
    expect(handles(prims).filter((h) => h.handleKind === 'edge')).toHaveLength(0);
  });

  it('previews a point feature drag at the cursor', () => {
    const pt = pointFeature('pt-1', '首都', 50, 30);
    const root: DomainProject = projectOf([
      singleAnchorHistory('pt-1', [pt.feature], createVertexStore([pt.vertex]), 0),
    ]);
    const session = updateDrag(
      beginDrag(
        {
          tool: EDIT_TOOL.VertexMove,
          featureId: asFeatureId('pt-1'),
          vertexId: pt.vertex.id,
        } as const,
        { lon: 50, lat: 30 },
      ),
      { preview: { lon: 70, lat: 35 } },
    );
    const prims = handlesOf(root, 'pt-1', { session });
    expect(vertexHandles(prims).some((h) => h.at.lon === 70 && h.at.lat === 35)).toBe(true);
    const points = prims.filter((p) => p.kind === 'point');
    expect(points.length).toBeGreaterThanOrEqual(1);
  });
});

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);

/**
 * 隣り合う 2 つの四角形が頂点 `shared-v` を共有し、その角で接する。他の頂点は一方だけが参照する。
 * 両方を同じ歴史の錨に入れ、同時に有効にする。
 */
function sharedCornerProject(): DomainProject {
  const shared = createVertex(asVertexId('shared-v'), createCoordinate(10, 0));
  const lVerts = [
    createVertex(asVertexId('lv0'), createCoordinate(0, 0)),
    shared,
    createVertex(asVertexId('lv2'), createCoordinate(10, 10)),
    createVertex(asVertexId('lv3'), createCoordinate(0, 10)),
  ];
  const lRing = createTerritoryRing(asRingId('leaf-L-r'), lVerts.map((v) => v.id));
  const leafL = createLeafFeature(
    asFeatureId('leaf-L'),
    createBasicAttributes('L国', 0, 100),
    COLOR,
    createShape([lRing]),
  );
  const rVerts = [
    shared,
    createVertex(asVertexId('rv1'), createCoordinate(20, 0)),
    createVertex(asVertexId('rv2'), createCoordinate(20, 10)),
    createVertex(asVertexId('rv3'), createCoordinate(10, 10)),
  ];
  const rRing = createTerritoryRing(asRingId('leaf-R-r'), rVerts.map((v) => v.id));
  const leafR = createLeafFeature(
    asFeatureId('leaf-R'),
    createBasicAttributes('R国', 0, 100),
    COLOR,
    createShape([rRing]),
  );
  const store = createVertexStore([...lVerts, ...rVerts]);
  return projectOf([
    singleAnchorHistory('grp', [leafL, leafR], store, 0),
  ]);
}

/** 点列で隣り合う経度の差の最大。閉じ辺は自動では含めない。 */
function maxAdjacentGap(points: readonly { lon: number; lat: number }[]): number {
  let max = 0;
  for (let i = 1; i < points.length; i += 1) {
    max = Math.max(max, Math.abs(points[i]!.lon - points[i - 1]!.lon));
  }
  return max;
}

describe('buildFeatureMovePreviewPrimitives（「動かす」の下書き。裁定 2026-11-01）', () => {
  const ID = asFeatureId('leaf-1');
  const moveSession = (): DragSession =>
    updateDrag(beginDrag({ tool: EDIT_TOOL.FeatureMove, featureId: ID }, { lon: 1, lat: 1 }), {
      preview: { lon: 6, lat: 3 },
    });

  it('輪郭だけを引いた分ずらして描き、頂点の印は 1 つも出さない', () => {
    const { root } = leafProject();
    const prims = buildFeatureMovePreviewPrimitives(root, timePointYear(0), ID, DISPLAY, moveSession());
    expect(handles(prims)).toEqual([]);
    const points = lines(prims).flatMap((l) => l.points);
    expect(points.some((p) => p.lon === 5 && p.lat === 2)).toBe(true);
    expect(points.some((p) => p.lon === 0 && p.lat === 0)).toBe(false);
  });

  it('引いていない・頂点の掴み・別の地物・隠れているときは何も描かない', () => {
    const { root } = leafProject();
    const t = timePointYear(0);
    expect(buildFeatureMovePreviewPrimitives(root, t, ID, DISPLAY, null)).toEqual([]);
    expect(buildFeatureMovePreviewPrimitives(root, t, null, DISPLAY, moveSession())).toEqual([]);
    const vertexDrag = beginDrag(
      { tool: EDIT_TOOL.VertexMove, featureId: ID, vertexId: asVertexId('leaf-1-0') },
      { lon: 0, lat: 0 },
    );
    expect(buildFeatureMovePreviewPrimitives(root, t, ID, DISPLAY, vertexDrag)).toEqual([]);
    expect(
      buildFeatureMovePreviewPrimitives(root, t, asFeatureId('other'), DISPLAY, moveSession()),
    ).toEqual([]);
    const hidden = setIndividualHidden(DEFAULT_FILTER_STATE, ID, true);
    expect(buildFeatureMovePreviewPrimitives(root, t, ID, DISPLAY, moveSession(), hidden)).toEqual([]);
  });
});

describe('buildEditPreviewPrimitives (Fix C #4 — seam-crossing preview outline unwrap)', () => {
  it('unwraps a seam-crossing LINE preview to a continuous run [179,181] (parity with committed)', () => {
    // 経度179と-179の線は、確定した描画では[179, 181]の2度の区間として描かれる。
    // 下書きの輪郭も同じでなければ、358度を回る線になる。
    const va = createVertex(asVertexId('sl-a'), createCoordinate(179, 0));
    const vb = createVertex(asVertexId('sl-b'), createCoordinate(-179, 0));
    const line = createLineFeature(
      asFeatureId('seam-line'),
      createBasicAttributes('日付変更線', 0, 50),
      pointLineColorOf(createColorInfo(true, '#abcdef', '#fedcba', '#012345')),
      [va.id, vb.id],
    );
    const store = createVertexStore([va, vb]);

    const prims = buildEditPreviewPrimitives(line, store);
    const line0 = lines(prims)[0]!;
    // 期待値は、確定した描画と同じ求め方で出す。
    const expected = unwrapLonSequence([179, -179]);
    expect(line0.points.map((p) => p.lon)).toEqual(expected);
    expect(line0.points.map((p) => p.lon)).toEqual([179, 181]);
    expect(line0.points.map((p) => p.lat)).toEqual([0, 0]);
    expect(maxAdjacentGap(line0.points)).toBeLessThanOrEqual(180);
  });

  it('leaves a NON-seam LINE preview unchanged (identity)', () => {
    const va = createVertex(asVertexId('nl-a'), createCoordinate(10, 20));
    const vb = createVertex(asVertexId('nl-b'), createCoordinate(30, 25));
    const line = createLineFeature(
      asFeatureId('plain-line'),
      createBasicAttributes('線', 0, 50),
      pointLineColorOf(createColorInfo(true, '#abcdef', '#fedcba', '#012345')),
      [va.id, vb.id],
    );
    const store = createVertexStore([va, vb]);
    const line0 = lines(buildEditPreviewPrimitives(line, store))[0]!;
    expect(line0.points.map((p) => p.lon)).toEqual([10, 30]);
    expect(line0.points.map((p) => p.lat)).toEqual([20, 25]);
  });

  it('unwraps a seam-crossing LEAF ring preview into a continuous closed outline', () => {
    // 経度170と-170にまたがる四角は、確定した描画では閉じ辺も含めて連続した輪郭になる。
    // 下書きの輪郭も同じでなければ、辺ごとに約340度を回る。
    const rv = [
      createVertex(asVertexId('sr-0'), createCoordinate(170, 0)),
      createVertex(asVertexId('sr-1'), createCoordinate(-170, 0)),
      createVertex(asVertexId('sr-2'), createCoordinate(-170, 10)),
      createVertex(asVertexId('sr-3'), createCoordinate(170, 10)),
    ];
    const ring = createTerritoryRing(asRingId('sr-r'), rv.map((v) => v.id));
    const leaf = createLeafFeature(
      asFeatureId('seam-leaf'),
      createBasicAttributes('環礁', 0, 100),
      createColorInfo(true, '#102030', '#405060', '#708090'),
      createShape([ring]),
    );
    const store = createVertexStore(rv);

    const line0 = lines(buildEditPreviewPrimitives(leaf, store))[0]!;
    // 閉じ辺も含め、どの辺も連続していること。
    expect(maxAdjacentGap(line0.points)).toBeLessThanOrEqual(180);
    const unwrapped = unwrapRingClosed(rv.map((v) => v.coordinate));
    const expectedLons = [...unwrapped.map((c) => c.lon), unwrapped[0]!.lon];
    expect(line0.points.map((p) => p.lon)).toEqual(expectedLons);
    expect(line0.points[0]).toEqual(line0.points[line0.points.length - 1]);
    expect(line0.points.map((p) => p.lat)).toEqual([0, 0, 10, 10, 0]);
  });

  it('leaves a NON-seam LEAF ring preview unchanged (identity, still closed)', () => {
    const { leaf } = leafProject(); // square (0,0)-(10,10), no seam crossing
    const store = createVertexStore(leaf.vertices);
    const line0 = lines(buildEditPreviewPrimitives(leaf.feature, store))[0]!;
    const rawLons = leaf.vertices.map((v) => v.coordinate.lon);
    expect(line0.points.map((p) => p.lon)).toEqual([...rawLons, rawLons[0]]);
    expect(maxAdjacentGap(line0.points)).toBeLessThanOrEqual(180);
  });
});

describe('buildActiveFeatureHandlePrimitives (FR-30 shared-vertex visual)', () => {
  it('fills the SHARED vertex handle with sharedVertexFill; non-shared with vertexFill', () => {
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-L');
    const vh = vertexHandles(prims);
    expect(vh).toHaveLength(4);
    const sharedHandle = vh.find((h) => h.at.lon === 10 && h.at.lat === 0)!;
    expect(sharedHandle.fill).toBe(DEFAULT_EDIT_HANDLE_STYLE.sharedVertexFill);
    for (const h of vh) {
      if (h.at.lon === 10 && h.at.lat === 0) continue;
      expect(h.fill).toBe(DEFAULT_EDIT_HANDLE_STYLE.vertexFill);
    }
  });

  it('draws every vertex with the normal fill when the active feature shares nothing', () => {
    const { root } = leafProject(); // a lone square, no sharing
    const prims = handlesOf(root, 'leaf-1');
    const vh = vertexHandles(prims);
    expect(vh).toHaveLength(4);
    for (const h of vh) {
      expect(h.fill).toBe(DEFAULT_EDIT_HANDLE_STYLE.vertexFill);
    }
  });

  it('marks the shared vertex from the NEIGHBOUR feature\'s perspective too (symmetry)', () => {
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-R');
    const vh = vertexHandles(prims);
    const sharedHandle = vh.find((h) => h.at.lon === 10 && h.at.lat === 0)!;
    expect(sharedHandle.fill).toBe(DEFAULT_EDIT_HANDLE_STYLE.sharedVertexFill);
  });
});

// 選択状態が見えなかった原因は、選択した頂点の集合を受け取らず、塗りの種類が共有と通常の 2 通りしか
// 無かったこと。塗りと輪の組み合わせで、非選択・選択・共有かつ選択・ドラッグ中が区別できることを
// 確認する。

describe('buildActiveFeatureHandlePrimitives (FR-80/82 selected-vertex highlight)', () => {
  it('rings ONLY the selected vertex handles; the rest stay ringless', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', {
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0')]) },
    });
    const vh = vertexHandles(prims);
    expect(vh).toHaveLength(4);
    const ringed = vh.filter((h) => h.ring !== undefined);
    expect(ringed).toHaveLength(1);
    // leaf-1-0 is the (0,0) corner of the square fixture.
    expect(ringed[0]!.at).toEqual({ lon: 0, lat: 0 });
    expect(ringed[0]!.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke);
  });

  it('keeps 共有 (fill) and 選択 (ring) simultaneously readable on one vertex', () => {
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-L', {
      selection: { selectedVertexIds: new Set([asVertexId('shared-v')]) },
    });
    const sharedHandle = vertexHandles(prims).find((h) => h.at.lon === 10 && h.at.lat === 0)!;
    expect(sharedHandle.fill).toBe(DEFAULT_EDIT_HANDLE_STYLE.sharedVertexFill);
    expect(sharedHandle.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke);
  });

  it('rings the LIVE-dragged vertex with the dragging style even without a selection set', () => {
    const { root } = leafProject();
    let session: DragSession = beginDrag(
      {
        tool: EDIT_TOOL.VertexMove,
        featureId: asFeatureId('leaf-1'),
        vertexId: asVertexId('leaf-1-0'),
      } as const,
      { lon: 0, lat: 0 },
    );
    session = updateDrag(session, { preview: { lon: 3, lat: 4 } });
    const prims = handlesOf(root, 'leaf-1', { session });
    const vh = vertexHandles(prims);
    const dragged = vh.find((h) => h.at.lon === 3 && h.at.lat === 4)!;
    expect(dragged.ring).toEqual({
      radiusPx:
        DEFAULT_EDIT_HANDLE_STYLE.vertexRadiusPx + DEFAULT_EDIT_HANDLE_STYLE.draggingRing.gapPx,
      stroke: DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke,
      widthPx: DEFAULT_EDIT_HANDLE_STYLE.draggingRing.widthPx,
    });
    expect(vh.filter((h) => h.ring !== undefined)).toHaveLength(1);
  });

  it('shows the DRAGGING style (not the selected one) for a vertex that is both', () => {
    const { root } = leafProject();
    const session = beginDrag(
      {
        tool: EDIT_TOOL.VertexMove,
        featureId: asFeatureId('leaf-1'),
        vertexId: asVertexId('leaf-1-0'),
      } as const,
      { lon: 0, lat: 0 },
    );
    const prims = handlesOf(root, 'leaf-1', {
      session,
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0'), asVertexId('leaf-1-1')]) },
    });
    const vh = vertexHandles(prims);
    const dragged = vh.find((h) => h.at.lon === 0 && h.at.lat === 0)!;
    const merelySelected = vh.find((h) => h.at.lon === 10 && h.at.lat === 0)!;
    expect(dragged.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke);
    expect(merelySelected.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke);
  });

  it('rings a multi-vertex simultaneous drag supplied by the caller (FR-80 同時移動)', () => {
    const { root } = leafProject();
    const both = new Set([asVertexId('leaf-1-0'), asVertexId('leaf-1-1')]);
    const prims = handlesOf(root, 'leaf-1', {
      selection: { selectedVertexIds: both, draggingVertexIds: both },
    });
    const ringed = vertexHandles(prims).filter((h) => h.ring !== undefined);
    expect(ringed).toHaveLength(2);
    for (const h of ringed) {
      expect(h.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke);
    }
  });

  it('rings EVERY vertex a LIVE multi-vertex session is moving, at its preview position (FR-80)', () => {
    const { root } = leafProject();
    // 掴んだのは leaf-1-0 (0,0)、随伴は leaf-1-3 (0,10)。プレビュー (3,4) ⇒ 変位 (+3,+4)。
    const session = updateDrag(
      beginDrag(
        {
          tool: EDIT_TOOL.VertexMove,
          featureId: asFeatureId('leaf-1'),
          vertexId: asVertexId('leaf-1-0'),
          companionVertexIds: new Set([asVertexId('leaf-1-3')]),
        } as const,
        { lon: 0, lat: 0 },
      ),
      { preview: { lon: 3, lat: 4 } },
    );
    const prims = handlesOf(root, 'leaf-1', { session });
    const vh = vertexHandles(prims);
    const ringed = vh.filter((h) => h.ring !== undefined);
    expect(ringed).toHaveLength(2);
    for (const h of ringed) {
      expect(h.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke);
    }
    expect(ringed.map((h) => ({ lon: h.at.lon, lat: h.at.lat })).sort((a, b) => a.lat - b.lat))
      .toEqual([
        { lon: 3, lat: 4 },
        { lon: 3, lat: 14 },
      ]);
    expect(vh.filter((h) => h.ring === undefined).map((h) => ({ lon: h.at.lon, lat: h.at.lat })))
      .toEqual(
        expect.arrayContaining([
          { lon: 10, lat: 0 },
          { lon: 10, lat: 10 },
        ]),
      );
  });

  it('ignores selected ids that belong to another feature (no phantom rings)', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', {
      selection: { selectedVertexIds: new Set([asVertexId('someone-elses-vertex')]) },
    });
    for (const h of vertexHandles(prims)) expect(h.ring).toBeUndefined();
  });
});

// 頂点の id は全体で共通で、共有頂点は隣の地物も同じ id を参照する。そのため形だけでは「自分の
// 頂点か」が分からず、隣で選んだ共有頂点にも輪が付いてしまう。
describe('buildActiveFeatureHandlePrimitives (FR-81 選択 owner の照合)', () => {
  it('does NOT ring a SHARED vertex whose selection belongs to the NEIGHBOUR feature', () => {
    // 所有者のRを隠してLだけを描くので、輪が出ればL側に付いた誤りだと分かる。
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-L', {
      filter: setIndividualHidden(DEFAULT_FILTER_STATE, asFeatureId('leaf-R'), true),
      selection: {
        selectedVertexIds: new Set([asVertexId('shared-v')]),
        ownerFeatureId: asFeatureId('leaf-R'), // …but the selection belongs to R
      },
    });
    const vh = vertexHandles(prims);
    expect(vh.length).toBeGreaterThan(0); // L's handles are drawn…
    for (const h of vh) expect(h.ring).toBeUndefined();
  });

  it('rings a shared vertex ONCE — on the owner, not on both features', () => {
    // 両方の地物が描かれ、同じ位置(10,0)にハンドルを持つ。所有者を見ないと、
    // 選んでいない側にも輪が付いて2つになる。
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-L', {
      selection: { selectedVertexIds: new Set([asVertexId('shared-v')]), ownerFeatureId: asFeatureId('leaf-R') },
    });
    const ringed = vertexHandles(prims).filter((h) => h.ring !== undefined);
    expect(ringed).toHaveLength(1);
    expect(ringed[0]!.at).toEqual({ lon: 10, lat: 0 });
  });

  it('DOES ring the same shared vertex when the selection belongs to the ACTIVE feature', () => {
    // 上の検査と対で、共有頂点を一律に消すのではなく、所有者の一致で判定することを示す。
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-L', {
      selection: { selectedVertexIds: new Set([asVertexId('shared-v')]), ownerFeatureId: asFeatureId('leaf-L') },
    });
    const ringed = vertexHandles(prims).filter((h) => h.ring !== undefined);
    expect(ringed).toHaveLength(1);
    expect(ringed[0]!.at).toEqual({ lon: 10, lat: 0 });
  });
});

// 当たり判定は描かれた全ての地物の頂点を返し、選んでいる地物は昇格させない。そのため最初に頂点を
// 直接選ぶと、選んでいる地物が無く所有者だけがある状態になり、この処理が何も返さず選択が
// 見えなかった。
describe('buildActiveFeatureHandlePrimitives (FR-82 頂点選択コンテキスト地物)', () => {
  it('draws the OWNER\'s ringed vertex handles even with NO active feature', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, null, {
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0')]), ownerFeatureId: asFeatureId('leaf-1') },
    });
    const vh = vertexHandles(prims);
    expect(vh).toHaveLength(4);
    const ringed = vh.filter((h) => h.ring !== undefined);
    expect(ringed).toHaveLength(1);
    expect(ringed[0]!.at).toEqual({ lon: 0, lat: 0 });
    expect(ringed[0]!.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke);
  });

  it('draws NO edge handles for the context owner (FR-87 は active 地物だけが掴める)', () => {
    // 辺の中点は選んでいる地物だけがつかめるので、そうでない所有者に描くとつかめない印になる。
    const { root } = leafProject();
    const prims = handlesOf(root, null, {
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0')]), ownerFeatureId: asFeatureId('leaf-1') },
    });
    expect(handles(prims).filter((h) => h.handleKind === 'edge')).toHaveLength(0);
  });

  it('draws BOTH the active feature (edges included) and the context owner', () => {
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-L', {
      selection: {
        selectedVertexIds: new Set([asVertexId('rv1')]), // R の (20,0) を選択
        ownerFeatureId: asFeatureId('leaf-R'),
      },
    });
    expect(handles(prims).filter((h) => h.handleKind === 'edge').length).toBeGreaterThan(0);
    const ringed = vertexHandles(prims).filter((h) => h.ring !== undefined);
    expect(ringed).toHaveLength(1);
    expect(ringed[0]!.at).toEqual({ lon: 20, lat: 0 });
  });

  it('FR-113: a context owner HIDDEN by the display filter draws nothing', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, null, {
      filter: setIndividualHidden(DEFAULT_FILTER_STATE, asFeatureId('leaf-1'), true),
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0')]), ownerFeatureId: asFeatureId('leaf-1') },
    });
    expect(prims).toHaveLength(0);
  });

  it('an owner WITHOUT any selected vertex adds nothing (no second handle set)', () => {
    const root = sharedCornerProject();
    const withOwner = handlesOf(root, 'leaf-L', {
      selection: { selectedVertexIds: new Set(), ownerFeatureId: asFeatureId('leaf-R') },
    });
    const plain = handlesOf(root, 'leaf-L');
    expect(withOwner).toEqual(plain);
  });
});

// 上限が抑えるのは全頂点の印だけで、選択済みとドラッグ中は上限に関係なく常に表示する
// 決まりになっている。輪をハンドルの描画に含めたため、その決まりと食い違い、つかめるのに手応えが
// 無くなっていた。
describe('buildActiveFeatureHandlePrimitives (FR-110 cap は選択リングを巻き込まない)', () => {
  it('keeps the SELECTED vertex handle (ringed) while capping all the others', () => {
    const { root } = leafProject(); // 4 頂点
    const prims = handlesOf(root, 'leaf-1', {
      cap: 1, // 4 > 1 → FR-79 相当の全頂点ハンドルは抑制
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0')]), ownerFeatureId: asFeatureId('leaf-1') },
    });
    const vh = vertexHandles(prims);
    expect(vh).toHaveLength(1);
    expect(vh[0]!.at).toEqual({ lon: 0, lat: 0 });
    expect(vh[0]!.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke);
    expect(handles(prims).filter((h) => h.handleKind === 'edge')).toHaveLength(0);
    expect(lines(prims)).toHaveLength(0);
  });
});

// 点線にする地物の判定は `classifyFeatureHighlights` に一本化する。
describe('buildActiveFeatureHandlePrimitives (FR-82 点線アウトライン)', () => {
  function dashed(prims: readonly { kind: string }[]): LinePrimitive[] {
    return lines(prims).filter((l) => l.dashPx !== undefined);
  }

  it('アクティブ地物なし + 頂点選択オーナー → そのオーナーの輪郭が点線で描かれる', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, null, {
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0')]), ownerFeatureId: asFeatureId('leaf-1') },
    });
    const outline = dashed(prims);
    expect(outline).toHaveLength(1);
    // 閉じた四角形の輪郭 (4 頂点 + 閉じ点)。
    expect(outline[0]!.points).toHaveLength(5);
    expect(outline[0]!.points[0]).toEqual(outline[0]!.points[4]);
    expect(outline[0]!.dashPx).toEqual(DEFAULT_CONTEXT_OUTLINE_STYLE.dashPx);
    expect(outline[0]!.stroke).toBe(DEFAULT_CONTEXT_OUTLINE_STYLE.stroke);
    // 輪郭はハンドルより先（下）に描く。
    const firstHandle = prims.findIndex((p) => p.kind === 'handle');
    const outlineAt = prims.findIndex((p) => p.kind === 'line');
    expect(outlineAt).toBeGreaterThanOrEqual(0);
    expect(outlineAt).toBeLessThan(firstHandle);
  });

  it('オーナー == アクティブ地物 → 点線は出ない (合成規則: 選択スタイル優先)', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', {
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0')]), ownerFeatureId: asFeatureId('leaf-1') },
    });
    expect(dashed(prims)).toHaveLength(0);
    expect(lines(prims)).toHaveLength(0);
  });

  it('アクティブ L + オーナー R → 点線は R だけを囲む (L はアクティブ表示のまま)', () => {
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-L', {
      selection: { selectedVertexIds: new Set([asVertexId('rv1')]), ownerFeatureId: asFeatureId('leaf-R') },
    });
    const outline = dashed(prims);
    expect(outline).toHaveLength(1);
    // R の四隅 (10,0),(20,0),(20,10),(10,10) — L の (0,0) は含まれない。
    const lons = outline[0]!.points.map((p) => p.lon);
    expect(Math.min(...lons)).toBe(10);
    expect(Math.max(...lons)).toBe(20);
  });

  // 同じ地物の中で輪郭を先に積むだけでは、画面全体の順序は決まらない。所有者の点線が
  // 選んでいる地物のハンドルの後ろに積まれると、共有する境界の上でハンドルを覆ってしまう。
  it('点線は A のハンドルより下 — 輪郭群はフレーム全体でハンドル群より先に積まれる', () => {
    const root = sharedCornerProject();
    const prims = handlesOf(root, 'leaf-L', {
      selection: {
        selectedVertexIds: new Set([asVertexId('shared-v')]), // 共有境界上の頂点
        ownerFeatureId: asFeatureId('leaf-R'), // B = コンテキスト地物
      },
    });
    expect(dashed(prims)).toHaveLength(1);
    expect(lastIndexOfKind(prims, 'line')).toBeLessThan(
      prims.findIndex((p) => p.kind === 'handle'),
    );
  });

  it('ライブドラッグ中のプレビュー輪郭も B のハンドルより下に敷かれる', () => {
    // 下書きの輪郭も点線も形をなぞる線なので、どちらもつかめる点の下に描く。
    const root = sharedCornerProject();
    const session = updateDrag(
      beginDrag(
        {
          tool: EDIT_TOOL.VertexMove,
          featureId: asFeatureId('leaf-L'),
          vertexId: asVertexId('lv0'),
        } as const,
        { lon: 0, lat: 0 },
      ),
      { preview: { lon: -3, lat: -4 } },
    );
    const prims = handlesOf(root, 'leaf-L', {
      session,
      selection: { selectedVertexIds: new Set([asVertexId('rv1')]), ownerFeatureId: asFeatureId('leaf-R') },
    });
    expect(lines(prims)).toHaveLength(2);
    expect(dashed(prims)).toHaveLength(1);
    expect(lastIndexOfKind(prims, 'line')).toBeLessThan(
      prims.findIndex((p) => p.kind === 'handle'),
    );
  });

  // 強調で淡くなるのは地物の本体だけで、ハンドル・選択の輪・点線は対象外とする。
  // 当たり判定は見えているかどうかで決まり濃さでは決まらないため、淡い地物の頂点もつかめる。
  // その手応えまで淡くすると、どの地物をつかんでいるか見えなくなる。
  it('強調フィルタで dim されたオーナーでも点線とハンドルはフル濃度のまま', () => {
    const root = sharedCornerProject();
    // Lを強調するので、Rは淡く描かれる側になる。
    const emphasized = setFeatureEmphasized(
      DEFAULT_FILTER_STATE,
      asFeatureId('leaf-L'),
      true,
    );
    const prims = handlesOf(root, null, {
      filter: emphasized,
      selection: { selectedVertexIds: new Set([asVertexId('rv1')]), ownerFeatureId: asFeatureId('leaf-R') },
    });
    const outline = dashed(prims);
    expect(outline).toHaveLength(1);
    expect(outline[0]!.stroke).toBe(DEFAULT_CONTEXT_OUTLINE_STYLE.stroke);
    expect(outline[0]!.widthPx).toBe(DEFAULT_CONTEXT_OUTLINE_STYLE.widthPx);
    const ringed = vertexHandles(prims).filter((h) => h.ring !== undefined);
    expect(ringed).toHaveLength(1);
    expect(ringed[0]!.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke);
  });

  it('FR-110 cap を超えたオーナーでも点線アウトラインは残る (cap は頂点ハンドルの門)', () => {
    // 上限は頂点の数に比例するハンドルを抑えるためのもので、地物ごとに1本の輪郭は対象外。
    // 輪郭まで消すと、どの地物の頂点をつかんでいるか見えなくなる。
    const { root } = leafProject();
    const prims = handlesOf(root, null, {
      cap: 1, // 4 > 1
      selection: { selectedVertexIds: new Set([asVertexId('leaf-1-0')]), ownerFeatureId: asFeatureId('leaf-1') },
    });
    expect(dashed(prims)).toHaveLength(1);
    expect(vertexHandles(prims)).toHaveLength(1);
  });

  it('点情報のオーナーには点線を出さない (輪郭が無い — リングだけが状態を語る)', () => {
    const pt = pointFeature('pt-1', '首都', 50, 30);
    const root: DomainProject = projectOf([
      singleAnchorHistory('pt-1', [pt.feature], createVertexStore([pt.vertex]), 0),
    ]);
    const prims = handlesOf(root, null, {
      selection: { selectedVertexIds: new Set([pt.vertex.id]), ownerFeatureId: asFeatureId('pt-1') },
    });
    expect(lines(prims)).toHaveLength(0);
    expect(vertexHandles(prims).filter((h) => h.ring !== undefined)).toHaveLength(1);
  });
});

describe('buildContextOutlinePrimitives (FR-82 輪郭トレースは preview と同じ単一源)', () => {
  it('線情報を点線の折れ線としてトレースする', () => {
    const va = createVertex(asVertexId('cl-a'), createCoordinate(10, 20));
    const vb = createVertex(asVertexId('cl-b'), createCoordinate(30, 25));
    const line = createLineFeature(
      asFeatureId('ctx-line'),
      createBasicAttributes('線', 0, 50),
      pointLineColorOf(createColorInfo(true, '#abcdef', '#fedcba', '#012345')),
      [va.id, vb.id],
    );
    const out = lines(buildContextOutlinePrimitives(line, createVertexStore([va, vb])));
    expect(out).toHaveLength(1);
    expect(out[0]!.points.map((p) => p.lon)).toEqual([10, 30]);
    expect(out[0]!.dashPx).toEqual(DEFAULT_CONTEXT_OUTLINE_STYLE.dashPx);
  });

  it('シームを跨ぐ環も preview と同一の連続化を通す (単一真実源)', () => {
    const rv = [
      createVertex(asVertexId('cs-0'), createCoordinate(170, 0)),
      createVertex(asVertexId('cs-1'), createCoordinate(-170, 0)),
      createVertex(asVertexId('cs-2'), createCoordinate(-170, 10)),
      createVertex(asVertexId('cs-3'), createCoordinate(170, 10)),
    ];
    const ring = createTerritoryRing(asRingId('cs-r'), rv.map((v) => v.id));
    const leaf = createLeafFeature(
      asFeatureId('ctx-seam-leaf'),
      createBasicAttributes('環礁', 0, 100),
      COLOR,
      createShape([ring]),
    );
    const store = createVertexStore(rv);
    const outline = lines(buildContextOutlinePrimitives(leaf, store))[0]!;
    const preview = lines(buildEditPreviewPrimitives(leaf, store))[0]!;
    // 同じ求め方なので点列は同じで、違うのは点線かどうかだけ。
    expect(outline.points).toEqual(preview.points);
    expect(maxAdjacentGap(outline.points)).toBeLessThanOrEqual(180);
  });

  it('点情報は輪郭を持たないので何も出さない (教訓 5.18 非存在は描画指示に現れない)', () => {
    const pt = pointFeature('ctx-pt', '首都', 50, 30);
    expect(
      buildContextOutlinePrimitives(pt.feature, createVertexStore([pt.vertex])),
    ).toEqual([]);
  });
});

// 辺に頂点を足すドラッグでは、新しい頂点は地物の頂点の一覧に入っていない。そのため一覧だけを
// 見ると、ドラッグしている間、新しい頂点のハンドルも下書きの輪郭の追従も表示されなかった。
describe('buildActiveFeatureHandlePrimitives (FR-87 EdgeAdd の新頂点プレビュー)', () => {
  function edgeAddSession(): DragSession {
    return updateDrag(
      beginDrag(
        {
          tool: EDIT_TOOL.EdgeAdd,
          featureId: asFeatureId('leaf-1'),
          ringId: asRingId('leaf-1-r'),
          startVertexId: asVertexId('leaf-1-0'),
          endVertexId: asVertexId('leaf-1-1'),
          newVertexId: asVertexId('leaf-1-new'),
        } as const,
        { lon: 5, lat: 0 },
      ),
      { preview: { lon: 5, lat: -4 } },
    );
  }

  it('gives the in-flight new vertex a handle at the cursor with the DRAGGING ring', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', { session: edgeAddSession() });
    const vh = vertexHandles(prims);
    expect(vh).toHaveLength(5); // 4 committed + the one being born
    const born = vh.find((h) => h.at.lon === 5 && h.at.lat === -4);
    expect(born).toBeDefined();
    expect(born!.ring!.stroke).toBe(DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke);
    expect(vh.filter((h) => h.ring !== undefined)).toHaveLength(1);
  });

  it('routes the preview OUTLINE through the new vertex (geometry follows the cursor)', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', { session: edgeAddSession() });
    const outline = lines(prims);
    expect(outline).toHaveLength(1);
    expect(outline[0]!.points.some((p) => p.lon === 5 && p.lat === -4)).toBe(true);
  });

  it('B71: 共有辺の隣の輪郭も下書きで一緒に曲がる（ハンドルは出さない）', () => {
    const color = createColorInfo(true, '#102030', '#405060', '#708090');
    const v = (id: string, lon: number, lat: number) => createVertex(asVertexId(id), createCoordinate(lon, lat));
    const aBl = v('a-bl', 0, 0); const aTl = v('a-tl', 0, 10);
    const svBot = v('sv-bot', 10, 0); const svTop = v('sv-top', 10, 10);
    const bBr = v('b-br', 20, 0); const bTr = v('b-tr', 20, 10);
    const a = createLeafFeature(asFeatureId('leaf-a'), createBasicAttributes('A国', 0, 100), color,
      createShape([createTerritoryRing(asRingId('leaf-a-r'), [aBl.id, svBot.id, svTop.id, aTl.id])]));
    const b = createLeafFeature(asFeatureId('leaf-b'), createBasicAttributes('B国', 0, 100), color,
      createShape([createTerritoryRing(asRingId('leaf-b-r'), [svBot.id, bBr.id, bTr.id, svTop.id])]));
    const root: DomainProject = projectOf([singleAnchorHistory('leaf-a', [a, b], createVertexStore([aBl, aTl, svBot, svTop, bBr, bTr]), 0)]);
    const session = updateDrag(
      beginDrag({
        tool: EDIT_TOOL.EdgeAdd, featureId: asFeatureId('leaf-a'), ringId: asRingId('leaf-a-r'),
        startVertexId: asVertexId('sv-bot'), endVertexId: asVertexId('sv-top'),
        newVertexId: asVertexId('reserved'),
      } as const, { lon: 10, lat: 5 }),
      { preview: { lon: 15, lat: 5 } },
    );
    const prims = handlesOf(root, 'leaf-a', { session });
    const throughPreview = lines(prims).filter((l) => l.points.some((pt) => pt.lon === 15 && pt.lat === 5));
    expect(throughPreview).toHaveLength(2);
    // Bの頂点ハンドルは出さない（出すのはAの4頂点と生まれる頂点だけ）。
    expect(vertexHandles(prims)).toHaveLength(5);
  });

  it('leaves the record UNCHANGED for a stale edge (no half insert, 教訓 5.18)', () => {
    const { root } = leafProject();
    const stale = updateDrag(
      beginDrag(
        {
          tool: EDIT_TOOL.EdgeAdd,
          featureId: asFeatureId('leaf-1'),
          ringId: asRingId('leaf-1-r'),
          startVertexId: asVertexId('leaf-1-0'),
          endVertexId: asVertexId('leaf-1-2'), // not adjacent
          newVertexId: asVertexId('leaf-1-new'),
        } as const,
        { lon: 5, lat: 5 },
      ),
      { preview: { lon: 6, lat: 6 } },
    );
    const prims = handlesOf(root, 'leaf-1', { session: stale });
    expect(vertexHandles(prims)).toHaveLength(4);
    expect(vertexHandles(prims).some((h) => h.ring !== undefined)).toBe(false);
  });
});

// 上限は、視野内の頂点の数と比べる。視野を渡すと視野外のハンドルは作られず、
// 大きな地物も近づけば編集できる。視野が無ければ全数で数える。
describe('buildActiveFeatureHandlePrimitives (FR-110 視野内カウント HandleView)', () => {
  // 画面100×100・10px/度・中心(0,0)では、余白±32px込みで頂点は(0,0)だけが内。
  // 辺の中点は(5,0)と(0,5)の2つが内。
  const VIEW = {
    camera: { centerLon: 0, centerLat: 0, zoom: 10 },
    viewport: { widthCss: 100, heightCss: 100, devicePixelRatio: 1 },
  };

  it('view があると視野内のハンドルだけが生成される', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', { view: VIEW });
    expect(vertexHandles(prims)).toHaveLength(1);
    expect(handles(prims)).toHaveLength(3); // 頂点1 + 辺中点2
  });

  it('cap は視野内個数に掛かる: 総頂点数 > cap でも視野内 <= cap なら描画される', () => {
    const { root } = leafProject(); // 総頂点 4
    const prims = handlesOf(root, 'leaf-1', {
      cap: 2, // 4 > 2 だが視野内は 1
      view: VIEW,
    });
    expect(vertexHandles(prims)).toHaveLength(1);
    const without = handlesOf(root, 'leaf-1', { cap: 2 });
    expect(handles(without)).toHaveLength(0);
  });

  it('視野内個数が cap を超えたら従来どおり全抑制 (しきい値であって先頭 N ではない)', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', {
      cap: 0, // 視野内 1 > 0
      view: VIEW,
    });
    expect(handles(prims)).toHaveLength(0);
  });

  it('選択済み頂点は視野外でも生き残る (常時スタイル契約は視野フィルタより優先)', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', {
      selection: {
        // (10,10) = 視野外の頂点を選択
        selectedVertexIds: new Set([asVertexId('leaf-1-2')]),
        ownerFeatureId: asFeatureId('leaf-1'),
      },
      view: VIEW,
    });
    expect(
      vertexHandles(prims).some((h) => h.at.lon === 10 && h.at.lat === 10),
    ).toBe(true);
    expect(vertexHandles(prims)).toHaveLength(2); // 視野内 1 + 選択済み視野外 1
  });

  it('ワールドラップ: 1 周先のカメラからも同じ頂点が視野内と判定される (FR-07)', () => {
    const { root } = leafProject();
    const prims = handlesOf(root, 'leaf-1', {
      view: {
        camera: { centerLon: 360, centerLat: 0, zoom: 10 },
        viewport: { widthCss: 100, heightCss: 100, devicePixelRatio: 1 },
      },
    });
    expect(vertexHandles(prims)).toHaveLength(1);
  });
});
