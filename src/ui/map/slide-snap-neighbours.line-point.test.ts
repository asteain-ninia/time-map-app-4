// バグ狩り 2026-11-08 の 4 回目 1-1 — 国や地方の面の上にある線・点は、
// 「頂点」の道具で頂点を動かせず、線の辺の中点から頂点も足せなかった。
//
// 原因: 頂点を引く間の「隣の面の中へ入れない」判定（FR-28。`createNeighboursQuery` が返す面の辺と
// 面の多角形を `constrainSlide` が使う）が、引いている頂点の持ち主が線・点でも面と同じに効いていた。
// 押した点がもう面の内側にあるので、`constrainSlide` は「始点はいつも外」の前提が崩れたときの
// 逃げ道（始点に止める）を取り、0px で止めていた。要件 FR-29 は「線情報・点情報は面情報と重なって
// よく、線・点に排他性はない」。
//
// 決めたこと: 線・点の頂点を引く（辺から足す）ときは、面の縁で止める拘束をかけない。ただし引く頂点が
// 面の頂点と共有されている（吸着で共有にした）なら、引くと面の境界も動くので、面の側から引くのと同じ
// 拘束を残す（FR-28 は動く面の境界に対して成り立たなければならない）。辺から足す頂点は、その辺を面も
// 持っている（両端を面と共有している）なら、確定で面の輪にも入る（`applyEdgeInsertToHistories`）ので、
// 同じく拘束を残す。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature, createLineFeature, createPointFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import type { DomainProject } from '../../domain/persistence/index';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, singleAnchorHistory } from '../../domain/persistence/fixtures';
import { beginDrag, constrainSlide, EDIT_TOOL, type DragSession } from '../../domain/editing';

import { createNeighboursQuery } from './slide-snap-neighbours';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

/**
 * 面 A（[0,20]²）の内側に、線 L（(5,10)→(15,10)）と点 P（(10,5)）がある。`shared` のときは、線の
 * 2 本目の頂点を A の右上の角 (20,20) と共有させる（線は (5,10)→(20,20)）。隣に面 B（[22,42]×[0,20]）。
 */
function project(options: { readonly shared?: boolean; readonly lineOnEdge?: boolean } = {}): DomainProject {
  const a0 = createVertex(asVertexId('a-0'), createCoordinate(0, 0));
  const a1 = createVertex(asVertexId('a-1'), createCoordinate(20, 0));
  const a2 = createVertex(asVertexId('a-2'), createCoordinate(20, 20));
  const a3 = createVertex(asVertexId('a-3'), createCoordinate(0, 20));
  const b0 = createVertex(asVertexId('b-0'), createCoordinate(22, 0));
  const b1 = createVertex(asVertexId('b-1'), createCoordinate(42, 0));
  const b2 = createVertex(asVertexId('b-2'), createCoordinate(42, 20));
  const b3 = createVertex(asVertexId('b-3'), createCoordinate(22, 20));
  const l0 = createVertex(asVertexId('l-0'), createCoordinate(5, 10));
  const l1 = createVertex(asVertexId('l-1'), createCoordinate(15, 10));
  const p0 = createVertex(asVertexId('p-0'), createCoordinate(10, 5));
  const a = createLeafFeature(
    asFeatureId('leaf-a'),
    createBasicAttributes('A国', 0, 100),
    COLOR,
    createShape([createTerritoryRing(asRingId('leaf-a-r'), [a0.id, a1.id, a2.id, a3.id])]),
  );
  const b = createLeafFeature(
    asFeatureId('leaf-b'),
    createBasicAttributes('B国', 0, 100),
    COLOR,
    createShape([createTerritoryRing(asRingId('leaf-b-r'), [b0.id, b1.id, b2.id, b3.id])]),
  );
  const lineIds = options.lineOnEdge
    ? [a1.id, a2.id] // A の右の辺の上を通る線（両端を A と共有）。
    : options.shared
      ? [l0.id, a2.id]
      : [l0.id, l1.id];
  const line = createLineFeature(asFeatureId('line-l'), createBasicAttributes('街道', 0, 100), COLOR, lineIds);
  const point = createPointFeature(asFeatureId('point-p'), createBasicAttributes('都市', 0, 100), COLOR, p0.id);
  return {
    histories: [
      singleAnchorHistory(
        'leaf-a',
        [a, b, line, point],
        createVertexStore([a0, a1, a2, a3, b0, b1, b2, b3, l0, l1, p0]),
        0,
      ),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

/** edit-session-adapter.applyMove と同じ順で 1 コマぶんの滑りを計算する。 */
function slideOneFrame(root: DomainProject, session: DragSession, target: { lon: number; lat: number }) {
  const query = createNeighboursQuery({
    getRoot: () => root,
    getTime: () => timePointYear(0),
    snapWorldMargin: () => 1,
  });
  const neighbours = query(target, session);
  const slid = constrainSlide({
    start: session.start,
    target,
    edges: neighbours.edges,
    candidates: neighbours.candidates,
    ...(neighbours.containment !== undefined ? { containment: neighbours.containment } : {}),
  });
  return { neighbours, slid };
}

function vertexDrag(featureId: string, vertexId: string, at: { lon: number; lat: number }): DragSession {
  return beginDrag(
    { tool: EDIT_TOOL.VertexMove, featureId: asFeatureId(featureId), vertexId: asVertexId(vertexId) },
    at,
  );
}

describe('1-1: 面の上にある線・点の頂点は、面の縁で止めずに引ける（FR-29）', () => {
  it('面の内側にある線の頂点を引くと、引いた先まで動く', () => {
    const { slid } = slideOneFrame(project(), vertexDrag('line-l', 'l-1', { lon: 15, lat: 10 }), {
      lon: 15,
      lat: 14,
    });
    expect(slid.position).toEqual({ lon: 15, lat: 14 });
    expect(slid.collided).toBe(false);
  });

  it('面の内側にある点を「頂点」の道具で引くと、引いた先まで動く', () => {
    const { slid } = slideOneFrame(project(), vertexDrag('point-p', 'p-0', { lon: 10, lat: 5 }), {
      lon: 10,
      lat: 9,
    });
    expect(slid.position).toEqual({ lon: 10, lat: 9 });
  });

  it('線の頂点は、面の縁を越えて隣の面の中へも引ける（線・点に排他性はない）', () => {
    const { slid } = slideOneFrame(project(), vertexDrag('line-l', 'l-1', { lon: 15, lat: 10 }), {
      lon: 30,
      lat: 10,
    });
    expect(slid.position).toEqual({ lon: 30, lat: 10 });
  });

  it('面の内側にある線の辺の中点から足す頂点も、引いた先まで動く', () => {
    const session = beginDrag(
      {
        tool: EDIT_TOOL.EdgeAdd,
        featureId: asFeatureId('line-l'),
        startVertexId: asVertexId('l-0'),
        endVertexId: asVertexId('l-1'),
        newVertexId: asVertexId('l-new'),
      },
      { lon: 10, lat: 10 },
    );
    const { slid } = slideOneFrame(project(), session, { lon: 10, lat: 14 });
    expect(slid.position).toEqual({ lon: 10, lat: 14 });
  });

  it('面の頂点と共有している線の頂点を引くときは、面の側の拘束が残る（隣の面の中へは入れない）', () => {
    // a-2 (20,20) は A の角で、線の 2 本目の頂点でもある。B の内側 (30,10) へ引くと、
    // 面の頂点を面の側から引いたときと同じく B の縁で止まる。
    const { slid, neighbours } = slideOneFrame(
      project({ shared: true }),
      vertexDrag('line-l', 'a-2', { lon: 20, lat: 20 }),
      { lon: 30, lat: 10 },
    );
    expect(neighbours.edges.length).toBeGreaterThan(0);
    expect(slid.position).not.toEqual({ lon: 30, lat: 10 });
    expect(slid.position.lon).toBeLessThanOrEqual(22);
  });

  it('面と共有している辺に線の側から頂点を足すときは、面の側の拘束が残る', () => {
    // 線は A の右の辺 a-1→a-2 の上を通る。足した頂点は確定で A の輪にも入るので、B の中へは入れない。
    const session = beginDrag(
      {
        tool: EDIT_TOOL.EdgeAdd,
        featureId: asFeatureId('line-l'),
        startVertexId: asVertexId('a-1'),
        endVertexId: asVertexId('a-2'),
        newVertexId: asVertexId('l-new'),
      },
      { lon: 20, lat: 10 },
    );
    const { slid, neighbours } = slideOneFrame(project({ lineOnEdge: true }), session, { lon: 30, lat: 10 });
    expect(neighbours.edges.length).toBeGreaterThan(0);
    expect(slid.position.lon).toBeLessThanOrEqual(22);
  });
});

/**
 * 面 A（[0,20]²）に穴 H（[6,14]²）があり、穴の頂点 h-1 (14,6) を線 L（(10,10)→h-1）が共有している（B173）。
 */
function holeSharedWithLineProject(): DomainProject {
  const a0 = createVertex(asVertexId('a-0'), createCoordinate(0, 0));
  const a1 = createVertex(asVertexId('a-1'), createCoordinate(20, 0));
  const a2 = createVertex(asVertexId('a-2'), createCoordinate(20, 20));
  const a3 = createVertex(asVertexId('a-3'), createCoordinate(0, 20));
  const h0 = createVertex(asVertexId('h-0'), createCoordinate(6, 6));
  const h1 = createVertex(asVertexId('h-1'), createCoordinate(14, 6));
  const h2 = createVertex(asVertexId('h-2'), createCoordinate(14, 14));
  const h3 = createVertex(asVertexId('h-3'), createCoordinate(6, 14));
  const l0 = createVertex(asVertexId('l-0'), createCoordinate(10, 10));
  const territory = asRingId('leaf-a-r');
  const a = createLeafFeature(
    asFeatureId('leaf-a'),
    createBasicAttributes('A国', 0, 100),
    COLOR,
    createShape([
      createTerritoryRing(territory, [a0.id, a1.id, a2.id, a3.id]),
      createHoleRing(asRingId('leaf-a-h'), [h0.id, h1.id, h2.id, h3.id], territory),
    ]),
  );
  const line = createLineFeature(asFeatureId('line-l'), createBasicAttributes('街道', 0, 100), COLOR, [l0.id, h1.id]);
  return {
    histories: [
      singleAnchorHistory('leaf-a', [a, line], createVertexStore([a0, a1, a2, a3, h0, h1, h2, h3, l0]), 0),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

describe('B173: 面の穴と共有した頂点を線の側から引いても、穴の頂点は面の外へ出ない（FR-89）', () => {
  it('穴の頂点を線の側から面の外周の外へ引くと、面の側から引いたときと同じく外周で止まる', () => {
    const fromLine = slideOneFrame(holeSharedWithLineProject(), vertexDrag('line-l', 'h-1', { lon: 14, lat: 6 }), {
      lon: 30,
      lat: 6,
    });
    expect(fromLine.neighbours.containment).toBeDefined();
    expect(fromLine.slid.position.lon).toBeLessThanOrEqual(20);
    // 面の側から引くとき（実機では `ringIdForVertex` が輪の id を入れる）と同じ位置で止まる。
    const fromArea = slideOneFrame(
      holeSharedWithLineProject(),
      beginDrag(
        {
          tool: EDIT_TOOL.VertexMove,
          featureId: asFeatureId('leaf-a'),
          vertexId: asVertexId('h-1'),
          ringId: asRingId('leaf-a-h'),
        },
        { lon: 14, lat: 6 },
      ),
      { lon: 30, lat: 6 },
    );
    expect(fromArea.slid.position.lon).toBeLessThanOrEqual(20);
    expect(fromLine.slid.position).toEqual(fromArea.slid.position);
  });

  it('面の外周の頂点を線の側から引くときは、今までどおり留める範囲は無い', () => {
    const { neighbours } = slideOneFrame(project({ shared: true }), vertexDrag('line-l', 'a-2', { lon: 20, lat: 20 }), {
      lon: 21,
      lat: 21,
    });
    expect(neighbours.containment).toBeUndefined();
  });
});
