import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { featureVertexIds } from '../domain/editing';
import { createLeafFeature, createLineFeature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import { checkConsistency, type DomainProject } from '../domain/persistence';
import { CAL } from '../domain/persistence/fixtures';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, getVertex } from '../domain/vertex';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt, verticesAt } from './live-lookup';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { vi.restoreAllMocks(); });

const YEAR = timePointYear(1100);
const tileHistory = (tile: ReturnType<typeof leafTile>) =>
  history(tile.feature.id, [{ year: 1000, features: [tile.feature], vertices: tile.vertices }]);

function lineHistory(id: string, points: readonly (readonly [number, number])[]) {
  const vertices = points.map(([x, y], i) => createVertex(asVertexId(`v-${id}-${i}`), createCoordinate(x, y)));
  const feature = createLineFeature(fid(id), createBasicAttributes(id, 0, 1),
    pointLineColorOf(createColorInfo(true, '#102030', '#405060', '#708090')), vertices.map((v) => v.id));
  return history(id, [{ year: 1000, features: [feature], vertices }]);
}

async function start(histories: DomainProject['histories'], hidden: readonly string[] = []) {
  const root = { ...buildEmptyProject(), histories };
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  const app = await mountApp(latestStore, root);
  await app.moveTo(1100);
  await app.click('mode-view');
  act(() => { for (const id of hidden) app.store.getState().setFeatureHidden(fid(id), true); });
  await app.flush();
  await app.click('feature-list-item-a');
  await app.click('tool-edit.vertex');
  return app;
}

function vertexAt(app: AppBench, id: string, lon: number, lat: number) {
  const root = app.store.getState().domain;
  const f = featureByIdAt(root, YEAR, fid(id))!;
  const vertices = verticesAt(root, YEAR);
  return featureVertexIds(f).find((v) => {
    const c = getVertex(vertices, v)!.coordinate;
    return c.lon === lon && c.lat === lat;
  });
}

describe('B1154 頂点を引くときの表示の絞り込み', () => {
  it.each([false, true])('面の角: 隠した相手=%s', async (hidden) => {
    const app = await start([tileHistory(leafTile('a', 0, 0, 20, 20)), tileHistory(leafTile('b', 28, 20, 10, 10))], hidden ? ['b'] : []);
    await app.drag([20, 20], [27, 20]);
    expect(app.has('conflict-dialog')).toBe(false);
    if (hidden) {
      expect(vertexAt(app, 'a', 27, 20)).toBeDefined();
      expect(vertexAt(app, 'a', 28, 20)).toBeUndefined();
    } else {
      expect(vertexAt(app, 'a', 28, 20)).toBe('v-b-0');
    }
  });

  it.each([false, true])('辺の中点からの追加: 隠した相手=%s', async (hidden) => {
    const app = await start([tileHistory(leafTile('a', 0, 0, 20, 20)), tileHistory(leafTile('b', 10, 29, 10, 10))], hidden ? ['b'] : []);
    await app.drag([10, 20], [10, 27]);
    expect(app.has('conflict-dialog')).toBe(false);
    if (hidden) {
      expect(vertexAt(app, 'a', 10, 27)).toBeDefined();
      expect(vertexAt(app, 'a', 10, 29)).toBeUndefined();
    } else {
      expect(vertexAt(app, 'a', 10, 29)).toBe('v-b-0');
    }
  });

  it.each([false, true])('同時に動かす二つの角: 隠した相手=%s', async (hidden) => {
    const app = await start([tileHistory(leafTile('a', 0, 0, 20, 20)), tileHistory(leafTile('b', 28, 20, 10, 10))], hidden ? ['b'] : []);
    await app.drag([-10, 14], [24, 25]);
    expect([...app.store.getState().selection.vertexIds].sort()).toEqual(['v-a-2', 'v-a-3']);
    await app.drag([20, 20], [27, 20]);
    expect(app.has('conflict-dialog')).toBe(false);
    const x = hidden ? 27 : 28;
    const main = vertexAt(app, 'a', x, 20);
    expect(main).toBeDefined();
    if (hidden) expect(main).not.toBe('v-b-0');
    else expect(main).toBe('v-b-0');
    expect(vertexAt(app, 'a', x - 20, 20)).toBeDefined();
  });

  it.each([false, true])('線の端: 隠した相手=%s', async (hidden) => {
    const app = await start([lineHistory('a', [[0, 0], [20, 20]]), lineHistory('b', [[28, 20], [38, 20]])], hidden ? ['b'] : []);
    await app.drag([20, 20], [27, 20]);
    if (hidden) {
      expect(vertexAt(app, 'a', 27, 20)).toBeDefined();
      expect(vertexAt(app, 'a', 28, 20)).toBeUndefined();
    } else {
      expect(vertexAt(app, 'a', 28, 20)).toBe('v-b-0');
    }
  });
  it.each([false, true])('見えている地物も使う共有角: 双方を隠す=%s', async (bothHidden) => {
    const a = leafTile('a', 0, 0, 20, 20);
    const b = leafTile('b', 28, 20, 10, 10);
    const c = leafTile('c', 28, 10, 10, 10, undefined, [b]);
    const app = await start([tileHistory(a), tileHistory(b), tileHistory(c)], bothHidden ? ['b', 'c'] : ['b']);
    await app.drag([20, 20], [27, 20]);
    expect(app.has('conflict-dialog')).toBe(false);
    if (bothHidden) expect(vertexAt(app, 'a', 27, 20)).toBeDefined();
    else expect(vertexAt(app, 'a', 28, 20)).toBe('v-b-0');
  });

  it.each([
    [false, []], [true, []], [false, ['b']], [true, ['n']],
  ] as const)('集約表示中: 直轄領=%s、非表示=%j', async (direct, hidden) => {
    const a = leafTile('a', 0, 0, 20, 20);
    const tile = leafTile('b', 28, 20, 10, 10, 'n');
    const b = direct ? { ...tile, feature: createLeafFeature(tile.feature.id, tile.feature.attributes,
      tile.feature.color, tile.feature.shape, { parentId: fid('n'), directDomain: true }) } : tile;
    const c = leafTile('c', 38, 20, 10, 10, 'n', [b]);
    const app = await start([tileHistory(a), history('n', [{ year: 1000, features: [aggregate('n')], vertices: [] }]),
      tileHistory(b), tileHistory(c)], hidden);
    expect(app.store.getState().displayControl.globalDepth).toBe(0);
    await app.drag([20, 20], [27, 20]);
    expect(app.has('conflict-dialog')).toBe(false);
    if (hidden.length > 0) expect(vertexAt(app, 'a', 27, 20)).toBeDefined();
    else expect(vertexAt(app, 'a', 28, 20)).toBe('v-b-0');
  });

  it.each([false, true])('相手の面の中へ引いても境で止まる: 非表示=%s', async (hidden) => {
    const app = await start([tileHistory(leafTile('a', 0, 0, 20, 20)), tileHistory(leafTile('b', 28, 10, 10, 20))],
      hidden ? ['b'] : []);
    await app.drag([20, 20], [35, 20]);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(vertexAt(app, 'a', 35, 20)).toBeUndefined();
    expect(vertexAt(app, 'a', 28, 20)).toBeDefined();
    expect(checkConsistency(app.store.getState().domain, CAL).inconsistencies).toEqual([]);
  });

});
