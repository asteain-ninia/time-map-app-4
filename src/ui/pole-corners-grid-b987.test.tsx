import { expect, it } from 'vitest';
import { alignPoleCorners } from '../domain/editing/align-pole-corners';
import { asVertexId } from '../domain/ids';
import { flippedPoleSpan } from '../domain/world-ring/circling-shape';
import { isOnQuantizeGrid, quantizeScalar } from '../domain/geometry/quantize';
import { parseManifest, PARSE_OUTCOME, serialize } from '../domain/persistence';
import { calendar, hist, leafOf, project, verts } from './fixtures-vanish-shape';

it('B987: 極を補う頂点に、経度の周回を収める計算の端数を残さない', () => {
  const initial = project([hist('A', [{
    year: 1000, features: [leafOf('A', ['a', 'b', 'c'])],
    vertices: verts([['a', 260.982247, 60], ['b', 280, 60], ['c', 0, 90]]),
  }])]);
  expect(parseManifest(serialize(initial)).outcome).toBe(PARSE_OUTCOME.Ok);
  const aligned = alignPoleCorners({ ...initial, histories: [] }, initial, calendar);
  const bodies = aligned.histories.flatMap(h => h.series.entries.flatMap(e => [...e.anchor.snapshot.vertices.byId.values()]));
  expect(bodies.length).toBeGreaterThan(3);
  expect(bodies.every(v => isOnQuantizeGrid(v.coordinate))).toBe(true);
  expect(parseManifest(serialize(aligned)).outcome).toBe(PARSE_OUTCOME.Ok);
});

it('B987: 両極に届く輪の土地を反転した新しい頂点も目盛り上に作る', () => {
  let checked = 0;
  for (let index = 0; index < 220; index += 1) {
    const west = quantizeScalar(-179.8765432 + index * 1.2345678);
    const east = quantizeScalar(((west + 170.1234567 + 540) % 360) - 180);
    const points = verts([['w', west, 0], ['s', 0, -90], ['e', east, 0], ['n', 0, 90]]);
    const byId = new Map(points.map(v => [v.id, v.coordinate]));
    const shape = leafOf('A', ['w', 's', 'e', 'n']).shape;
    let id = 0;
    const flipped = flippedPoleSpan(shape, vertexId => byId.get(vertexId), () => asVertexId('new-' + String(id++)));
    if (flipped === null) continue;
    expect(flipped.vertices.every(v => isOnQuantizeGrid(v.coordinate)), String(index)).toBe(true);
    checked += 1;
  }
  expect(checked).toBeGreaterThan(200);
});
