// B1085: 旧国が戻る年をまたいで国を動かすとき、共有辺は旧国の元の位置へ。
// 実際の地図の移動、年の移動、保存・開き直しで確認する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

import { aggregate, fid, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { defaultDirectDomainName } from '../src/domain/promotion/direct-domain';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { OVERWRITE_STRINGS } from '../src/ui/file-ops/strings';
import { committedVertices, jumpToYear, launchApp, leaveViewMode, loadProject, worldToClient } from './helpers';

function writeFixture(path: string): void {
  const d = leafTile('D', 4, 1, 8, 6, 'P');
  const h = leafTile('H', -40, -12, 7, 6, 'P');
  const y = leafTile('Y', 12, 1, 10, 6, undefined, [d]);
  if (d.feature.kind !== 'leaf' || y.feature.kind !== 'leaf') throw new Error('面情報の材料がない');
  const namedD = { ...d.feature, attributes: { ...d.feature.attributes, name: defaultDirectDomainName('旧国') } };
  const directD = { ...namedD, directDomain: true as const };
  const ordinaryD = { ...namedD, parentId: fid('N') };
  const oldCountry = aggregate('P');
  const newCountry = aggregate('N');
  const root = { ...buildEmptyProject(), histories: [
    history('P', [
      { year: 1000, end: 1700, features: [{ ...oldCountry, attributes: { ...oldCountry.attributes, name: '旧国' } }], vertices: [] },
      { year: 1900, features: [{ ...oldCountry, attributes: { ...oldCountry.attributes, name: '旧国' } }], vertices: [] },
    ]),
    history('H', [{ year: 1000, features: [h.feature], vertices: h.vertices }]),
    history('D', [
      { year: 1000, end: 1750, features: [directD], vertices: d.vertices },
      { year: 1750, end: 1900, features: [ordinaryD], vertices: d.vertices },
      { year: 1900, features: [directD], vertices: d.vertices },
    ]),
    history('N', [{ year: 1750, features: [{ ...newCountry, attributes: { ...newCountry.attributes, name: '新国' } }], vertices: [] }]),
    history('Y', [
      { year: 1000, end: 1750, features: [y.feature], vertices: y.vertices },
      { year: 1750, features: [{ ...y.feature, parentId: fid('N') }], vertices: y.vertices },
    ]),
  ] };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize(root), baseMapImage: new Uint8Array() }));
}

const entries = (vertices: Awaited<ReturnType<typeof committedVertices>>) => [...vertices].sort(([a], [b]) => a.localeCompare(b));
async function checkReturned(
  page: Page,
  originalD: Awaited<ReturnType<typeof committedVertices>>,
  movedPrivateY: Awaited<ReturnType<typeof committedVertices>>,
): Promise<void> {
  await jumpToYear(page, 1900);
  const restoredD = await committedVertices(page, 'D');
  const laterY = await committedVertices(page, 'Y');
  expect(entries(restoredD)).toEqual(entries(originalD));
  const shared = new Map([...laterY].filter(([id]) => restoredD.has(id)));
  expect(entries(shared)).toEqual(entries(new Map([...originalD].filter(([, p]) => p.lon === 12))));
  expect(entries(new Map([...laterY].filter(([id]) => !restoredD.has(id))))).toEqual(entries(movedPrivateY));
}

test('集約地物を動かすと旧国が戻る年だけ共有辺が戻り、私有角は移動後のまま残る', async () => {
  const path = test.info().outputPath('returning-domain.gimoza');
  writeFixture(path);
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1750);
    await leaveViewMode(page);
    await page.getByTestId('feature-list-item-N').click();
    await page.getByTestId('tool-edit.move').click();
    await expect(page.getByTestId('app-active-feature')).toHaveText('N');
    await page.getByTestId('option-snap-button').click();
    if (await page.getByTestId('snap-enabled').isChecked()) await page.getByTestId('snap-enabled').uncheck();
    if (await page.getByTestId('option-snap-button').getAttribute('aria-expanded') === 'true') {
      await page.getByTestId('option-snap-button').click();
    }

    const originalD = await committedVertices(page, 'D');
    const originalY = await committedVertices(page, 'Y');
    expect(originalD.size).toBe(4);
    expect(originalY.size).toBe(4);
    const from = await worldToClient(page, { lon: 17, lat: 4 });
    const to = await worldToClient(page, { lon: 25, lat: 9 });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => entries(await committedVertices(page, 'Y'))).not.toEqual(entries(originalY));
    const movedD = await committedVertices(page, 'D');
    const movedY = await committedVertices(page, 'Y');
    expect(entries(movedD)).not.toEqual(entries(originalD));
    expect(await page.getByTestId('conflict-dialog').count()).toBe(0);
    const movedPrivateY = new Map([...movedY].filter(([id]) => !movedD.has(id)));
    expect(movedPrivateY.size).toBe(2);
    expect([...movedY].filter(([id]) => movedD.has(id))).toHaveLength(2);
    await jumpToYear(page, 1899);
    expect(entries(await committedVertices(page, 'Y'))).toEqual(entries(movedY));
    await checkReturned(page, originalD, movedPrivateY);

    await page.keyboard.press('Control+s');
    await page.getByTestId('overwrite-confirm').click();
    await expect(page.getByTestId('statusbar-result')).toContainText(OVERWRITE_STRINGS.saved(basename(path)));
    expect(await loadProject(page, path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await checkReturned(page, originalD, movedPrivateY);
  } finally {
    await app.close();
  }
});
