// 錨編集: 解散後の直轄領の所属、写した区間の外にある上位領域の錨を残す。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

import { syncAggregateChildIds } from '../src/domain/affiliation/interval-edit';
import { createColorInfo } from '../src/domain/attributes';
import { aggregate, fid, history, leafTile } from '../src/domain/deletion/fixtures';
import type { Feature } from '../src/domain/feature';
import { serialize } from '../src/domain/persistence';
import { getCalendar } from '../src/domain/time/calendar';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, openPropertySection } from './helpers';

const color = createColorInfo(false, '#102030', '#405060', '#708090');
function world(released: boolean) {
  const a = leafTile('a', 0, 0, 20, 20, released ? 'p' : undefined);
  const q0 = leafTile('q0', 50, 20, 10, 10, 'q');
  const old: Feature = released ? { ...a.feature, directDomain: true, color } : { ...a.feature, color };
  const normal = { ...a.feature, parentId: fid('q'), color };
  const histories = [
    ...(released ? [history('p', [{ year: 1000, end: 1200, features: [aggregate('p', ['a'])], vertices: [] }])] : []),
    history('a', [
      { year: 1000, features: [old], vertices: a.vertices },
      { year: 1300, features: [old], vertices: a.vertices },
      { year: 1500, features: [normal], vertices: a.vertices },
    ]),
    history('q', [{ year: 1000, features: [aggregate('q', ['q0'])], vertices: [] }]),
    history('q0', [{ year: 1000, features: [q0.feature], vertices: q0.vertices }]),
  ];
  return {
    ...buildEmptyProject(),
    histories: syncAggregateChildIds(histories, [fid('p'), fid('q')], getCalendar('gregorian')),
  };
}

async function select(page: Page, id: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId(`feature-list-item-${id}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(id);
  await page.getByTestId('sidebar-tab-properties').click();
  await openPropertySection(page, 'anchor-section');
}

for (const released of [true, false]) {
  test(released ? 'B530: 解散の年はふつうの地物として所属を写せる' : 'B531: 後の錨から所属を写しても行き先の後の錨を残す', async () => {
    const project = world(released);
    const path = test.info().outputPath('anchor-edit.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({ manifest: serialize(project), baseMapImage: new Uint8Array() }));
    const formerQ = project.histories.find(h => h.featureId === fid('q'))!.series.entries.find(e => e.start.year === 1500)!;
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1300);
      await enterEditMode(page);
      await select(page, 'a');
      const parent = page.getByTestId('parent-value');
      await expect(parent).toHaveText(PROPERTY_STRINGS.parentNone);
      // 1300年は記録の解散後に普通の最上位の地物として存在する。
      await page.getByTestId('anchor-edit-open-anchor-a-1').click();
      await expect(page.getByTestId('anchor-edit-parent-newer')).toBeEnabled();
      await page.getByTestId('anchor-edit-parent-newer').click();
      await page.getByTestId('anchor-edit-confirm').click();
      await expect(page.getByTestId('anchor-edit')).toHaveCount(0);
      await expect(parent).toHaveText('agg-q');

      // 入力欄から焦点を外し、実際の取り消し・やり直しを通す。
      await page.getByTestId('statusbar-result').click();
      await expect(page.getByTestId('app-focus-owner')).toHaveText('map');
      await page.keyboard.press('Control+z');
      await expect(parent).toHaveText(PROPERTY_STRINGS.parentNone);
      await page.keyboard.press('Control+y');
      await expect(parent).toHaveText('agg-q');

      // 行き先 q の 1500 年にできていた歴史の錨を吸収しない。
      await jumpToYear(page, 1500);
      await select(page, 'q');
      await expect(page.getByTestId(`anchor-row-${formerQ.anchor.id}`)).toBeVisible();
      await expect(page.getByTestId(`anchor-row-${formerQ.anchor.id}`)).toContainText('1500年');
    } finally {
      await app.close();
    }
  });
}
