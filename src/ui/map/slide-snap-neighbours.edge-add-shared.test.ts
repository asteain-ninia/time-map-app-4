// B1529: 辺に足した頂点を、その辺を共有する隣の頂点へ吸着できないこと（FR-32）。
//
// 共有辺に頂点を足すと、確定では隣の輪・線にも同じ頂点が入る。足した頂点を隣が
// すでに持つ頂点へ吸着させると、隣の側では同じ頂点が 2 度並ぶため黙って見送られ、
// 共有していた辺が離れてしまう。既存の頂点の移動と同じく、その辺を共有する
// 輪・線がすでに持つ頂点は吸着の候補にしない。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature, createLineFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { timePointYear } from '../../domain/time/time-point';
import type { DomainProject } from '../../domain/persistence/index';
import { singleAnchorHistory, projectOf } from '../../domain/persistence/fixtures';
import { beginDrag, EDIT_TOOL, type DragSession } from '../../domain/editing';

import { createNeighboursQuery } from './slide-snap-neighbours';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

function snapIdsAt(root: DomainProject, session: DragSession, target: { lon: number; lat: number }): string[] {
  const query = createNeighboursQuery({
    getRoot: () => root,
    getTime: () => timePointYear(1000),
    snapWorldMargin: () => 3,
  });
  return query(target, session).snapCandidates.map((c) => c.vertexId as unknown as string);
}

/** 線 L1 = v1(0,0)・v2(10,0)・v3(10,10)、L2 = v2・v3・v4(15,5)。辺 v2–v3 を共有する。 */
function lineProject(): DomainProject {
  const v1 = createVertex(asVertexId('v1'), createCoordinate(0, 0));
  const v2 = createVertex(asVertexId('v2'), createCoordinate(10, 0));
  const v3 = createVertex(asVertexId('v3'), createCoordinate(10, 10));
  const v4 = createVertex(asVertexId('v4'), createCoordinate(15, 5));
  const w1 = createVertex(asVertexId('w1'), createCoordinate(16, 5));
  const w2 = createVertex(asVertexId('w2'), createCoordinate(16, 9));
  const l1 = createLineFeature(asFeatureId('line-1'), createBasicAttributes('L1', 0, 2000), pointLineColorOf(COLOR), [v1.id, v2.id, v3.id]);
  const l2 = createLineFeature(asFeatureId('line-2'), createBasicAttributes('L2', 0, 2000), pointLineColorOf(COLOR), [v2.id, v3.id, v4.id]);
  const l3 = createLineFeature(asFeatureId('line-3'), createBasicAttributes('L3', 0, 2000), pointLineColorOf(COLOR), [w1.id, w2.id]);
  return projectOf([
    singleAnchorHistory('line-1', [l1, l2, l3], createVertexStore([v1, v2, v3, v4, w1, w2]), 0),
  ]);
}

/** 面 A = [0,10]²、面 B = [10,20]×[0,10]。辺 a1–a2 を共有する。 */
function leafProject(): DomainProject {
  const a0 = createVertex(asVertexId('a0'), createCoordinate(0, 0));
  const a1 = createVertex(asVertexId('a1'), createCoordinate(10, 0));
  const a2 = createVertex(asVertexId('a2'), createCoordinate(10, 10));
  const a3 = createVertex(asVertexId('a3'), createCoordinate(0, 10));
  const b1 = createVertex(asVertexId('b1'), createCoordinate(20, 0));
  const b2 = createVertex(asVertexId('b2'), createCoordinate(20, 10));
  const a = createLeafFeature(
    asFeatureId('leaf-a'),
    createBasicAttributes('A', 0, 2000),
    COLOR,
    createShape([createTerritoryRing(asRingId('leaf-a-r'), [a0.id, a1.id, a2.id, a3.id])]),
  );
  const b = createLeafFeature(
    asFeatureId('leaf-b'),
    createBasicAttributes('B', 0, 2000),
    COLOR,
    createShape([createTerritoryRing(asRingId('leaf-b-r'), [a1.id, b1.id, b2.id, a2.id])]),
  );
  return projectOf([
    singleAnchorHistory('leaf-a', [a, b], createVertexStore([a0, a1, a2, a3, b1, b2]), 0),
  ]);
}

describe('B1529: 辺に足した頂点は、その辺を共有する隣の頂点へ吸着しない（FR-32）', () => {
  it('線情報どうし: 共有辺 v2–v3 に足す頂点は、L2 の v4 を候補にしない', () => {
    const session = beginDrag(
      {
        tool: EDIT_TOOL.EdgeAdd,
        featureId: asFeatureId('line-1'),
        startVertexId: asVertexId('v2'),
        endVertexId: asVertexId('v3'),
        newVertexId: asVertexId('v-new'),
      },
      { lon: 10, lat: 5 },
    );
    const ids = snapIdsAt(lineProject(), session, { lon: 14.5, lat: 5 });
    expect(ids).not.toContain('v4');
    // 辺を共有しない線の頂点は、今までどおり候補になる。
    expect(ids).toContain('w1');
  });

  it('面情報どうし: 共有辺 a1–a2 に足す頂点は、B の b1・b2 を候補にしない', () => {
    const session = beginDrag(
      {
        tool: EDIT_TOOL.EdgeAdd,
        featureId: asFeatureId('leaf-a'),
        ringId: asRingId('leaf-a-r'),
        startVertexId: asVertexId('a1'),
        endVertexId: asVertexId('a2'),
        newVertexId: asVertexId('v-new'),
      },
      { lon: 10, lat: 5 },
    );
    const ids = snapIdsAt(leafProject(), session, { lon: 19.5, lat: 10 });
    expect(ids).not.toContain('b2');
    expect(ids).not.toContain('b1');
  });
});
