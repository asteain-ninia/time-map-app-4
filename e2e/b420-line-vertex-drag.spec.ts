// FR-32: 実際に線を描き、頂点の道具で同じ線の隣の頂点まで引く。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { test, expect } from '@playwright/test';

import { fid, history, leafTile } from '../src/domain/deletion/fixtures';
import { createLineFeature } from '../src/domain/feature';
import { asVertexId } from '../src/domain/ids';
import { isParsed, manifestToProject, parseManifest, serialize } from '../src/domain/persistence/index';
import { createVertex } from '../src/domain/vertex';
import { buildTmap, readTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

import { addInputLayerBox, armVertexTool, committedVertices, drawFace, jumpToYear, launchApp, leaveViewMode, loadProject, worldToClient } from './helpers';

test('B420: 線の隣り合う頂点が重なる移動は確定しない', async () => {
  const { app, page } = await launchApp();
  try {
    await leaveViewMode(page);
    await page.getByTestId('tool-add.line').click();
    const box = await addInputLayerBox(page);
    const cx = Math.round(box.x + box.width / 2);
    const cy = Math.round(box.y + box.height / 2);
    const from = cx - 80;
    const id = await drawFace(page, [[from, cy], [cx, cy], [cx + 80, cy]], { name: '水路' });
    await armVertexTool(page);
    const before = await committedVertices(page, id);
    expect(before.size).toBe(3);
    const drag = async (x: number, y: number): Promise<void> => {
      await page.mouse.move(from, cy);
      await page.mouse.down();
      await page.mouse.move(x, y, { steps: 4 });
      await page.mouse.up();
    };

    await drag(cx, cy);
    await expect(page.getByTestId('statusbar-result')).toContainText('線に長さ 0 の辺ができる');
    expect(await committedVertices(page, id)).toEqual(before);

    await drag(cx - 30, cy + 30);
    await expect.poll(() => committedVertices(page, id)).not.toEqual(before);
    await page.keyboard.press('Control+z');
    await expect.poll(() => committedVertices(page, id)).toEqual(before);
  } finally {
    await app.close();
  }
});

function legacyLine(id: string, points: readonly (readonly [number, number])[]) {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`${id}-${i}`), { lon, lat }));
  const template = leafTile('template', 0, 0, 10, 10).feature;
  const feature = createLineFeature(fid(id), { ...template.attributes, name: id }, template.color, vertices.map((v) => v.id));
  return history(id, [{ year: 1000, features: [feature], vertices }]);
}

function writeLegacyLines(histories: ReturnType<typeof legacyLine>[]): string {
  const path = test.info().outputPath('legacy-collapsed-line.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

// 以前の版で保存された線を普通に開く。入力で新しく辺をつぶして用意するのではない。
test('B420: 前から重なる線の端を同じ位置に吸着させ、別の線と共有できる', async () => {
  const path = writeLegacyLines([
    legacyLine('west', [[0, 0], [0, 0], [20, 0]]),
    legacyLine('north', [[0, 0], [0, 20]]),
  ]);
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1150);
    await leaveViewMode(page);
    await page.getByTestId('feature-list-item-west').click();
    await expect(page.getByTestId('app-active-feature')).toHaveText('west');
    await armVertexTool(page);
    const before = await committedVertices(page, 'west');
    expect(before.size).toBe(3);
    const at = await worldToClient(page, { lon: 0, lat: 0 });
    await page.mouse.click(at.x, at.y);
    await page.getByTestId('vertex-candidate-west-0').click();
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 8, at.y + 8, { steps: 4 });
    await page.mouse.up();

    const shared = new Map(before);
    shared.delete('west-0');
    shared.set('north-0', before.get('west-0')!);
    await expect.poll(() => committedVertices(page, 'west')).toEqual(shared);
    await page.keyboard.press('Control+z');
    await expect.poll(() => committedVertices(page, 'west')).toEqual(before);
  } finally {
    await app.close();
  }
});

test('B420: 前から同じ点に並ぶ線の途中の頂点は削除できる', async () => {
  const path = writeLegacyLines([legacyLine('line', [[0, 0], [10, 0], [10, 0], [10, 0], [20, 0]])]);
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1150);
    await leaveViewMode(page);
    await page.getByTestId('feature-list-item-line').click();
    await armVertexTool(page);
    const before = await committedVertices(page, 'line');
    expect(before.size).toBe(5);
    const at = await worldToClient(page, { lon: 10, lat: 0 });
    await page.mouse.click(at.x, at.y);
    await page.getByTestId('vertex-candidate-line-2').click();
    await expect(page.getByTestId('app-active-vertex')).toHaveText('line-2');
    await page.keyboard.press('Delete');
    await page.getByTestId('vertex-delete-impact-confirm').click();
    const expected = new Map(before);
    expect(expected.delete('line-2')).toBe(true);
    await expect.poll(async () => [...(await committedVertices(page, 'line'))]).toEqual([...expected]);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => [...(await committedVertices(page, 'line'))]).toEqual([...before]);
  } finally {
    await app.close();
  }
});

test('B420: 同じ頂点を二度引く古い線の端を別の線へ吸着できる', async () => {
  const path = writeLegacyLines([
    (() => {
      const h = legacyLine('west', [[0, 0], [20, 0]]);
      const entry = h.series.entries[0]!;
      const f = entry.anchor.snapshot.features[0]!;
      if (f.kind !== 'line') throw new Error('line');
      return { ...h, series: { entries: [{ ...entry, anchor: { ...entry.anchor, snapshot: {
        ...entry.anchor.snapshot, features: [{ ...f, vertexIds: [f.vertexIds[0]!, ...f.vertexIds] }],
      } } }] } };
    })(),
    legacyLine('north', [[3, 0], [3, 20]]),
  ]);
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1150);
    await leaveViewMode(page);
    await page.getByTestId('feature-list-item-west').click();
    await expect(page.getByTestId('app-active-feature')).toHaveText('west');
    await armVertexTool(page);
    const before = await committedVertices(page, 'west');
    expect(before.size).toBe(2);
    const at = await worldToClient(page, { lon: 0, lat: 0 });
    await page.mouse.click(at.x, at.y);
    const candidate = page.getByTestId('vertex-candidate-west-0');
    if (await candidate.isVisible()) await candidate.click();
    const to = await worldToClient(page, { lon: 3, lat: 0 });
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 20, at.y + 10, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();

    const shared = new Map(before);
    shared.delete('west-0');
    shared.set('north-0', { lon: 3, lat: 0 });
    await expect.poll(() => committedVertices(page, 'west')).toEqual(shared);
    await page.keyboard.press('Control+z');
    await expect.poll(() => committedVertices(page, 'west')).toEqual(before);
    await page.keyboard.press('Control+y');
    await expect.poll(() => committedVertices(page, 'west')).toEqual(shared);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+s');
    await expect.poll(async () => {
      const overwrite = page.getByTestId('overwrite-confirm');
      if (await overwrite.isVisible()) await overwrite.click();
      return await page.getByTestId('statusbar-result').textContent();
    }).toContain('保存しました');
    const zip = readTmap(readFileSync(path));
    if (!zip.ok) throw new Error(zip.message);
    const parsed = parseManifest(zip.contents.manifest);
    if (!isParsed(parsed)) throw new Error('保存ファイルが読めない');
    const h = manifestToProject(parsed.manifest).histories.find((item) => item.featureId === 'west');
    expect(h?.series.entries.at(-1)?.anchor.snapshot.features[0]).toMatchObject({
      vertexIds: ['north-0', 'north-0', 'west-1'],
    });
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1150);
    await expect.poll(() => committedVertices(page, 'west')).toEqual(shared);
  } finally {
    await app.close();
  }
});
