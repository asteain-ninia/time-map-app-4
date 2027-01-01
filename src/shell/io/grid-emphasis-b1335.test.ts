import { expect, it } from 'vitest';

import { richValidProject } from '../../domain/persistence/fixtures';
import { serialize } from '../../domain/persistence/serialize';
import { MSG_INVALID, PARSE_OUTCOME } from '../../domain/persistence/boundary';
import { buildTmap } from './tmap';
import { loadTmapBytes } from './load';

const COLOR = 'gridEmphasisColor';
const OPACITY = 'gridEmphasisOpacity';
const manifest = serialize(richValidProject());
const baseMapImage = new Uint8Array([1, 2, 3]);

it.each([[COLOR, OPACITY], [COLOR], [OPACITY]])('追加項目のない従来のZIPを補わずに断る（%j）', (...keys) => {
  // 旧版にあった他の項目・歴史・背景地図はそのまま。
  const project: Record<string, unknown> = { ...manifest.ui.project };
  for (const key of keys) delete project[key];
  const bytes = buildTmap({ manifest: { ...manifest, ui: { project } }, baseMapImage });
  const loaded = loadTmapBytes('/tmp/b1335-legacy.gimoza', bytes);
  expect(loaded).toMatchObject({ ok: false, reason: 'invalid', message: MSG_INVALID, parse: { outcome: PARSE_OUTCOME.Invalid } });
  if (loaded.ok || loaded.reason !== 'invalid' || loaded.parse?.outcome !== PARSE_OUTCOME.Invalid) throw new Error('読み込んだ');
  expect(loaded.parse.issues.map(issue => issue.path.join('.')).sort()).toEqual(keys.map(key => `ui.project.${key}`).sort());
});

it.each([0, 0.2, 1])('新しい基準線の色・不透明度 %d を実ZIPからそのまま読む', gridEmphasisOpacity => {
  const project = { ...manifest.ui.project, gridEmphasisColor: '#123456', gridEmphasisOpacity };
  const expected = { ...manifest, ui: { project } };
  const opened = loadTmapBytes('/tmp/b1335-new.gimoza', buildTmap({ manifest: expected, baseMapImage }));
  expect(opened).toMatchObject({ ok: true, manifest: expected, baseMapImage });
});

it.each([-0.1, 1.1, null, '0.3'])('不正な基準線の不透明度 %j を実ZIPの読み込みで断る', gridEmphasisOpacity => {
  const project = { ...manifest.ui.project, gridEmphasisOpacity };
  const opened = loadTmapBytes('/tmp/b1335-invalid.gimoza', buildTmap({ manifest: { ...manifest, ui: { project } }, baseMapImage }));
  expect(opened).toMatchObject({ ok: false, reason: 'invalid', parse: { outcome: PARSE_OUTCOME.Invalid } });
  if (opened.ok || opened.reason !== 'invalid' || opened.parse?.outcome !== PARSE_OUTCOME.Invalid) throw new Error('読み込んだ');
  expect(opened.parse.issues.map(issue => issue.path.join('.'))).toEqual(['ui.project.gridEmphasisOpacity']);
});
