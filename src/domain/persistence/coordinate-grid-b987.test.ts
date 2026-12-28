// 保存の座標と同じ目盛りで読み込みの座標を検査する（B987・B148）。
import { expect, it } from 'vitest';
import { createCoordinate, MAX_COORDINATE_MAGNITUDE } from '../coordinate';
import { quantizeScalar } from '../geometry/quantize';
import { asVertexId } from '../ids';
import { createVertex, setVertices } from '../vertex';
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

it('保存の目盛り上の体はそのまま、端数を持つ体も読み込みの目盛り検査を通る', () => {
  const project = richValidProject();
  const history = project.histories[0]!;
  const entry = history.series.entries[0]!;
  const snapshot = entry.anchor.snapshot;
  const exact = [
    createCoordinate(-180, 90), createCoordinate(180, -90), createCoordinate(-0, -0),
    createCoordinate(0.1234567, -89.9999999),
  ];
  let seed = 92387;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 5000; i += 1) exact.push(createCoordinate(
    quantizeScalar(next() * 360 - 180), quantizeScalar(next() * 180 - 90),
  ));
  // 経度・緯度の通常範囲だけでなく、型が許す極端なスカラー値の安定性も調べる。
  const raw = Array.from({ length: 5000 }, () => createCoordinate(
    (next() * 2 - 1) * MAX_COORDINATE_MAGNITUDE, (next() * 2 - 1) * MAX_COORDINATE_MAGNITUDE,
  ));
  const all = [...exact, ...raw].map((coordinate, i) => createVertex(asVertexId('saved-grid-' + String(i)), coordinate));
  const manifest = serialize({
    ...project,
    histories: [{ ...history, series: { ...history.series, entries: [
      { ...entry, anchor: { ...entry.anchor, snapshot: {
        ...snapshot, vertices: setVertices(snapshot.vertices, all),
      } } },
      ...history.series.entries.slice(1),
    ] } }, ...project.histories.slice(1)],
  });
  const byId = new Map(manifest.histories[0]!.entries[0]!.anchor.snapshot.vertices.map(v => [v.id, v.coordinate]));
  for (let i = 0; i < exact.length; i += 1) {
    const actual = byId.get(all[i]!.id)!;
    expect(Object.is(actual.lon, exact[i]!.lon) && Object.is(actual.lat, exact[i]!.lat)).toBe(true);
  }
  for (const vertex of all) {
    const actual = byId.get(vertex.id)!;
    expect(actual.lon === quantizeScalar(actual.lon) && actual.lat === quantizeScalar(actual.lat)).toBe(true);
  }
  expect(parseManifest(JSON.parse(JSON.stringify(manifest))).outcome).toBe(PARSE_OUTCOME.Ok);
});
