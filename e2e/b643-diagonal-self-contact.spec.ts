// B643: 実際のZIPを開き、整数目盛りの斜辺上の自己接触を知らせる。
import { expect, test } from '@playwright/test';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { INCONSISTENCY_LABEL_TEXT, REPAIR_STRINGS } from '../src/ui/file-ops/strings';
import { committedVertices, jumpToYear, launchApp, loadProject } from './helpers';
import { writeProjectFile } from './fixtures/project-file';

function fixture(name: string, contact: boolean) {
  const points = [
    [-0.0384722, -0.3224139], [1.583043, 0.7735907], [2.1310453, -0.0371669],
    [contact ? 0.7722854 : 0.7722855, 0.2255884], [0.5095301, -1.1331715],
  ] as const;
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId('v-' + i), { lon, lat }));
  const feature = createLeafFeature(asFeatureId('A'), createBasicAttributes('国A', 0, 1),
    createColorInfo(false, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId('r'), vertices.map(v => v.id))]));
  const histories = [history('A', [{ year: 1000, features: [feature], vertices }])];
  const path = writeProjectFile(name + '.gimoza', { histories });
  return { path, vertices };
}

test('非隣接の斜めの辺に接する輪だけを知らせ、頂点と記録を保つ', async () => {
  const contact = fixture('contact', true);
  const clean = fixture('clean', false);
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, contact.path)).toBe('loaded');
    const status = page.getByTestId('statusbar-result');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await expect(status).toContainText(REPAIR_STRINGS.brokenTerritoryRings(1));
    expect((await status.textContent())?.split(INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing)).toHaveLength(2);
    await jumpToYear(page, 1200);
    expect(await committedVertices(page, 'A')).toEqual(new Map(contact.vertices.map(v => [String(v.id), v.coordinate])));
    expect(await loadProject(page, clean.path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await expect(status).not.toContainText(INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing);
    await jumpToYear(page, 1200);
    expect(await committedVertices(page, 'A')).toEqual(new Map(clean.vertices.map(v => [String(v.id), v.coordinate])));
  } finally {
    await app.close();
  }
});
