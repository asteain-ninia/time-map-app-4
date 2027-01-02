// B660: 実際の ZIP 読み込みから状態行まで。普通の輪と記録されたまま世界を一周する領土の輪郭を、壊れた領土の輪郭の
// 件数とは分けて、地物の名前と年付きで通知する。一周と記録された輪は正しく描けるので通知しない。読み込みは止めず、
// 頂点は保存済みの座標のまま開く。
import { expect, test } from '@playwright/test';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { createShape, createTerritoryRing, type PoleSide } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { INCONSISTENCY_LABEL_TEXT, REPAIR_STRINGS } from '../src/ui/file-ops/strings';
import { committedVertices, jumpToYear, launchApp, loadProject } from './helpers';
import { writeProjectFile } from './fixtures/project-file';

/** 南極を囲んで世界を一周する輪（緯度が上下する 6 点）。 */
const CIRCLING = [[-150, -70], [-90, -65], [-30, -72], [30, -68], [90, -75], [150, -66]] as const;

/** 南極大陸は普通の輪と記録し、`recorded` があれば、北の極を囲む一周の輪（正しく描ける）も入れる。 */
function fixture(name: string, recorded?: string) {
  const land = (id: string, landName: string, lats: number, side?: PoleSide) => {
    const vertices = CIRCLING.map(([lon, lat], i) => createVertex(asVertexId(`${id}-${String(i)}`), { lon, lat: lat * lats }));
    const feature = createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(landName, 0, 1),
      createColorInfo(true, '#102030', '#405060', '#708090'),
      createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id), undefined, side)]),
    );
    return { vertices, history: history(id, [{ year: 1000, features: [feature], vertices }]) };
  };
  const south = land('A', '南極大陸', 1);
  const histories = [south.history, ...(recorded === undefined ? [] : [land('N', recorded, -1, 'north').history])];
  const path = writeProjectFile(`${name}.gimoza`, { histories });
  return { path, vertices: south.vertices };
}

test('世界を一周する領土の輪郭は、修復の確認を出さず、地物の名前と年つきで 1 回知らせる。頂点はそのまま', async () => {
  const given = fixture('circling');
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, given.path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    const status = page.getByTestId('statusbar-result');
    await expect(status).toContainText(
      REPAIR_STRINGS.worldCirclingRings([REPAIR_STRINGS.worldCirclingRingShape('南極大陸', '1000年')]),
    );
    await expect(status).not.toContainText(INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing);
    await jumpToYear(page, 1200);
    expect(await committedVertices(page, 'A')).toEqual(new Map(given.vertices.map((v) => [String(v.id), v.coordinate])));
  } finally {
    await app.close();
  }
});

test('一周と記録された領土リングは、知らせに入れない', async () => {
  const given = fixture('recorded', '北の大陸');
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, given.path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    // 普通の輪と記録された 1 件だけを知らせる文が出たことを確かめるので、知らせの前に通ることはない。
    const status = page.getByTestId('statusbar-result');
    await expect(status).toContainText(
      REPAIR_STRINGS.worldCirclingRings([REPAIR_STRINGS.worldCirclingRingShape('南極大陸', '1000年')]),
    );
    await expect(status).not.toContainText(INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing);
    await jumpToYear(page, 1200);
    expect((await committedVertices(page, 'N')).size).toBe(CIRCLING.length);
  } finally {
    await app.close();
  }
});
