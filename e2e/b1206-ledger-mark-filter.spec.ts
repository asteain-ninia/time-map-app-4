// B1206: 自動・手動の展開にかかわらず、絞り込み件数と一括チェックの相手は一致する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { LEDGER_STRINGS } from '../src/ui/discovery/strings';
import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';

function fixture(): string {
  const path = test.info().outputPath('b1206-list.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  const children = ['a', 'b', 'c', 'x'].map((id, i) => {
    const t = leafTile(id, -60 + i * 30, 0, 14, 14, id === 'x' ? undefined : 'P');
    const name = ['青共和国', '赤共和国', '緑王国', '離れた島'][i]!;
    const feature = { ...t.feature, attributes: { ...t.feature.attributes, name } };
    return history(id, [{ year: 1000, features: [feature], vertices: t.vertices }]);
  });
  const parent = aggregate('P');
  const histories = [history('P', [{ year: 900, features: [
    { ...parent, attributes: { ...parent.attributes, name: '連合親' } },
  ], vertices: [] }]), ...children];
  writeFileSync(path, buildTmap({ manifest: serialize({ ...buildEmptyProject(), histories }), baseMapImage: new Uint8Array() }));
  return path;
}

test('B1206: 一致しない文脈の行を対象にせず、手で付けた印は残す', async () => {
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, fixture())).toBe('loaded');
    await enterEditMode(page); await jumpToYear(page, 1100);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('list-shape-tree').click();
    const mark = (id: string) => page.getByTestId('ledger-mark-' + id);
    await mark('x').click();
    await page.getByTestId('ledger-expand-P').click(); // 手で開く
    await page.getByTestId('unified-list-filter').fill('共和国');
    await expect(page.getByTestId('unified-list-count')).toHaveText(LEDGER_STRINGS.countFiltered(2, 5));
    await expect(mark('c')).toBeVisible();
    await page.getByTestId('ledger-marks-all').click();
    await expect(mark('a')).toBeChecked(); await expect(mark('b')).toBeChecked();
    await expect(mark('P')).not.toBeChecked(); await expect(mark('c')).not.toBeChecked();
    await expect(page.getByTestId('ledger-marked-count')).toHaveText(LEDGER_STRINGS.markedCount(3));
    await expect(page.getByTestId('statusbar-result')).toContainText(LEDGER_STRINGS.markAllVisibleDone(2));
    await mark('c').click(); // 一致しない子の明示チェック
    await page.getByTestId('ledger-expand-P').click(); // 畳んでも一致集合は同じ
    await expect(mark('a')).toHaveCount(0);
    await page.getByTestId('ledger-marks-none').click();
    await expect(page.getByTestId('ledger-marked-count')).toHaveText(LEDGER_STRINGS.markedCount(2));
    await expect(page.getByTestId('statusbar-result')).toContainText(LEDGER_STRINGS.markAllVisibleCleared(2));
    await page.getByTestId('ledger-expand-P').click();
    await expect(mark('a')).not.toBeChecked(); await expect(mark('b')).not.toBeChecked();
    await expect(mark('P')).not.toBeChecked(); await expect(mark('c')).toBeChecked();
    await page.getByTestId('unified-list-filter').fill('');
    await expect(mark('x')).toBeChecked();
    await expect(page.getByTestId('app-can-undo')).toHaveText('0');
  } finally {
    await app.close();
  }
});
