// マニュアルの章「世界を一周する土地」（`manual/site/pages/world-circling.html`）の静止画。
//
// 見本の世界は小さく作る。下絵は海と 1 つの大陸だけで、この場で PNG に書く（{@link basemapPng}）。形を描く場面は、
// 本物の画面を実入力で操作する。描いた後の場面は、同じ形の国を入れたファイルから始める。
//
// 写し直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/world-circling-stills.spec.ts
// 出力は `manual/dist/stills/circling-*.png`。

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import { expect, test, type Page } from '@playwright/test';

import { createBasicAttributes, createColorInfo, DECORATIVE_OPEN_END_YEAR } from '../../src/domain/attributes';
import { FULL_WORLD_META } from '../../src/domain/basemap/preset';
import { deriveSelectedColor } from '../../src/domain/coloring/color-math';
import { colorAtIndex, DEFAULT_PALETTE } from '../../src/domain/coloring/palette';
import { history } from '../../src/domain/deletion/fixtures';
import { createLeafFeature } from '../../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../src/domain/ids';
import { serialize } from '../../src/domain/persistence';
import { createShape, createTerritoryRing, POLE_SIDE, type PoleSide } from '../../src/domain/ring';
import { createVertex } from '../../src/domain/vertex';
import { buildTmap } from '../../src/shell/io/tmap';
import { ADD_STRINGS } from '../../src/ui/add/strings';
import { GUIDE_STRINGS } from '../../src/ui/conflict/strings';
import { REPLACED_BASEMAP_SOURCE } from '../../src/ui/file-ops/basemap-replace';
import { buildEmptyProject } from '../../src/ui/file-ops/save-context';
import { LONGITUDE_SHIFT_TEXT } from '../../src/ui/map/strings';
import { OUTLINE_STRINGS } from '../../src/ui/property/outline-strings';
import { enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from '../helpers';
import { makeScenarioWorkDir, MANUAL_STILL_DIR } from './recorder';
import { setListHeight } from './sample';

type LonLat = readonly [number, number];

const YEAR = 1000;

/** 南の大陸の海岸線（西から東へ、経度の順）。 */
const COAST: readonly LonLat[] = [
  [-170, -52], [-140, -44], [-110, -57], [-80, -48], [-50, -37], [-20, -50],
  [10, -44], [40, -56], [70, -46], [100, -35], [130, -52], [155, -43],
];
/** 大陸の中の、極を囲む線。 */
const INNER: readonly LonLat[] = [[-140, -70], [-70, -74], [0, -68], [70, -74], [140, -70]];
/** 昔の描き方の国: 海岸線の両端を地図の左右の端に置き、下の端まで下ろす。 */
const FRAME: readonly LonLat[] = [
  [-180, -48], ...COAST, [180, -48], [180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
];

/** 海と南の大陸を塗った 2:1 の下絵。面の色が見分けられるよう、薄い色にする。 */
function basemapPng(): Uint8Array {
  const width = 1440;
  const height = 720;
  const sea = [0xd6, 0xe4, 0xec];
  const land = [0xc9, 0xd3, 0xa2];
  const [first, last] = [COAST[0]!, COAST.at(-1)!];
  const coast: readonly LonLat[] = [[last[0] - 360, last[1]], ...COAST, [first[0] + 360, first[1]]];
  const coastLat = (lon: number): number => {
    const i = coast.findIndex(([at]) => at > lon);
    const [[west, a], [east, b]] = [coast[i - 1]!, coast[i]!];
    return a + ((b - a) * (lon - west)) / (east - west);
  };
  const rows = Buffer.alloc((1 + width * 3) * height);
  for (let x = 0; x < width; x += 1) {
    const edge = coastLat(((x + 0.5) * 360) / width - 180);
    for (let y = 0; y < height; y += 1) {
      const lat = 90 - ((y + 0.5) * 180) / height;
      rows.set(lat < edge ? land : sea, y * (1 + width * 3) + 1 + x * 3);
    }
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8); // 8 ビットの RGB
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

interface Country {
  readonly id: string;
  readonly name: string;
  readonly points: readonly LonLat[];
  readonly side?: PoleSide;
}
const COUNTRY_A: Country = { id: 'A', name: '国 A', points: COAST, side: POLE_SIDE.South };

/** 見本の世界のファイルを書いて開き、存在する年へ移って、編集できるようにする。 */
async function openWorld(page: Page, dir: string, countries: readonly Country[]): Promise<void> {
  const histories = countries.map(({ id, name, points, side }, i) => {
    const vertices = points.map(([lon, lat]) => createVertex(asVertexId(`v${String(lon)}/${String(lat)}`), { lon, lat }));
    const fill = colorAtIndex(DEFAULT_PALETTE, i);
    const feature = createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(name, YEAR, DECORATIVE_OPEN_END_YEAR),
      createColorInfo(true, fill, deriveSelectedColor(fill), '#1b2a35'),
      createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id), undefined, side)]),
    );
    return history(id, [{ year: YEAR, features: [feature], vertices }]);
  });
  const project = { ...buildEmptyProject(), histories, baseMap: { source: REPLACED_BASEMAP_SOURCE, meta: FULL_WORLD_META } };
  const file = join(dir, '見本の世界.gimoza');
  writeFileSync(file, buildTmap({ manifest: serialize(project), baseMapImage: basemapPng() }));
  expect(await loadProject(page, file)).toBe('loaded');
  await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
  await jumpToYear(page, YEAR);
  await enterEditMode(page);
}

async function clickAt(page: Page, [lon, lat]: LonLat): Promise<void> {
  const at = await worldToClient(page, { lon, lat });
  await page.mouse.click(at.x, at.y);
}

async function still(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(MANUAL_STILL_DIR, `circling-${name}.png`) });
}

async function saveNew(page: Page, name: string): Promise<void> {
  await page.getByTestId('add-name').fill(name);
  await page.getByTestId('add-save').click();
  await expect(page.getByTestId('add-property-form')).toHaveCount(0);
}

/** ポインタを地図の外の余白へ離し、ツールバーの説明の吹き出しを消す。 */
async function leaveTools(page: Page): Promise<void> {
  await page.mouse.move(545, 100);
}

/** 右サイドバーの「輪郭」の行を、見える所へ出す。 */
async function showOutlineRow(page: Page, value: string): Promise<void> {
  await leaveTools(page);
  const row = page.getByTestId('outline-row');
  await expect(page.getByTestId('outline-value')).toHaveText(value);
  await row.scrollIntoViewIfNeeded();
}

/** 国を選択する。 */
async function select(page: Page, at: LonLat): Promise<void> {
  await page.getByTestId('tool-edit.select').click();
  await clickAt(page, at);
  await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
}

/** 場面 1 つ。アプリを起動し、見本の世界を開いてから `run` を通す。 */
function scene(name: string, countries: readonly Country[], run: (page: Page) => Promise<void>): void {
  test(name, async () => {
    mkdirSync(MANUAL_STILL_DIR, { recursive: true });
    const work = makeScenarioWorkDir();
    const { app, page } = await launchApp({ extraArgs: ['--force-device-scale-factor=1'] });
    try {
      await openWorld(page, work, countries);
      // 一覧は 3 行が見えれば足りる。右サイドバーの「輪郭」の行を見せるために縮める。
      await setListHeight(page, 180);
      await run(page);
    } finally {
      await app.close();
      rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
}

scene('海岸線をたどって描く', [], async (page) => {
  await page.getByTestId('tool-add.area').click();
  for (const point of COAST.slice(0, 8)) await clickAt(page, point);
  await still(page, 'coast');
  for (const point of COAST.slice(8)) await clickAt(page, point);
  await clickAt(page, COAST[0]!);
  await expect(page.getByTestId('option-bar-target')).toContainText(ADD_STRINGS.circlingState(POLE_SIDE.South));
  await still(page, 'closed');
  await page.getByTestId('add-complete').click();
  await saveNew(page, '国 A');
  await page.getByTestId('tool-edit.select').click();
  await showOutlineRow(page, ADD_STRINGS.circlingState(POLE_SIDE.South));
  await still(page, 'made');
});

scene('頂点 1 個で緯度の円にする', [], async (page) => {
  await page.getByTestId('tool-add.area').click();
  await clickAt(page, [20, 70]);
  await expect(page.getByTestId('add-circle-world')).toHaveText(ADD_STRINGS.circleWorld);
  await still(page, 'one');
  await page.getByTestId('add-circle-world').click();
  await expect(page.getByTestId('option-bar-target')).toContainText(ADD_STRINGS.circlingState(POLE_SIDE.North));
  await still(page, 'circle');
});

scene('極まで届く国境線を描く', [COUNTRY_A], async (page) => {
  await page.getByTestId('tool-add.area').click();
  for (const point of COAST.slice(5, 8)) await clickAt(page, point);
  await page.getByTestId('option-snap-button').click();
  await page.getByTestId('add-grid-snap').check();
  await page.getByTestId('option-snap-button').click();
  await expect(page.getByTestId('option-snap-panel')).toBeHidden();
  await clickAt(page, [10, -87]);
  await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
  // 地図の外の余白へ離すと、世界の外には配置できないという案内が出る。右サイドバーへ離す。
  await page.mouse.move(1140, 480);
  await still(page, 'pole-line');
  await page.getByTestId('add-complete').click();
  await page.getByTestId('add-name').fill('国 B');
  await page.getByTestId('add-parent').selectOption({ label: ADD_STRINGS.parentNone });
  await page.getByTestId('add-save').click();
  const dialog = page.getByTestId('conflict-dialog');
  await dialog.getByRole('button', { name: GUIDE_STRINGS.close, exact: true }).click();
  await dialog.getByRole('radio').nth(1).click();
  await page.getByTestId('conflict-apply').click();
  await expect(dialog).toHaveCount(0);
  await page.getByTestId('tool-edit.select').click();
  // 国 A と国 B の 2 行を見せる。
  await setListHeight(page, 260);
  await leaveTools(page);
  await expect(page.locator('[data-testid^="feature-list-item-"]')).toHaveCount(2);
  await still(page, 'pole-made');
});

scene('一周の穴をあける', [COUNTRY_A], async (page) => {
  await page.getByTestId('tool-edit.ring').click();
  await clickAt(page, [0, -58]);
  for (const point of INNER) await clickAt(page, point);
  await still(page, 'hole');
  await page.getByTestId('ring-edit-confirm').click();
  await select(page, [0, -58]);
  await showOutlineRow(page, OUTLINE_STRINGS.circlingWithHoles(1));
  await still(page, 'band');
});

scene('世界の全部を 1 つの国にする', [], async (page) => {
  await page.getByTestId('tool-add.area').click();
  for (const name of ['国 A', '国 B']) {
    await clickAt(page, [20, 0]);
    await page.getByTestId('add-circle-world').click();
    // 赤道では北極側が土地になる。国 B は南極側にする。
    if (name === '国 B') await page.getByTestId('option-bar').getByRole('button', { name: ADD_STRINGS.flipCirclingSide, exact: true }).click();
    await page.getByTestId('add-complete').click();
    await saveNew(page, name);
  }
  await page.getByTestId('tool-edit.merge').click();
  await clickAt(page, [40, 50]);
  await clickAt(page, [40, -50]);
  await page.getByTestId('merge-confirm').click();
  await page.getByTestId('merge-options-confirm').click();
  await expect(page.getByTestId('merge-options-dialog')).toHaveCount(0);
  await select(page, [0, 40]);
  await showOutlineRow(page, OUTLINE_STRINGS.wholeWorld);
  await still(page, 'whole');
});

scene('昔の描き方の面を変換する', [{ id: 'A', name: '国 A', points: FRAME }], async (page) => {
  // 地図の端に置いた辺が見えるように、経度 180 度を真ん中にする。
  await page.getByRole('button', { name: LONGITUDE_SHIFT_TEXT.presetPacific }).click();
  await select(page, [120, -65]);
  await showOutlineRow(page, OUTLINE_STRINGS.mapFrame);
  await still(page, 'frame');
  await page.getByTestId('outline-convert').click();
  await showOutlineRow(page, ADD_STRINGS.circlingState(POLE_SIDE.South));
  await still(page, 'converted');
});

scene('州を追加する', [COUNTRY_A], async (page) => {
  await page.getByTestId('tool-add.area').click();
  for (const point of [[-60, -52], [-20, -58], [0, -72], [-50, -74], [-80, -62]] as const) await clickAt(page, point);
  await page.getByTestId('add-complete').click();
  await expect(page.getByTestId('add-parent')).toHaveValue('A');
  await saveNew(page, '州 1');
  await page.getByTestId('tool-edit.select').click();
  // 国 A・州 1・直轄領の 3 行を見せる。
  await setListHeight(page, 260);
  await leaveTools(page);
  await expect(page.locator('[data-testid^="feature-list-item-"]')).toHaveCount(3);
  await still(page, 'province');
});

scene('重なりを解決する', [COUNTRY_A], async (page) => {
  await page.getByTestId('tool-add.area').click();
  for (const point of [[82, -25], [118, -25], [120, -40], [80, -38]] as const) await clickAt(page, point);
  await page.getByTestId('add-complete').click();
  await page.getByTestId('add-name').fill('国 B');
  await page.getByTestId('add-save').click();
  const dialog = page.getByTestId('conflict-dialog');
  await dialog.getByRole('button', { name: GUIDE_STRINGS.close, exact: true }).click();
  await dialog.getByRole('radio').first().click();
  await still(page, 'overlap');
});

scene('分断線で分割する', [COUNTRY_A], async (page) => {
  await page.getByTestId('tool-edit.knife').click();
  await clickAt(page, [0, -65]);
  for (const point of [[-90, -40], [-70, -70], [-20, -72], [0, -35]] as const) await clickAt(page, point);
  await still(page, 'cut');
});
