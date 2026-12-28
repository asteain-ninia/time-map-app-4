// 保存の座標と同じ目盛りで読み込みの座標を検査する（B987・B148）。
import { expect, it } from 'vitest';
import { quantizeScalar } from '../geometry/quantize';
import { MSG_INVALID, PARSE_OUTCOME, parseManifest } from './boundary';
import { richValidProject } from './fixtures';
import { serialize } from './serialize';
import { coordinateSchema } from './schema';

function withCoordinate(lon: number, lat: number) {
  const manifest = structuredClone(serialize(richValidProject()));
  const point = manifest.histories.find(h => h.entries.some(e => e.anchor.snapshot.vertices.length > 0))!;
  const entry = point.entries.find(e => e.anchor.snapshot.vertices.length > 0)!;
  entry.anchor.snapshot.vertices[0]!.coordinate = { lon, lat };
  return manifest;
}

it.each([
  [0.123456789, 0], [0, -0.123456789], [1.00000004, 2], [-179.99999999, 90],
  [0, 89.99999996], [0.30000000000000004, 0], [1e-12, -1e-12],
])('目盛り外 (%s, %s) の頂点は読み込みで断る', (lon, lat) => {
  const invalid = parseManifest(withCoordinate(lon, lat));
  expect(invalid.outcome).toBe(PARSE_OUTCOME.Invalid);
  if (invalid.outcome !== PARSE_OUTCOME.Invalid) throw new Error('読み込んだ');
  expect(invalid.message).toBe(MSG_INVALID);
  expect(invalid.issues.some(issue => issue.path.includes('vertices') && issue.path.includes('coordinate'))).toBe(true);
});

it.each([
  [-180, -90], [-180, 90], [180, -90], [180, 90], [-0, -0],
  [0, 0], [0.1234567, -0.1234567], [179.9999999, -89.9999999],
])('目盛り上 (%s, %s) の頂点をそのまま読む', (lon, lat) => {
  expect(parseManifest(withCoordinate(lon, lat)).outcome).toBe(PARSE_OUTCOME.Ok);
  expect(coordinateSchema.parse({ lon, lat })).toEqual({ lon, lat });
});

it('保存が生成する座標はすべて読み込みの目盛り検査を通る', () => {
  const manifest = withCoordinate(0, 0);
  const snapshot = manifest.histories.flatMap(h => h.entries.map(e => e.anchor.snapshot)).find(s => s.vertices.length > 0)!;
  let seed = 4289;
  for (let index = 0; index < 10000; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const lon = quantizeScalar(seed / 2 ** 32 * 360 - 180);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const lat = quantizeScalar(seed / 2 ** 32 * 180 - 90);
    snapshot.vertices.push({ id: 'grid-' + String(index), coordinate: { lon, lat } });
  }
  expect(parseManifest(manifest).outcome).toBe(PARSE_OUTCOME.Ok);
});
