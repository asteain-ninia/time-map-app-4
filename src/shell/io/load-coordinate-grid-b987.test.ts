// 実際の ZIP 読み込みで、目盛り外の頂点を「ファイルの中身が正しくない」として断る。
import { zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { MSG_INVALID, PARSE_OUTCOME, MAX_PARSE_ISSUES, parseManifest } from '../../domain/persistence/boundary';
import { createCoordinate } from '../../domain/coordinate';
import { asVertexId } from '../../domain/ids';
import { createVertex, setVertex } from '../../domain/vertex';
import { buildTmap } from './tmap';
import { richValidProject } from '../../domain/persistence/fixtures';
import { serialize } from '../../domain/persistence/serialize';
import { BASEMAP_ENTRY, MANIFEST_ENTRY } from './entry-paths';
import { loadTmapBytes } from './load';

function read(lon: number, lat: number, many = false) {
  const manifest = structuredClone(serialize(richValidProject()));
  const snapshot = manifest.histories.flatMap(h => h.entries.map(e => e.anchor.snapshot)).find(s => s.vertices.length > 0)!;
  snapshot.vertices[0]!.coordinate = { lon, lat };
  if (many) for (let i = 0; i < 150; i += 1) snapshot.vertices.push({ id: 'bad-' + String(i), coordinate: { lon, lat } });
  return loadTmapBytes('/tmp/grid.gimoza', zipSync({
    [MANIFEST_ENTRY]: new TextEncoder().encode(JSON.stringify(manifest)),
    [BASEMAP_ENTRY]: new Uint8Array([1, 2, 3]),
  }));
}

it.each([[0.123456789, 1], [1, -0.123456789]])('目盛り外の座標を含む ZIP を既存の文で断る (%s,%s)', (lon, lat) => {
  const result = read(lon, lat);
  expect(result).toMatchObject({ ok: false, reason: 'invalid', message: MSG_INVALID, parse: { outcome: PARSE_OUTCOME.Invalid } });
});

it('目盛り外の座標が多数あっても既存の誤り数の上限で止める', () => {
  const result = read(0.123456789, 0, true);
  if (result.ok || result.reason !== 'invalid' || result.parse?.outcome !== PARSE_OUTCOME.Invalid) throw new Error('読み込んだ');
  expect(result.parse.issues).toHaveLength(MAX_PARSE_ISSUES);
});

it.each([[-180, -90], [180, 90], [-0, -0], [0.1234567, -89.9999999]])('目盛り上を保存した ZIP をそのまま読む (%s,%s)', (lon, lat) => {
  const result = read(lon, lat);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  const coord = result.manifest.histories.flatMap(h => h.entries.map(e => e.anchor.snapshot)).find(s => s.vertices.length > 0)!.vertices[0]!.coordinate;
  expect(coord).toEqual({ lon: lon === 0 ? 0 : lon, lat: lat === 0 ? 0 : lat });
});

it.each([
  [-99.017753 + 360, 0.1 + 0.2],
  [1.00000004, -1.00000004],
  [179.99999999, -89.99999996],
  [293430865.42847997, 0], // 許容範囲の端に近い病的な値は丸めが一度で安定しない
])('保存する体のわずかな端数を揃えてから検査し、ZIP を開き直せる (%s,%s)', (lon, lat) => {
  const project = richValidProject();
  const history = project.histories[0]!;
  const entry = history.series.entries[0]!;
  const snapshot = entry.anchor.snapshot;
  const id = asVertexId('recorded-grid-safety');
  const coordinate = createCoordinate(lon, lat);
  const vertices = setVertex(snapshot.vertices, createVertex(id, coordinate));
  const changed = {
    ...project,
    histories: [{ ...history, series: { ...history.series, entries: [
      { ...entry, anchor: { ...entry.anchor, snapshot: { ...snapshot, vertices } } },
      ...history.series.entries.slice(1),
    ] } }, ...project.histories.slice(1)],
  };
  const manifest = serialize(changed);
  expect(parseManifest(manifest).outcome).toBe(PARSE_OUTCOME.Ok); // main の保存前検査と同じ
  const bytes = buildTmap({ manifest, baseMapImage: new Uint8Array([1, 2, 3]) });
  const opened = loadTmapBytes('/tmp/grid-save.gimoza', bytes);
  expect(opened.ok).toBe(true);
  if (!opened.ok) throw new Error(opened.reason);
  const recorded = opened.manifest.histories[0]!.entries[0]!.anchor.snapshot.vertices.find(v => v.id === id)!;
  // 通常の値は1度で安定し、この病的な値は2度目で安定する。
  const snap = (v: number) => Math.round(Math.round(v * 1e7) / 1e7 * 1e7) / 1e7;
  expect(recorded.coordinate).toEqual({ lon: snap(lon), lat: snap(lat) });
  expect(vertices.byId.get(id)!.coordinate).toEqual(coordinate); // 編集中の体を書き換えない
});
