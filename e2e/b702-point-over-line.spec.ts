// B702: 同じ座標にある点情報の本体と線の端のうち、等距離では手前に描く点を選ぶ。実画面で線の
// 外側から点のマークをクリックするため、ピクセルの端数によって線分の方が近くなることはない。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test, expect } from '@playwright/test';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { fid, history } from '../src/domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../src/domain/feature';
import { asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { jumpToYear, launchApp, leaveViewMode, loadProject, worldToClient } from './helpers';

for (const reverse of [false, true]) {
  test(`B702: 点と線の記録順が逆=${String(reverse)} でも点を選ぶ`, async () => {
    const color = createColorInfo(false, '#102030', '#405060', '#708090');
    const point = createVertex(asVertexId('point-v'), { lon: 0, lat: 0 });
    const a = createVertex(asVertexId('line-a'), { lon: 0, lat: 0 });
    const b = createVertex(asVertexId('line-b'), { lon: 30, lat: 0 });
    const p = createPointFeature(fid('P'), createBasicAttributes('町', 0, 1), color, point.id);
    const l = createLineFeature(fid('L'), createBasicAttributes('道', 0, 1), color, [a.id, b.id]);
    const histories = [
      history('P', [{ year: 1000, features: [p], vertices: [point] }]),
      history('L', [{ year: 1000, features: [l], vertices: [a, b] }]),
    ];
    const path = test.info().outputPath('point-line.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({ ...buildEmptyProject(), histories: reverse ? histories.reverse() : histories }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1100);
      const at = await worldToClient(page, { lon: 0, lat: 0 });
      await page.mouse.click(Math.floor(at.x) - 2, Math.round(at.y));
      await expect(page.getByTestId('app-active-feature')).toHaveText('P');
      await expect(page.getByTestId('app-active-vertex')).toHaveText('');
      await leaveViewMode(page);
      const select = page.getByTestId('tool-edit.select');
      if ((await select.getAttribute('aria-pressed')) !== 'true') await select.click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      const here = await worldToClient(page, { lon: 0, lat: 0 });
      await page.mouse.click(Math.floor(here.x) - 2, Math.round(here.y));
      await expect(page.getByTestId('app-active-feature')).toHaveText('P');
      await expect(page.getByTestId('app-active-vertex')).toHaveText('');
      // 端から離れなければ線の本体を押せる。
      const midway = await worldToClient(page, { lon: 15, lat: 0 });
      await page.mouse.click(midway.x, midway.y);
      await expect(page.getByTestId('app-active-feature')).toHaveText('L');
    } finally {
      await app.close();
    }
  });
}
