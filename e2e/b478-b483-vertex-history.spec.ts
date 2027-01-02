import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { resolveAt } from '../src/domain/anchor-series';
import { withAutoColorEnabled } from '../src/domain/attributes';
import { MSG_INTERNAL_ERROR } from '../src/domain/consistency/index';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { referencedVertexIds } from '../src/domain/feature';
import { checkConsistency, manifestToProject } from '../src/domain/persistence';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { loadTmapBytes } from '../src/shell/io/load';
import { RING_BREAK_PHRASE_TEXT } from '../src/ui/strings';
import {
  armVertexTool, commitFace, committedVertices, enterEditMode, jumpToYear,
  launchApp, leafReport, liveCamera, loadProject, worldToClient, type WorldPos,
} from './helpers';
import { writeProjectFile } from './fixtures/project-file';

const YEAR = 1150;
const SHARED = { lon: 0, lat: 12 };
const ids = ['a', 'b', 'c'];

async function selectA(page: Page): Promise<void> {
  await page.getByTestId('tool-edit.select').click();
  const body = await worldToClient(page, { lon: -10, lat: 0 });
  await page.mouse.click(body.x, body.y);
  await expect(page.getByTestId('app-active-feature')).toHaveText('a');
  await armVertexTool(page);
}

async function pull(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

function coords(map: ReadonlyMap<string, WorldPos>): WorldPos[] {
  return [...map.values()].sort((a, b) => a.lon - b.lon || a.lat - b.lat);
}

async function colors(page: Page) {
  const report = await leafReport(page, { ids });
  expect(report.entries.map(entry => entry.id).sort()).toEqual(ids);
  return report.entries.slice().sort((a, b) => a.id.localeCompare(b.id)).map(entry => entry.color);
}

async function checkSaved(page: Page, path: string, featureIds: readonly string[]): Promise<void> {
  const live = await Promise.all(featureIds.map(id => committedVertices(page, id)));
  await page.getByTestId('statusbar').click();
  await page.keyboard.press('Control+s');
  await page.getByTestId('overwrite-confirm').click();
  await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
  const result = loadTmapBytes(path, readFileSync(path));
  if (!result.ok) throw Error(result.reason);
  const root = manifestToProject(result.manifest);
  const calendar = getCalendar(root.settings.calendarId);
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  for (const [i, id] of featureIds.entries()) {
    const h = root.histories.find(history => history.featureId === id);
    if (!h) throw Error(`missing history ${id}`);
    const entry = resolveAt(h.series, timePointYear(YEAR), calendar);
    if (entry.kind !== 'present') throw Error(`missing active anchor ${id}`);
    const snapshot = entry.entry.anchor.snapshot;
    const feature = snapshot.features.find(f => f.id === id);
    if (!feature) throw Error(`missing feature ${id}`);
    const saved = new Map(referencedVertexIds(feature).map(vid => {
      const vertex = snapshot.vertices.byId.get(vid);
      if (!vertex) throw Error(`missing vertex ${vid}`);
      return [String(vid), vertex.coordinate] as const;
    }));
    expect(saved).toEqual(live[i]);
  }
}

for (const auto of [true, false]) {
  test(`B478: 共有角の解除・面の追加・引きの取り消し後も再吸着しない（自動配色 ${String(auto)}）`, async () => {
    // 角だけを共有する 2 国。解除で隣接が変わり、自動配色を行うテストデータにする。
    const a = leafTile('a', -20, -12, 20, 24);
    const b = leafTile('b', 0, 12, 20, 24, undefined, [a]);
    const c = leafTile('c', 40, 30, 20, 24);
    const path = writeProjectFile('corner-history.gimoza', {
      histories: [a, b, c].map(t => history(String(t.feature.id), [{
        year: 1000, features: [{ ...t.feature, color: withAutoColorEnabled(t.feature.color, auto) }], vertices: t.vertices,
      }])),
    });
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, YEAR);
      await enterEditMode(page);
      await selectA(page);
      const beforeA = await committedVertices(page, 'a');
      const beforeB = await committedVertices(page, 'b');
      expect(beforeA.size).toBe(4);
      expect(beforeB.size).toBe(4);
      const old = [...beforeB].find(([, point]) => point.lon === SHARED.lon && point.lat === SHARED.lat)?.[0];
      expect(old).toBeDefined();
      expect(beforeA.get(old!)).toEqual(SHARED);
      const beforeColors = await colors(page);
      const start = await worldToClient(page, SHARED);
      await page.mouse.click(start.x, start.y, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await menu.locator('[data-item-kind="unshare"]').click();
      await expect(menu).toHaveCount(0);
      await expect.poll(async () => (await committedVertices(page, 'a')).has(old!)).toBe(false);
      const detached = await committedVertices(page, 'a');
      expect(detached.has(old!)).toBe(false);
      expect(coords(detached)).toEqual(coords(beforeA));
      expect(await committedVertices(page, 'b')).toEqual(beforeB);
      const detachedColors = await colors(page);
      if (auto) expect(detachedColors).not.toEqual(beforeColors);
      else expect(detachedColors).toEqual(beforeColors);
      // 共有解除そのものの取り消し・やり直しでも、色と共有の両方が戻る。
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+z');
      await expect.poll(() => committedVertices(page, 'a')).toEqual(beforeA);
      await expect.poll(() => colors(page)).toEqual(beforeColors);
      await page.keyboard.press('Control+y');
      await expect.poll(() => committedVertices(page, 'a')).toEqual(detached);
      await expect.poll(() => colors(page)).toEqual(detachedColors);

      // 別の面を実際に追加。a の反対側の角を共有させ、新しい面にも自動配色があることを確かめる。
      const outline = [{ lon: -40, lat: -32 }, { lon: -20, lat: -32 }, { lon: -20, lat: -12 }, { lon: -40, lat: -12 }];
      const pixels = await Promise.all(outline.map(p => worldToClient(page, p)));
      const added = await commitFace(page, pixels.map(p => [p.x, p.y]), { name: '追加の国' });
      expect(ids).not.toContain(added);
      const addedVertices = await committedVertices(page, added);
      expect(addedVertices.size).toBe(4);
      const otherCorner = [...detached].find(([, point]) => point.lon === -20 && point.lat === -12)?.[0];
      expect(otherCorner).toBeDefined();
      expect(addedVertices.get(otherCorner!)).toEqual({ lon: -20, lat: -12 });
      const paired = (await leafReport(page, { ids: ['a', added] })).entries;
      expect(paired).toHaveLength(2);
      const addedColor = paired.find(entry => entry.id === added)!.color;
      expect(addedColor.autoColorEnabled).toBe(true);
      // 自動配色を有効にした隣接面同士は同じ色にならない。
      expect(addedColor.fillColor).not.toEqual(paired.find(entry => entry.id === 'a')!.color.fillColor);
      expect(await committedVertices(page, 'a')).toEqual(detached);
      expect(await committedVertices(page, 'b')).toEqual(beforeB);

      await selectA(page);
      async function dragShort() {
        const pos = await worldToClient(page, SHARED);
        await pull(page, pos, { x: pos.x - 8, y: pos.y - 2 });
        await expect.poll(async () => coords(await committedVertices(page, 'a'))).not.toEqual(coords(detached));
        const moved = await committedVertices(page, 'a');
        expect(moved.size).toBe(4);
        expect(moved.has(old!)).toBe(false);
        expect(coords(moved)).not.toEqual(coords(detached));
        expect(coords(moved)).not.toContainEqual(SHARED);
        const changed = coords(moved).filter(point => !coords(detached).some(old => old.lon === point.lon && old.lat === point.lat));
        expect(changed).toHaveLength(1);
        const end = await worldToClient(page, changed[0]!);
        expect(Math.hypot(end.x - pos.x + 8, end.y - pos.y + 2)).toBeLessThanOrEqual(2);
        expect(await committedVertices(page, 'b')).toEqual(beforeB);
        expect(await committedVertices(page, added)).toEqual(addedVertices);
        return moved;
      }
      const first = await dragShort();
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+z');
      await expect.poll(() => committedVertices(page, 'a')).toEqual(detached);
      await expect.poll(() => committedVertices(page, added)).toEqual(addedVertices);
      await page.keyboard.press('Control+y');
      await expect.poll(() => committedVertices(page, 'a')).toEqual(first);
      await page.keyboard.press('Control+z');
      await expect.poll(() => committedVertices(page, 'a')).toEqual(detached);
      expect(coords(await dragShort())).toEqual(coords(first));
      await checkSaved(page, path, [...ids, added]);
    } finally { await app.close(); }
  });
}

// 同じ輪郭の角を吸着候補から外しても、ドラッグ先がその座標そのものなら輪郭が壊れることがある。
// 拒否する場合は実際の地物名と理由、通る場合は共有頂点の移動と元の相手の角が保たれることを
// 確かめる。
for (const offsetPx of [0, 3]) {
  test(`B483: 共有する角を相手の別の角へ向けて引く（手前 ${String(offsetPx)}px）`, async () => {
    const a = leafTile('a', -20, -12, 20, 24);
    const b = leafTile('b', 0, -12, 4, 24, undefined, [a]);
    const path = writeProjectFile('shared-target.gimoza', {
      histories: [a, b].map(t => history(String(t.feature.id), [{
        year: 1000, features: [t.feature], vertices: t.vertices,
      }])),
    });
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, YEAR);
      await enterEditMode(page);
      await selectA(page);
      // 4 度を十分な長さのドラッグにする。ドラッグの終点は 12px より近く、別の角への吸着候補になる
      // 距離。
      for (let i = 0; i < 12 && (await liveCamera(page)).zoom < 6; i += 1) {
        const p = await worldToClient(page, SHARED);
        const beforeZoom = (await liveCamera(page)).zoom;
        await page.mouse.move(p.x, p.y);
        await page.mouse.wheel(0, -240);
        await expect.poll(async () => (await liveCamera(page)).zoom).toBeGreaterThan(beforeZoom);
      }
      expect((await liveCamera(page)).zoom).toBeGreaterThanOrEqual(6);
      const beforeA = await committedVertices(page, 'a');
      const beforeB = await committedVertices(page, 'b');
      expect(beforeA.size).toBe(4);
      expect(beforeB.size).toBe(4);
      const target = [...beforeB].find(([, p]) => p.lon === 4 && p.lat === 12)?.[0];
      const shared = [...beforeA].find(([, p]) => p.lon === 0 && p.lat === 12)?.[0];
      expect(target).toBeDefined();
      expect(shared).toBeDefined();
      expect(beforeA.has(target!)).toBe(false);
      expect(beforeB.get(shared!)).toEqual(SHARED);
      const from = await worldToClient(page, SHARED);
      const to = await worldToClient(page, { lon: 4, lat: 12 });
      expect(to.x - from.x).toBeGreaterThan(15);
      const status = page.getByTestId('statusbar-result');
      const conflict = page.getByTestId('conflict-dialog');
      const beforeStatus = (await status.allTextContents()).join('');
      await pull(page, from, { x: to.x - offsetPx, y: to.y });
      // 画面とデータが次の操作を受け付ける前に、ドラッグの確定または拒否が実際に返るのを待つ。
      await expect.poll(async () => {
        const current = await committedVertices(page, 'a');
        const message = (await status.allTextContents()).join('');
        return await conflict.isVisible() || coords(current).some(pos => !coords(beforeA).some(old => old.lon === pos.lon && old.lat === pos.lat))
          || (message.length > 0 && message !== beforeStatus);
      }).toBe(true);
      await expect(status).not.toContainText(MSG_INTERNAL_ERROR);
      if (await conflict.isVisible()) {
        // 画素の丸めで相手の角を僅かに越えると、重なりの解決が開き確定が保留される。
        // 本当にこの2地物の重なりで止まった場合に限り、取り消しで記録全体が残ることを確かめる。
        expect(offsetPx).toBe(0);
        const row = conflict.getByTestId('conflict-row-features');
        await expect(row).toHaveCount(1);
        await expect(row).toContainText('leaf-a');
        await expect(row).toContainText('leaf-b');
        expect(await committedVertices(page, 'a')).toEqual(beforeA);
        expect(await committedVertices(page, 'b')).toEqual(beforeB);
        await conflict.getByTestId('conflict-cancel').click();
        await expect(conflict).toHaveCount(0);
        await expect.poll(() => committedVertices(page, 'a')).toEqual(beforeA);
        await expect.poll(() => committedVertices(page, 'b')).toEqual(beforeB);
        await expect(status).not.toContainText(MSG_INTERNAL_ERROR);
        return;
      }
      const afterA = await committedVertices(page, 'a');
      const afterB = await committedVertices(page, 'b');
      const didMove = coords(afterA).some(pos => !coords(beforeA).some(old => old.lon === pos.lon && old.lat === pos.lat));
      if (!didMove) {
        // 何もしていないのに通る検査にはしない。輪郭の壊れ方を明示した正当な拒否だけを許容する。
        expect(offsetPx).toBe(0);
        await expect(status).toContainText('leaf-b');
        const reason = await status.textContent();
        expect([RING_BREAK_PHRASE_TEXT.zeroLengthEdge, RING_BREAK_PHRASE_TEXT.selfCross,
          RING_BREAK_PHRASE_TEXT.vertexRevisit, RING_BREAK_PHRASE_TEXT.noArea,
          RING_BREAK_PHRASE_TEXT.reversed].some(text => reason?.includes(text))).toBe(true);
        expect(afterA).toEqual(beforeA);
        expect(afterB).toEqual(beforeB);
      } else {
        expect(afterA.size).toBe(4);
        expect(afterB.size).toBe(4);
        expect(afterA.has(target!)).toBe(false);
        expect(afterB.get(target!)).toEqual({ lon: 4, lat: 12 });
        const sharedIds = [...afterA.keys()].filter(id => afterB.has(id));
        expect(sharedIds).toHaveLength(2);
        const moved = [...afterA].filter(([, p]) => !coords(beforeA).some(old => old.lon === p.lon && old.lat === p.lat));
        expect(moved).toHaveLength(1);
        const [movedId, movedPoint] = moved[0]!;
        expect(afterB.get(movedId)).toEqual(movedPoint);
        const screen = await worldToClient(page, movedPoint);
        expect(Math.hypot(screen.x - to.x + offsetPx, screen.y - to.y)).toBeLessThanOrEqual(2);
        const report = await leafReport(page, { ids: ['a', 'b'] });
        expect(report.entries).toHaveLength(2);
        for (const entry of report.entries) {
          expect(entry.ringCount).toBe(1);
          expect(entry.areaKm2).toBeGreaterThan(0);
        }
        expect(report.maxPairOverlapKm2).toBe(0);
        await checkSaved(page, path, ['a', 'b']);
      }
    } finally { await app.close(); }
  });
}
