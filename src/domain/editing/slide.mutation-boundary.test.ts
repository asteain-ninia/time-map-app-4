// Q46: The nearest edge for an existing contact belongs to the terminal
// being entered, even when another terminal shares exactly that edge.
import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import { constrainSlide, type BoundaryEdge, type CandidateTerminal } from './slide';

function material(id: string, west: number, east: number) {
  const points = [
    createCoordinate(west, 0), createCoordinate(east, 0),
    createCoordinate(east, 4), createCoordinate(west, 4),
  ];
  const candidate: CandidateTerminal = { featureId: id, polygon: [points] };
  const edges: BoundaryEdge[] = points.map((a, i) => ({ featureId: id, edgeKey: `${id}:${i}`, a, b: points[(i + 1) % points.length]! }));
  return { candidate, edges };
}

describe('境界を共有する面へ入り込む動き', () => {
  it('もう一方の面の辺を先に並べても、入り込む面の辺を衝突として知らせる', () => {
    const west = material('west', -4, 0);
    const east = material('east', 0, 4);
    const input = {
      start: createCoordinate(0, 2),
      target: createCoordinate(1, 3),
      candidates: [west.candidate, east.candidate],
    };
    const a = constrainSlide({ ...input, edges: [...west.edges, ...east.edges] });
    const b = constrainSlide({ ...input, edges: [...east.edges, ...west.edges] });
    for (const result of [a, b]) {
      expect(result.collided).toBe(true);
      expect(result.position).toEqual(createCoordinate(0, 3));
      expect(result.boundaries[0]).toMatchObject({ featureId: 'east', edgeKey: 'east:3' });
    }
  });
});

it('共有頂点を引くときは、複数の親のうち先に出る境に沿って滑る', () => {
  const wide = material('wide', 0, 8);
  const narrow = material('narrow', 2, 6);
  const result = constrainSlide({
    start: createCoordinate(4, 2),
    target: createCoordinate(7, 3),
    candidates: [], edges: [],
    containment: { featureId: "wide", polygon: wide.candidate.polygon, edges: wide.edges, additional: [
      { featureId: "narrow", polygon: narrow.candidate.polygon, edges: narrow.edges },
    ] },
  });
  expect(result.collided).toBe(true);
  expect(result.position).toEqual(createCoordinate(6, 3));
  expect(result.boundaries.some(b => b.featureId === 'narrow')).toBe(true);
});
