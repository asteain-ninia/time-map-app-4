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
import { armVertexTool, committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, worldToClient, type WorldPos } from './helpers';

/** 座標の並び（動かした頂点には新しい番号が発行されるので、番号ではなく座標で比べる）。 */
const coordList = (m: ReadonlyMap<string, WorldPos>): WorldPos[] =>
  [...m.values()].sort((a, b) => a.lon - b.lon || a.lat - b.lat);

/** `before` のどの座標とも一致しない座標＝引いて動いた頂点のいまの座標。 */
const movedCoord = (
  before: ReadonlyMap<string, WorldPos>,
  after: ReadonlyMap<string, WorldPos>,
): WorldPos | undefined =>
  [...after.values()].find(
    (p) => ![...before.values()].some((q) => q.lon === p.lon && q.lat === p.lat),
  );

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
    // 短くドラッグしても相手の頂点へ吸着し直さない（同じ頂点を動かしていない）。ドラッグした頂点は
    // 新しい番号になるので、座標が点から離れたことで確認する。
    expect(after.has(old!)).toBe(false);
    const movedPos = movedCoord(detached, after);
    expect(movedPos).toBeDefined();
    expect(movedPos).not.toEqual(point);
    expect(after.size).toBe(detached.size);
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
    expect([...at('a').values()].map((v) => v.coordinate)).toContainEqual(movedPos);
    expect(at('a').has(asVertexId(old!))).toBe(false);
    expect(at('b').get(asVertexId(old!))?.coordinate).toEqual(point);

    const moved = await worldToClient(page, movedPos!);
    await page.mouse.move(moved.x,moved.y);
    await page.mouse.down();
    await page.mouse.move(pos.x-45,pos.y-2,{steps:4});
    await page.mouse.move(pos.x-8,pos.y-2,{steps:4});
    await page.mouse.up();
    // 元の場所へ戻すと相手と同じ頂点を引く形に戻る（座標も元の並びに戻る）。
    await expect
      .poll(async () => {
        const now = await committedVertices(page,'a');
        return now.has(old!) && now.get(old!)?.lon === point.lon && now.get(old!)?.lat === point.lat
          ? coordList(now)
          : null;
      })
      .toEqual(coordList(before));
    await expect.poll(() => committedVertices(page,'b')).toEqual(other);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect
      .poll(async () => coordList(await committedVertices(page,'a')))
      .toEqual(coordList(after));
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
    // 解除した側の頂点へ吸着し直さない（同じ頂点を動かしていない）。ドラッグした頂点は新しい
    // 番号になるので、座標が点から離れたことで確認する。
    expect(afterB.has(own!)).toBe(false);
    const movedPosB = movedCoord(beforeB, afterB);
    expect(movedPosB).toBeDefined();
    expect(movedPosB).not.toEqual(point);
    expect(afterB.size).toBe(beforeB.size);
    expect(await committedVertices(page, 'a')).toEqual(detachedA);
  } finally { await app.close(); }
});

test('B478: 共有解除した角の短い引きを取り消し・やり直ししてから引いても吸着し直さない', async () => {
  const a = leafTile('a', -20, -12, 20, 24);
  const b = leafTile('b', 0, -12, 20, 24, undefined, [a]);
  const path = test.info().outputPath('adjacent-history.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [a, b].map(t => history(String(t.feature.id), [{ year: 1000, features: [t.feature], vertices: t.vertices }])),
    }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1150);
    await enterEditMode(page);
    await page.getByTestId('tool-edit.select').click();
    const body = await worldToClient(page, { lon: -10, lat: 0 });
    await page.mouse.click(body.x, body.y);
    await expect(page.getByTestId('app-active-feature')).toHaveText('a');
    await armVertexTool(page);
    const point = { lon: 0, lat: 12 };
    const pos = await worldToClient(page, point);
    const partner = await committedVertices(page, 'b');
    const old = [...partner].find(([, p]) => p.lon === 0 && p.lat === 12)?.[0];
    expect(old).toBeDefined();
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.getByTestId('context-menu').locator('[data-item-kind="unshare"]').click();
    await expect(page.getByTestId('context-menu')).toHaveCount(0);
    const detached = await committedVertices(page, 'a');
    expect(detached.has(old!)).toBe(false);

    async function dragShort(): Promise<ReadonlyMap<string, WorldPos>> {
      await page.mouse.move(pos.x, pos.y);
      await page.mouse.down();
      await page.mouse.move(pos.x - 8, pos.y - 2, { steps: 4 });
      await page.mouse.up();
      const moved = await committedVertices(page, 'a');
      expect(moved.has(old!)).toBe(false);
      expect(movedCoord(detached, moved)).toBeDefined();
      expect(await committedVertices(page, 'b')).toEqual(partner);
      return moved;
    }

    const moved = await dragShort();
    for (let i = 0; i < 2; i += 1) {
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+z');
      await expect.poll(() => committedVertices(page, 'a')).toEqual(detached);
      await page.keyboard.press('Control+y');
      await expect.poll(() => committedVertices(page, 'a')).toEqual(moved);
    }
    await page.keyboard.press('Control+z');
    await expect.poll(() => committedVertices(page, 'a')).toEqual(detached);
    expect(coordList(await dragShort())).toEqual(coordList(moved));
  } finally {
    await app.close();
  }
});
