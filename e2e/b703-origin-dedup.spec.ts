// B703: 手で重複させた由来の表を開き、実画面の両側の行を読む。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';

import { fid, history, leafTile } from '../src/domain/deletion/fixtures';
import { ORIGIN_KIND } from '../src/domain/feature-origin';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { jumpToYear, launchApp, loadProject, worldToClient } from './helpers';

test('B703: 重複する由来は1行、同じ名前の別の地物は両方読める', async () => {
  const tile = (id: string, lon: number, year: number, name: string) => {
    const { feature, vertices } = leafTile(id, lon, 0, 8, 8);
    return history(id, [{ year, features: [{ ...feature, attributes: { ...feature.attributes, name } }], vertices }]);
  };
  const s = (id: string) => ({ id: fid(id), name: '控え' });
  const path = test.info().outputPath('duplicate-origins.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(),
      histories: [tile('a', 0, 1000, '同名'), tile('b', 10, 1000, '同名'), tile('c', 20, 1000, '別名'),
        tile('r', 30, 1500, '結果')],
      origins: [
        { featureId: fid('r'), kind: ORIGIN_KIND.Merge, sources: [s('a'), s('a'), s('b')] },
        { featureId: fid('r'), kind: ORIGIN_KIND.Merge, sources: [s('a'), s('c')] },
      ],
    }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1550);
    const pick = async (lon: number, id: string) => {
      const at = await worldToClient(page, { lon, lat: 4 });
      await page.mouse.click(at.x, at.y);
      await expect(page.getByTestId('app-active-feature')).toHaveText(id);
    };
    await pick(34, 'r');
    await expect(page.getByTestId('origin-line')).toHaveText(['1500年に「同名」、「同名」、「別名」を結合']);
    await pick(4, 'a');
    await expect(page.getByTestId('origin-line')).toHaveText(['1500年に結合して「結果」を作成']);
    await jumpToYear(page, 1600);
    await expect(page.getByTestId('origin-line')).toHaveText(['1500年に結合して「結果」を作成']);
  } finally {
    await app.close();
  }
});
