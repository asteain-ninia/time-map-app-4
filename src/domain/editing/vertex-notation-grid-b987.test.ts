import { expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import { asVertexId } from '../ids';
import { singleAnchorHistory } from '../persistence/fixtures';
import { createVertex, createVertexStore, getVertex } from '../vertex';
import { alignVertexNotation } from './shape-neutral-vertex';

it('B987: 表記だけを周回分ずらしても格子の上の体を記録する', () => {
  const id = asVertexId('v');
  const old = createVertex(id, createCoordinate(-99.017753, 0));
  const target = createVertex(id, createCoordinate(260.982247, 0));
  const history = singleAnchorHistory('a', [], createVertexStore([old]));
  const next = alignVertexNotation([history], [target]);
  const recorded = getVertex(next[0]!.series.entries[0]!.anchor.snapshot.vertices, id);
  expect(recorded).toEqual(target);
});
