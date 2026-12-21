import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { resolveAt } from '../src/domain/anchor-series';
import { asVertexId } from '../src/domain/ids';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { loadTmapBytes } from '../src/shell/io/load';
import { manifestToProject, serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { armVertexTool, committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';

test('B421 unshare then short drag', async () => {
  const a = leafTile('a', -20, -12, 20, 24);
  const b = leafTile('b', 0, -12, 20, 24, undefined, [a]);
  const path = test.info().outputPath('adjacent.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [a, b].map((t) => history(String(t.feature.id), [{ year: 1000, features: [t.feature], vertices: t.vertices }])),
    }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page,1150);
    await enterEditMode(page);
    await page.getByTestId('tool-edit.select').click();
    const body = await worldToClient(page, {lon:-10,lat:0});
    await page.mouse.click(body.x, body.y);
    await expect(page.getByTestId('app-active-feature')).toHaveText('a');
    await armVertexTool(page);
    const point = {lon:0,lat:12};
    const pos = await worldToClient(page, point);
    const before = await committedVertices(page,'a');
    const other = await committedVertices(page,'b');
    const old = [...other].find(([,p]) => p.lon === 0 && p.lat === 12)?.[0];
    expect(old).toBeDefined();
    expect(before.has(old!)).toBe(true);
    await page.mouse.click(pos.x,pos.y,{button:'right'});
    const menu = page.getByTestId('context-menu');
    await menu.locator('[data-item-kind="unshare"]').click();
    await expect(menu).toHaveCount(0);
    const detached = await committedVertices(page,'a');
    const own = [...detached].find(([id]) => !before.has(id))?.[0];
    expect(own).toBeDefined();
    expect(detached.get(own!)).toEqual(point);
    expect(detached.has(old!)).toBe(false);
    await page.mouse.move(pos.x,pos.y);
    await page.mouse.down();
    await page.mouse.move(pos.x-8,pos.y-2,{steps:4});
    await page.mouse.up();
    const after = await committedVertices(page,'a');
    expect(after.has(old!)).toBe(false);
    expect(after.has(own!)).toBe(true);
    expect(after.get(own!)).not.toEqual(point);
    expect(await committedVertices(page,'b')).toEqual(other);
    await page.keyboard.press('Control+s');
    await page.getByTestId('overwrite-confirm').click();
    await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
    const saved = loadTmapBytes(path,readFileSync(path));
    if (!saved.ok) throw new Error(saved.reason);
    const root = manifestToProject(saved.manifest);
    const at = (id: string) => {
      const h = root.histories.find((history) => history.featureId === id);
      if (h === undefined) throw new Error('missing history');
      const entry = resolveAt(h.series,timePointYear(1150),getCalendar(root.settings.calendarId));
      if (entry.kind !== 'present') throw new Error('missing active anchor');
      return entry.entry.anchor.snapshot.vertices.byId;
    };
    expect(at('a').get(asVertexId(own!))?.coordinate).toEqual(after.get(own!));
    expect(at('a').has(asVertexId(old!))).toBe(false);
    expect(at('b').get(asVertexId(old!))?.coordinate).toEqual(point);

    const moved = await worldToClient(page, after.get(own!)!);
    await page.mouse.move(moved.x,moved.y);
    await page.mouse.down();
    await page.mouse.move(pos.x-45,pos.y-2,{steps:4});
    await page.mouse.move(pos.x-8,pos.y-2,{steps:4});
    await page.mouse.up();
    await expect.poll(() => committedVertices(page,'a')).toEqual(before);
    await expect.poll(() => committedVertices(page,'b')).toEqual(other);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect.poll(() => committedVertices(page,'a')).toEqual(after);
  } finally { await app.close(); }
});

test('B421 unshare then drag the original partner side', async () => {
  const a = leafTile('a', -20, -12, 20, 24);
  const b = leafTile('b', 0, -12, 20, 24, undefined, [a]);
  const path = test.info().outputPath('adjacent-partner.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [a, b].map((t) => history(String(t.feature.id), [{ year: 1000, features: [t.feature], vertices: t.vertices }])),
    }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1150);
    await enterEditMode(page);
    await page.getByTestId('tool-edit.select').click();
    const bodyA = await worldToClient(page, { lon: -10, lat: 0 });
    await page.mouse.click(bodyA.x, bodyA.y);
    await expect(page.getByTestId('app-active-feature')).toHaveText('a');
    await armVertexTool(page);
    const point = { lon: 0, lat: 12 };
    const pos = await worldToClient(page, point);
    const beforeA = await committedVertices(page, 'a');
    const beforeB = await committedVertices(page, 'b');
    const old = [...beforeB].find(([, p]) => p.lon === 0 && p.lat === 12)?.[0];
    expect(old).toBeDefined();
    expect(beforeA.has(old!)).toBe(true);
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    const menu = page.getByTestId('context-menu');
    await menu.locator('[data-item-kind="unshare"]').click();
    await expect(menu).toHaveCount(0);
    const detachedA = await committedVertices(page, 'a');
    const own = [...detachedA].find(([id]) => !beforeA.has(id))?.[0];
    expect(own).toBeDefined();
    expect(detachedA.get(own!)).toEqual(point);
    expect(await committedVertices(page, 'b')).toEqual(beforeB);

    // 元の相手側（b が引く旧頂点）を選んで短く引く。解除した側の頂点へ吸着し直さない。
    await page.getByTestId('tool-edit.select').click();
    const bodyB = await worldToClient(page, { lon: 10, lat: 0 });
    await page.mouse.click(bodyB.x, bodyB.y);
    await expect(page.getByTestId('app-active-feature')).toHaveText('b');
    await armVertexTool(page);
    await page.mouse.move(pos.x, pos.y);
    await page.mouse.down();
    await page.mouse.move(pos.x + 8, pos.y - 2, { steps: 4 });
    await page.mouse.up();
    const afterB = await committedVertices(page, 'b');
    expect(afterB.has(old!)).toBe(true);
    expect(afterB.has(own!)).toBe(false);
    expect(afterB.get(old!)).not.toEqual(point);
    expect(await committedVertices(page, 'a')).toEqual(detachedA);
  } finally { await app.close(); }
});
