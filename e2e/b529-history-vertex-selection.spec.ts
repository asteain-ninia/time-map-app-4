// B529: 表示している年に残る角まで、別の年の頂点移動をやり直したときに外さない。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test, expect } from '@playwright/test';
import { withAutoColorEnabled } from '../src/domain/attributes';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { armVertexTool, committedVertices, jumpToYear, launchApp, loadProject, selectedVertexIds, worldToClient } from './helpers';

for (const later of ['carry', 'stop'] as const) {
  test(`B529: ${later === 'carry' ? '反映する' : '反映しない'} 1300年で元に戻す・やり直すとき、選んだ角を保つ`, async () => {
    const tile = leafTile('a', -20, -20, 40, 40);
    const slice = (year: number, name: string, changed = false) => ({
      year,
      features: [{ ...tile.feature, attributes: { ...tile.feature.attributes, name }, color: withAutoColorEnabled(tile.feature.color, false) }],
      vertices: tile.vertices.map((v, i) => changed && i === 2 ? createVertex(v.id, { lon: 25, lat: 25 }) : v),
    });
    const path = test.info().outputPath('history-vertex.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({ ...buildEmptyProject(), histories: [history('a', [slice(1000, '甲'), slice(1300, '乙', later === 'stop')])] }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1150);
      await armVertexTool(page);
      await page.getByTestId('feature-list-item-a').click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      const original = await committedVertices(page, 'a');
      expect(original.get('v-a-2')).toEqual({ lon: 20, lat: 20 });
      const from = await worldToClient(page, { lon: 20, lat: 20 });
      const to = await worldToClient(page, { lon: 10, lat: 10 });
      await page.mouse.click(from.x, from.y);
      await expect.poll(() => selectedVertexIds(page)).toEqual(['v-a-2']);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
      await expect.poll(() => committedVertices(page, 'a')).not.toEqual(original);
      const after1150 = await committedVertices(page, 'a');
      const moved = [...after1150.keys()].find(id => !original.has(id));
      expect(moved).toBeDefined();
      await expect.poll(() => selectedVertexIds(page)).toEqual([moved!]);
      const status = page.getByTestId('statusbar-result');
      if (later === 'carry') await expect(status).toContainText('1300年以降の記録 1 件にも反映しました');
      else await expect(status).not.toContainText('にも反映しました');

      await jumpToYear(page, 1300);
      const expected = later === 'carry' ? moved! : 'v-a-2';
      await expect.poll(() => selectedVertexIds(page)).toEqual([expected]);
      const after1300 = await committedVertices(page, 'a');
      if (later === 'stop') expect(after1300.get(expected)).toEqual({ lon: 25, lat: 25 });
      else expect(after1300).toEqual(after1150);

      // 入力欄からフォーカスを外すだけ。地図を押して選び直さない。
      await status.click();
      await page.keyboard.press('Control+z');
      await expect(status).toContainText('元に戻しました: 甲の頂点の移動');
      await expect.poll(() => selectedVertexIds(page)).toEqual(['v-a-2']);
      const undone = await committedVertices(page, 'a');
      expect(undone.get('v-a-2')).toEqual(later === 'stop' ? { lon: 25, lat: 25 } : { lon: 20, lat: 20 });
      await page.keyboard.press('Control+y');
      await expect(status).toContainText('やり直しました: 甲の頂点の移動');
      await expect.poll(() => committedVertices(page, 'a')).toEqual(after1300);
      await expect.poll(() => selectedVertexIds(page)).toEqual([expected]);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      await expect(page.getByTestId('ledger-row-a')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('feature-list-item-a')).toContainText('乙');
    } finally {
      await app.close();
    }
  });
}
