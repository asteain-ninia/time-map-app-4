// B702: 同じ座標にある点情報の本体と線の端のうち、等距離では手前に描く点を選ぶ。実画面で線の
// 外側から点のマークをクリックするため、ピクセルの端数によって線分の方が近くなることはない。
import { test, expect } from '@playwright/test';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../src/domain/attributes';
import { fid, history } from '../src/domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../src/domain/feature';
import { asVertexId } from '../src/domain/ids';
import { createVertex } from '../src/domain/vertex';
import { jumpToYear, launchApp, leaveViewMode, loadProject, worldToClient } from './helpers';
import { writeProjectFile } from './fixtures/project-file';

for (const reverse of [false, true]) {
  test(`B702: 点と線の記録順が逆=${String(reverse)} でも点を選ぶ`, async () => {
    const color = createColorInfo(false, '#102030', '#405060', '#708090');
    const point = createVertex(asVertexId('point-v'), { lon: 0, lat: 0 });
    const a = createVertex(asVertexId('line-a'), { lon: 0, lat: 0 });
    const b = createVertex(asVertexId('line-b'), { lon: 30, lat: 0 });
    const p = createPointFeature(fid('P'), createBasicAttributes('町', 0, 1), pointLineColorOf(color), point.id);
    const l = createLineFeature(fid('L'), createBasicAttributes('道', 0, 1), pointLineColorOf(color), [a.id, b.id]);
    const histories = [
      history('P', [{ year: 1000, features: [p], vertices: [point] }]),
      history('L', [{ year: 1000, features: [l], vertices: [a, b] }]),
    ];
    const path = writeProjectFile('point-line.gimoza', { histories: reverse ? histories.reverse() : histories });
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
