// 第93キュー B561: 1000年に離れた面2枚を下位・上位の関係にし、右欄で開始を前に動かす順序を交換する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { defaultDirectDomainName } from '../src/domain/promotion/direct-domain';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import {
  clickClearOfStickyBars, enterEditMode, jumpToYear, launchApp, leafReport,
  loadProject, openPropertySection,
} from './helpers';

const names = { C: 'leaf-C', D: 'leaf-D' } as const;
const directName = defaultDirectDomainName(names.D);
const probes = [{ lon: 35, lat: 5 }, { lon: 55, lat: 5 }, { lon: 45, lat: 5 }];

async function selectRow(page: Page, id: 'C' | 'D'): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('list-shape-tree').click();
  await page.getByTestId('unified-list-filter').fill(names[id]);
  const row = page.getByTestId(`feature-list-item-${id}`);
  // 木が畳まれている下位領域だけは、平らな一覧でも選べる。
  if (!(await row.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false))) {
    await page.getByTestId('list-shape-flat').click();
  }
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(id);
}

async function moveStart(page: Page, id: 'C' | 'D'): Promise<void> {
  await jumpToYear(page, 1000);
  await selectRow(page, id);
  await page.getByTestId('sidebar-tab-properties').click();
  await openPropertySection(page, 'anchor-section');
  await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-summary-"]').first());
  await page.locator('[data-testid^="anchor-interval-start-"][data-testid$="-year"]').first().fill('900');
  await expect(page.getByTestId('save-button')).toBeEnabled();
  await page.getByTestId('save-button').click();
  await expect(page.getByTestId('save-button')).toBeDisabled();
  await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
}

for (const order of [['C', 'D'], ['D', 'C']] as const) {
  test(`第93 B561: ${order.join('→')} の順で開始を変更しても900年からDの直轄領の土地がある`, async () => {
    const c = leafTile('C', 30, 0, 10, 10);
    const d = leafTile('D', 50, 0, 10, 10);
    const path = test.info().outputPath('start-order.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({ manifest: serialize({
      ...buildEmptyProject(), histories: [
        history('C', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
        history('D', [{ year: 1000, features: [d.feature], vertices: d.vertices }]),
      ],
    }), baseMapImage: new Uint8Array() }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1000);
      await enterEditMode(page);
      await selectRow(page, 'C');
      await page.getByTestId('ledger-mark-C').check();
      await page.getByTestId('unified-list-filter').fill('');
      await page.getByTestId('tool-edit.reparent').click();
      await page.getByTestId('reparent-confirm').click();
      const dialog = page.getByTestId('reparent-options-dialog');
      await expect(dialog).toBeVisible();
      await page.getByTestId('reparent-parent-existing-pick-filter').fill(names.D);
      await page.getByTestId('reparent-parent-existing-pick-item-D').click();
      await expect(page.getByTestId('reparent-options-confirm')).toBeEnabled();
      await page.getByTestId('reparent-options-confirm').click();
      await expect(dialog).toHaveCount(0);
      await page.getByTestId('tool-edit.select').click();
      const original = await leafReport(page, { names: [names.C, directName], probes });
      expect(original.entries).toHaveLength(2);
      const direct = original.entries.find((e) => e.name === directName)!;
      expect(original.probeOwners).toEqual(['C', direct.id, null]);
      const directArea = direct.areaKm2!;
      expect(directArea).toBeGreaterThan(0);

      for (const id of order) await moveStart(page, id);
      for (const year of [900, 950, 999, 1000]) {
        await jumpToYear(page, year);
        const got = await leafReport(page, { names: [names.C, directName], probes });
        expect(got.entries, String(year)).toHaveLength(2);
        const domain = got.entries.find((e) => e.name === directName)!;
        expect(got.probeOwners).toEqual(['C', domain.id, null]);
        expect(Math.abs(domain.areaKm2! - directArea) / directArea).toBeLessThan(1e-6);
        expect(got.maxPairOverlapKm2).toBe(0);
      }
      await jumpToYear(page, 950);
      const currentDomain = (await leafReport(page, { names: [directName] })).entries[0]!;
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('list-shape-flat').click();
      await page.getByTestId('unified-list-filter').fill(directName);
      await page.getByTestId(`feature-list-item-${currentDomain.id}`).click();
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(page.getByTestId('parent-value')).toContainText(names.D);
      await jumpToYear(page, 899);
      expect((await leafReport(page, { names: [names.C, directName], probes })).probeOwners).toEqual([null, null, null]);
    } finally {
      await app.close();
    }
  });
}
