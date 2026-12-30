// B893（FR-77）: 追加の候補に、現在の記録での終了時点を表示する。
// 候補の番号・選択できること・保存結果は表示の追加で変えない。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { timePointYearMonthDay } from '../src/domain/time/time-point';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { armAddAreaTool, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';

test('途中で終了する国の候補に終了年月日が示され、選べる', async () => {
  const finite = leafTile('finite', -30, -15, 20, 30);
  const open = leafTile('open', 10, -15, 20, 30);
  const finiteHistory = history('finite', [{
    year: 1000, features: [{ ...finite.feature, attributes: { ...finite.feature.attributes, name: '海の国' } }], vertices: finite.vertices,
  }]);
  const entry = finiteHistory.series.entries[0]!;
  const openHistory = history('open', [{
    year: 1000, features: [{ ...open.feature, attributes: { ...open.feature.attributes, name: '山の国' } }], vertices: open.vertices,
  }]);
  const path = test.info().outputPath('add-parent-end.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize({
    ...buildEmptyProject(),
    histories: [
      { ...finiteHistory, series: { entries: [{ ...entry, end: timePointYearMonthDay(1234, 5, 6) }] } },
      openHistory,
    ],
  }), baseMapImage: new Uint8Array() }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1100);
    await armAddAreaTool(page);
    for (const [lon, lat] of [[-26, -10], [-14, -10], [-14, 8], [-26, 8]] as const) {
      const pos = await worldToClient(page, { lon, lat });
      await page.mouse.click(pos.x, pos.y);
    }
    await page.getByTestId('add-complete').click();
    const chooser = page.getByTestId('add-parent');
    await expect(chooser).toBeVisible();
    await expect(chooser.locator('option[value="finite"]')).toHaveText('海の国（現在の記録では1234年5月6日で終了）');
    await expect(chooser.locator('option[value="open"]')).toHaveText('山の国');
    await expect(chooser).toHaveValue('finite');
    await expect(chooser).toHaveAttribute('title', '海の国（現在の記録では1234年5月6日で終了）');
    await chooser.selectOption('');
    await expect(chooser).toHaveValue('');
    await chooser.selectOption('finite');
    await expect(chooser).toHaveValue('finite');
    await page.getByTestId('add-name').fill('海の州');
    await page.getByTestId('add-save').click();
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
