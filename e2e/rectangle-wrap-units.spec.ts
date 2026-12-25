// 矩形選択の画素/経度単位。実マウスの画面内対照と、捕捉中の画面外座標列を同じ入力層で確かめる。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { armVertexTool, jumpToYear, launchApp, liveCamera, loadProject, selectedVertexIds, worldToClient } from './helpers';

for (const { lon, start, shortFinish, finish } of [
  { lon: -180, start: -170, shortFinish: -190, finish: -2170 },
  { lon: 176, start: 170, shortFinish: 190, finish: 2170 },
]) {
  test(`日付変更線の${lon}度側：捕捉ドラッグの画面外の端点で頂点を失わない`, async () => {
    const tile = leafTile('face', lon, 0, 4, 4);
    const empty = buildEmptyProject();
    const path = test.info().outputPath('wrap.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({
        ...empty,
        histories: [history('face', [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])],
        uiSettings: { ...empty.uiSettings!, project: { ...empty.uiSettings!.project, zoomMin: 2, zoomMax: 2 } },
      }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 1600, height: 800 });
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1100);
      await armVertexTool(page);
      const layer = page.getByTestId('map-input-layer');
      await expect.poll(async () => (await liveCamera(page)).zoom).toBe(2);
      const camera = await liveCamera(page);
      expect(camera.centerLon).toBe(0);
      const from = await worldToClient(page, { lon: start, lat: -10 });
      const short = await worldToClient(page, { lon: shortFinish, lat: 10 });
      const end = await worldToClient(page, { lon: finish, lat: 10 });
      const box = (await layer.boundingBox())!;
      expect(Math.min(from.x, short.x)).toBeGreaterThan(box.x);
      expect(Math.max(from.x, short.x)).toBeLessThan(box.x + box.width);
      const ids = tile.vertices.map(v => String(v.id)).sort();
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(short.x, short.y, { steps: 6 });
      await page.mouse.up();
      await expect.poll(() => selectedVertexIds(page)).toEqual(ids);

      // 操作が届かず直前の選択が残っただけ、という偽陽性を防ぐ。
      await page.mouse.click(from.x, from.y);
      await expect.poll(() => selectedVertexIds(page)).toEqual([]);

      // Playwrightのマウスでは別モニターの座標を再現できない。捕捉中に入力層に届く座標列のみ
      // DOMイベントで与え、同じ製品のディスパッチ・選択・描画を通す。OSの捕捉自体は別途確認が必要。
      await layer.evaluate((el, { from, end }) => {
        const send = (type: string, p: { x: number; y: number }, buttons: number): void => {
          el.dispatchEvent(new PointerEvent(type, {
            bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons,
            clientX: p.x, clientY: p.y,
          }));
        };
        send('pointerdown', from, 1);
        for (let i = 1; i <= 4; i += 1) {
          send('pointermove', { x: from.x + (end.x - from.x) * i / 4, y: from.y + (end.y - from.y) * i / 4 }, 1);
        }
        send('pointerup', end, 0);
      }, { from, end });
      await expect.poll(() => selectedVertexIds(page)).toEqual(ids);
      expect(await liveCamera(page)).toEqual(camera);
    } finally {
      await app.close();
    }
  });
}
