// 実際の ZIP 読み込みで、目盛り外の頂点を「ファイルの中身が正しくない」として断る。
import { zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { MSG_INVALID, PARSE_OUTCOME, MAX_PARSE_ISSUES } from '../../domain/persistence/boundary';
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
