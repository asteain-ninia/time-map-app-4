// B587: 地図の深さを変えても、国の塗り分けと直轄領の追随が実際の表示・保存記録と一致する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createColorInfo, withName } from '../src/domain/attributes';
import { DEFAULT_BASE_COLORS } from '../src/domain/coloring';
import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { defaultDirectDomainName } from '../src/domain/promotion/direct-domain';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { STYLE_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, openDepthOptions, openPropertySection } from './helpers';

const blue = DEFAULT_BASE_COLORS[0]!;
const orange = DEFAULT_BASE_COLORS[1]!;
const green = DEFAULT_BASE_COLORS[2]!;
const manual = '#324567';
const col = (fill: string, auto = true) => createColorInfo(auto, fill, fill, '#111111');

function writeWorld(): string {
  const d = leafTile('D', 0, 0, 10, 10, 'P');
  const u = leafTile('U', 0, 20, 10, 10, 'P');
  const e = leafTile('E', 40, 20, 10, 10, 'P');
  const q = leafTile('Q', 10, 0, 10, 10, undefined, [d]);
  const histories = [
    history('P', [1000, 1400].map((year) => ({ year, features: [{ ...aggregate('P'), color: col(year === 1000 ? blue : green) }], vertices: [] }))),
    history('D', [1000, 1400].map((year) => ({ year, features: [{ ...d.feature, attributes: withName(d.feature.attributes, defaultDirectDomainName('P')),
      directDomain: true as const, color: col(year === 1000 ? blue : green) }], vertices: d.vertices }))),
    history('U', [{ year: 1000, features: [{ ...u.feature, color: col(green) }], vertices: u.vertices }]),
    history('E', [{ year: 1000, features: [{ ...e.feature, color: col(manual, false), directDomain: true as const,
      directDomainColorByUser: true as const }], vertices: e.vertices }]),
    history('Q', [{ year: 1000, features: [{ ...q.feature, color: col(orange) }], vertices: q.vertices }]),
  ];
  const path = test.info().outputPath('country-color.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize({ ...buildEmptyProject(), histories }), baseMapImage: new Uint8Array() }));
  return path;
}

async function styleOf(page: Page, id: string) {
  await page.getByTestId('sidebar-tab-list').click();
  const row = page.getByTestId('feature-list-item-' + id);
  if (!(await row.isVisible()) && (id === 'D' || id === 'E')) await page.getByTestId('ledger-expand-P').click();
  await row.click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(id);
  await page.getByTestId('sidebar-tab-properties').click();
  await openPropertySection(page, 'style-section');
  const section = page.getByTestId('style-section');
  return { auto: section.getByLabel(STYLE_STRINGS.autoColorLabel), fill: section.getByLabel(STYLE_STRINGS.fillColorLabel, { exact: true }) };
}
async function key(page: Page, chord: string): Promise<void> {
  await page.getByTestId('statusbar-result').click();
  await expect(page.getByTestId('app-focus-owner')).toHaveText('map');
  await page.keyboard.press(chord);
}
async function drawn(page: Page, id: string): Promise<string | undefined> {
  return page.evaluate((id) => (window as unknown as {
    __E2E__: { getDrawnFeatureFills: () => Record<string, string> };
  }).__E2E__.getDrawnFeatureFills()[id], id);
}
async function depth(page: Page, value: 0 | 1): Promise<void> {
  await openDepthOptions(page);
  await page.getByTestId('global-depth-slider').fill(String(value));
  await expect(page.getByTestId('global-depth-readout')).toContainText('深さ: ' + String(value));
  await page.getByTestId('option-depth-button').click();
}

test('B587: 手動色の隣の国・直轄領・歴史の錨を保存と取り消しまで確かめる', async () => {
  const path = writeWorld();
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await jumpToYear(page, 1200);
    await enterEditMode(page);
    await depth(page, 0);
    await expect.poll(() => drawn(page, 'P')).toBe(blue);
    const q = await styleOf(page, 'Q');
    await q.auto.uncheck();
    await q.fill.fill(blue);
    await page.getByTestId('save-button').click();
    await expect(page.getByTestId('save-button')).toBeDisabled();
    const p = await styleOf(page, 'P');
    await expect(p.fill).not.toHaveValue(blue);
    const color = await p.fill.inputValue();
    await key(page, 'Escape');
    await expect.poll(() => drawn(page, 'P')).toBe(color);
    await expect.poll(() => drawn(page, 'Q')).toBe(blue);
    await depth(page, 1);
    await expect.poll(() => drawn(page, 'D')).toBe(color);
    await expect.poll(() => drawn(page, 'E')).toBe(manual);
    await expect((await styleOf(page, 'D')).fill).toHaveValue(color);
    await key(page, 'Control+z');
    await expect((await styleOf(page, 'P')).fill).toHaveValue(blue);
    await key(page, 'Control+y');
    await expect((await styleOf(page, 'P')).fill).toHaveValue(color);
    await jumpToYear(page, 1199);
    await expect((await styleOf(page, 'P')).fill).toHaveValue(blue);
    await jumpToYear(page, 1400);
    await expect((await styleOf(page, 'P')).fill).toHaveValue(green);
    await expect((await styleOf(page, 'D')).fill).toHaveValue(green);
    await key(page, 'Control+s');
    await page.getByTestId('overwrite-confirm').click();
    await expect(page.getByTestId('app-identity-dirty')).toHaveCount(0);
    expect(await loadProject(page, path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await jumpToYear(page, 1200);
    await depth(page, 1);
    await expect((await styleOf(page, 'P')).fill).toHaveValue(color);
    await expect((await styleOf(page, 'D')).fill).toHaveValue(color);
    await expect((await styleOf(page, 'E')).fill).toHaveValue(manual);
  } finally { await app.close(); }
});
