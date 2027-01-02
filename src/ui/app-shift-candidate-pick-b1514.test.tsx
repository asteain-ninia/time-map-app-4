// B1514: Shift を押しながらクリックして出た頂点の候補一覧から選んでも、それまでの頂点の選択が残る。

import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pointLineColorOf } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { createVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  cleanup();
});

/** 端の 2 つの頂点（line-1 と line-2）が、同じ位置を押して両方掴める近さにある線。 */
function lineWithCloseEnd(): DomainProject {
  const points = [[0, 0], [20, 0], [20.0001, 0.0001]] as const;
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`line-${String(i)}`), { lon, lat }));
  const template = leafTile('template', 0, 0, 10, 10).feature;
  const line = createLineFeature(
    fid('line'),
    { ...template.attributes, name: '街道' },
    pointLineColorOf(template.color),
    vertices.map((v) => v.id),
  );
  return { ...buildEmptyProject(), histories: [history('line', [{ year: 1000, features: [line], vertices }])] };
}

async function armVertexToolOn(app: AppBench): Promise<void> {
  await app.moveTo(1150);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('line')));
  await app.flush();
  await app.click('tool-edit.vertex');
}

const selected = (app: AppBench): string[] => [...app.store.getState().selection.vertexIds].map(String).sort();

describe('B1514: Shift で出た候補一覧から選ぶ', () => {
  it('一覧から選んだ頂点が、それまでの選択に加わる', async () => {
    const app = await mountApp(latestStore, lineWithCloseEnd());
    await armVertexToolOn(app);
    await app.tap('map-input-layer', 0, 0);
    expect(selected(app)).toEqual(['line-0']);

    await app.tap('map-input-layer', 20, 0, { shiftKey: true });
    expect(app.has('vertex-candidates')).toBe(true);
    await app.click('vertex-candidate-line-2');

    expect(selected(app)).toEqual(['line-0', 'line-2']);
  });

  it('一覧から、もう選んである頂点を選ぶと、その頂点だけが外れる', async () => {
    const app = await mountApp(latestStore, lineWithCloseEnd());
    await armVertexToolOn(app);
    await app.tap('map-input-layer', 0, 0);
    await app.tap('map-input-layer', 20, 0, { shiftKey: true });
    await app.click('vertex-candidate-line-2');
    expect(selected(app)).toEqual(['line-0', 'line-2']);

    await app.tap('map-input-layer', 20, 0, { shiftKey: true });
    await app.click('vertex-candidate-line-2');

    expect(selected(app)).toEqual(['line-0']);
  });

  it('Shift を押さずに出した一覧から選ぶと、その頂点だけの選択になる', async () => {
    const app = await mountApp(latestStore, lineWithCloseEnd());
    await armVertexToolOn(app);
    await app.tap('map-input-layer', 0, 0);
    await app.tap('map-input-layer', 20, 0);
    expect(app.has('vertex-candidates')).toBe(true);
    await app.click('vertex-candidate-line-2');

    expect(selected(app)).toEqual(['line-2']);
  });
});
