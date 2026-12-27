import { readFileSync } from 'node:fs';
import { loadTmapBytes } from '../src/shell/io/load';
import { manifestToProject } from '../src/domain/persistence/index';
import { expect, test } from '@playwright/test';
import { addInputLayerBox, committedVertices, drawFace, launchApp, leaveViewMode, placeVertices } from './helpers';

test('B420: snapping back to the start twice refuses completion without losing the draft', async () => {
  const target = test.info().outputPath('duplicate-snap.gimoza');
  const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
  try {
    await leaveViewMode(page);
    await page.getByTestId('tool-add.line').click();
    const box = await addInputLayerBox(page);
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    const base = await drawFace(page, [[x, y], [x + 80, y]], { name: '基準線情報' });
    const [shared] = [...(await committedVertices(page, base)).keys()];
    await placeVertices(page, [[x, y], [x, y + 80], [x, y], [x, y]]);
    const count = page.getByTestId('add-vertex-count');
    await expect(count).toHaveText('4');
    const complete = page.getByTestId('add-complete');
    await complete.click();
    await expect(page.getByTestId('option-bar-next-step')).toContainText('隣り合う頂点が同じ位置にあります');
    await expect(count).toHaveText('4');
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    await expect(page.getByTestId('app-active-feature')).toHaveText(base);
    await page.keyboard.press('Control+z');
    await expect(count).toHaveText('3');
    await complete.click();
    await page.getByTestId('add-name').fill('折返し');
    await page.getByTestId('add-save').click();
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    const next = (await page.getByTestId('app-active-feature').textContent())?.trim();
    expect(next).not.toBe(base);
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
    const loaded = loadTmapBytes(target, readFileSync(target));
    if (!loaded.ok) throw new Error(loaded.reason);
    const history = manifestToProject(loaded.manifest).histories.find((h) => h.featureId === next);
    const line = history?.series.entries[0]?.anchor.snapshot.features[0];
    expect(line?.kind).toBe('line');
    if (line?.kind !== 'line') throw new Error('missing line');
    // 始点と同じ位置へ戻る。1 本の線の 2 か所は同じ共有頂点を使わない（FR-32）。
    expect(line.vertexIds).toEqual([shared, expect.any(String), expect.any(String)]);
    expect(line.vertexIds[2]).not.toBe(shared);
    const bodies = history!.series.entries[0]!.anchor.snapshot.vertices.byId;
    expect(bodies.get(line.vertexIds[2]!)?.coordinate).toEqual(bodies.get(line.vertexIds[0]!)?.coordinate);

  } finally {
    await app.close();
  }
});
