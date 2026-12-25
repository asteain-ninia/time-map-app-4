import { expect, it } from 'vitest';

import { asRingId, asVertexId } from './ids';
import { createTerritoryRing } from './ring';
import { sameRingOutlines } from './shape-record';

it('sameRingOutlines は、頂点の並びが同じでも、一周の輪かどうかと内側の極が違えば違う形と読む', () => {
  const ring = (side?: 'north' | 'south', id = 'r', points = ['a', 'b', 'c']) =>
    [createTerritoryRing(asRingId(id), points.map(asVertexId), undefined, side)];
  expect(sameRingOutlines(ring('north'), ring('north', 'other'))).toBe(true);
  expect(sameRingOutlines(ring(), ring())).toBe(true);
  expect(sameRingOutlines(ring('north'), ring('south'))).toBe(false);
  expect(sameRingOutlines(ring('north'), ring())).toBe(false);
  expect(sameRingOutlines(ring(), ring(undefined, 'r', ['a', 'c', 'b']))).toBe(false);
  expect(sameRingOutlines(ring(), [])).toBe(false);
});
