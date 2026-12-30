// 世界を一周する輪郭（FR-07）を持つ国 A 1 つのファイルを開く手順と、クリックして国を見分ける手順。

import { expect, type Page } from '@playwright/test';

import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { createShape, createTerritoryRing, type PoleSide } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { writeProjectFile } from './fixtures/project-file';
import { activeFeature, clickWorld, jumpToYear, launchApp, loadProject, type LonLat } from './helpers';

/** 世界を一周する 3 点の海岸線。(0, 30) で北へ張り出す。 */
export const COAST: readonly LonLat[] = [[-120, 20], [0, 30], [120, 20]];

/** 国 A 1 つのファイルを開き、存在する年へ移って `run` を行う。`side` が無ければ一周しない普通の輪郭にする。 */
export async function withCountry(
  points: readonly LonLat[],
  side: PoleSide | undefined,
  run: (page: Page, file: string) => Promise<void>,
): Promise<void> {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`v${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId('A'),
    createBasicAttributes('国 A', 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId('r-A'), vertices.map((v) => v.id), undefined, side)]),
  );
  const file = writeProjectFile('country.gimoza', {
    histories: [history('A', [{ year: 1000, features: [feature], vertices }])],
  });
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, file)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await jumpToYear(page, 1000);
    await run(page, file);
  } finally {
    await app.close();
  }
}

/** 閲覧のみで `point` をクリックしたときに選ばれる国の番号。 */
export async function ownerAt(page: Page, point: LonLat): Promise<string> {
  await clickWorld(page, point);
  return activeFeature(page);
}
