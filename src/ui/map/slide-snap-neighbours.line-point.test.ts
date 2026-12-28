// バグ狩り 2026-11-08 の 4 回目 1-1 — 国や地方の面の上にある線・点は、
// 「頂点」の道具で頂点を動かせず、線の辺の中点から頂点も足せなかった。
//
// 原因: 頂点を引く間の「隣の面の中へ入れない」判定（FR-28。`createNeighboursQuery` が返す面の辺と
// 面の多角形を `constrainSlide` が使う）が、引いている頂点の持ち主が線・点でも面と同じに効いていた。
// 押した点がもう面の内側にあるので、`constrainSlide` は「始点はいつも外」の前提が崩れたときの
// 逃げ道（始点に止める）を取り、0px で止めていた。要件 FR-29 は「線情報・点情報は面情報と重なって
// よく、線・点に排他性はない」。
//
// 決めたこと: 線・点の頂点を引く（辺から足す）ときは、面の縁で止める拘束をかけない。線・点の頂点は
// どの面とも共有しない（共有頂点を作れるのは面情報どうしと線情報どうしだけ。FR-30）ので、引いても
// 面の形は変わらない。吸着の候補も、掴んでいる地物と同じ種類の頂点だけである。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature, createLineFeature, createPointFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import type { DomainProject } from '../../domain/persistence/index';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory } from '../../domain/persistence/fixtures';
import { beginDrag, constrainSlide, EDIT_TOOL, type DragSession } from '../../domain/editing';

import { createNeighboursQuery } from './slide-snap-neighbours';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

/**
 * 面 A（[0,20]²）の内側に、線 L（(5,10)→(15,10)）と点 P（(10,5)）がある。隣に面 B（[22,42]×[0,20]）。
 * 両方の面の外に、線 M（(25,25)→(35,25)）がある。
 */
function project(): DomainProject {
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
  const m0 = createVertex(asVertexId('m-0'), createCoordinate(25, 25));
  const m1 = createVertex(asVertexId('m-1'), createCoordinate(35, 25));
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
  const line = createLineFeature(asFeatureId('line-l'), createBasicAttributes('街道', 0, 100), COLOR, [l0.id, l1.id]);
  const lineM = createLineFeature(asFeatureId('line-m'), createBasicAttributes('川', 0, 100), COLOR, [m0.id, m1.id]);
  const point = createPointFeature(asFeatureId('point-p'), createBasicAttributes('都市', 0, 100), COLOR, p0.id);
  return {
    histories: [
      singleAnchorHistory(
        'leaf-a',
        [a, b, line, lineM, point],
        createVertexStore([a0, a1, a2, a3, b0, b1, b2, b3, l0, l1, p0, m0, m1]),
        0,
      ),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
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
});

describe('頂点を引くときの吸着先は、掴んでいる地物と同じ種類だけ（FR-30）', () => {
  // 共有頂点を作れるのは面情報どうしと線情報どうしだけ。線の頂点を面の頂点の近くへ引いても、
  // 面の頂点を線の頂点の近くへ引いても、吸着の候補は出ない（離しても共有にならない）。
  const candidateIds = (neighbours: { readonly snapCandidates: readonly { readonly vertexId: unknown }[] }) =>
    neighbours.snapCandidates.map((c) => c.vertexId);

  it('線の頂点を面の角の近くへ引いても、面の頂点は候補にならない', () => {
    const { neighbours } = slideOneFrame(project(), vertexDrag('line-l', 'l-1', { lon: 15, lat: 10 }), {
      lon: 19.5,
      lat: 19.5,
    });
    expect(candidateIds(neighbours)).not.toContain(asVertexId('a-2'));
    expect(neighbours.snapCandidates).toEqual([]);
  });

  it('面の頂点を線の頂点の近くへ引いても、線の頂点は候補にならない', () => {
    const { neighbours } = slideOneFrame(project(), vertexDrag('leaf-b', 'b-3', { lon: 22, lat: 20 }), {
      lon: 25.5,
      lat: 25,
    });
    expect(candidateIds(neighbours)).not.toContain(asVertexId('m-0'));
    expect(neighbours.snapCandidates).toEqual([]);
  });

  it('線の頂点を別の線の頂点の近くへ引くと、その頂点が候補になる（線情報どうしの共有）', () => {
    const { neighbours } = slideOneFrame(project(), vertexDrag('line-l', 'l-1', { lon: 15, lat: 10 }), {
      lon: 25.5,
      lat: 25,
    });
    expect(candidateIds(neighbours)).toEqual([asVertexId('m-0')]);
  });

  it('面の頂点を隣の面の角の近くへ引くと、その角が候補になる（面情報どうしの共有）', () => {
    const { neighbours } = slideOneFrame(project(), vertexDrag('leaf-b', 'b-3', { lon: 22, lat: 20 }), {
      lon: 20.5,
      lat: 20,
    });
    expect(candidateIds(neighbours)).toContain(asVertexId('a-2'));
    expect(candidateIds(neighbours)).not.toContain(asVertexId('m-0'));
  });

  it('点を引くときは、どの頂点も候補にならない', () => {
    const { neighbours } = slideOneFrame(project(), vertexDrag('point-p', 'p-0', { lon: 10, lat: 5 }), {
      lon: 14.5,
      lat: 10,
    });
    expect(neighbours.snapCandidates).toEqual([]);
  });
});
