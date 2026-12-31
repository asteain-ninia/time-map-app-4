// B1155: 既存の編集状態に古い穴の違反が残っている場合の、新しい穴の確定を実際の画面の入口で比較する。
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FEATURE_KIND, withLeafShape } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { RING_VIOLATION, validateRingHierarchy } from '../domain/ring-hierarchy';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { F, hist, leafOf, project, verts, Y } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';
import { RING_EDIT_STRINGS } from './ring-edit/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => vi.restoreAllMocks());

const ids = (prefix: string) => [0, 1, 2, 3].map((n) => asVertexId(`${prefix}${String(n)}`));
const source = project([hist('A', [{
  year: 1000,
  features: [withLeafShape(leafOf('A', ['t0', 't1', 't2', 't3']), createShape([
    createTerritoryRing(asRingId('T'), ids('t')),
    createHoleRing(asRingId('H'), ids('h'), asRingId('T')),
  ]))],
  vertices: verts([
    ['t0', 0, 0], ['t1', 80, 0], ['t2', 80, 60], ['t3', 0, 60],
    ['h0', 60, 20], ['h1', 90, 20], ['h2', 90, 50], ['h3', 60, 50],
  ]),
}])]);
function leaf(root: DomainProject, year: number) {
  const feature = featureByIdAt(root, Y(year), F('A'));
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error('A');
  return feature;
}
async function opened(): Promise<AppBench> {
  // ファイルの読込みでは輪の階層違反は修復の対象になる。ここでは修復の方針を変えず、既存の
  // 編集状態を画面の入口へ直接渡す（壊れたファイルの読込み検査ではない）。
  const app = await mountApp(latestStore, project([hist('A', [{
    year: 1000, features: [leafOf('A', ['t0', 't1', 't2', 't3'])],
    vertices: verts([['t0', 0, 0], ['t1', 80, 0], ['t2', 80, 60], ['t3', 0, 60]]),
  }])]));
  act(() => app.store.setState({ domain: source }));
  await app.flush();
  await app.moveTo(1200);
  await app.click('mode-view');
  act(() => app.store.getState().setSnapSettings({ vertex: false }));
  await app.flush();
  expect(validateRingHierarchy(leaf(app.store.getState().domain, 1200).shape, verticesAt(app.store.getState().domain, Y(1200))).violations)
    .toEqual([{ kind: RING_VIOLATION.HoleCrossesParent, ringId: asRingId('H'), relatedRingId: asRingId('T') }]);
  return app;
}
async function draw(app: AppBench, points: readonly (readonly [number, number])[]) {
  await app.click('tool-edit.ring');
  await app.tap('ring-edit-input-layer', 40, 35);
  for (const [lon, lat] of points) await app.tap('ring-edit-input-layer', lon, lat);
  expect(app.text('ring-edit-vertex-count')).toBe(String(points.length));
}
describe('B1155: 古い違反を持つ編集状態の面を編集', () => {
  it('離れた正しい穴には拒否の案内を出さず確定し、古い穴と過去の錨はそのまま', async () => {
    const app = await opened();
    const before = app.store.getState().domain;
    await draw(app, [[10, 10], [30, 10], [10, 30]]);
    expect(screen.getByTestId('ring-edit-confirm')).toBeEnabled();
    expect(app.has('ring-edit-break')).toBe(false);
    await app.click('ring-edit-confirm');
    const after = app.store.getState().domain;
    expect(after).not.toBe(before);
    expect(leaf(after, 1000)).toEqual(leaf(before, 1000));
    expect(leaf(after, 1200).shape.rings).toHaveLength(3);
    expect(leaf(after, 1200).shape.rings.slice(0, 2)).toEqual(leaf(before, 1200).shape.rings);
    expect(validateRingHierarchy(leaf(after, 1200).shape, verticesAt(after, Y(1200)))).toEqual(
      validateRingHierarchy(leaf(before, 1200).shape, verticesAt(before, Y(1200))),
    );
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(projectsEqual(app.store.getState().domain, before)).toBe(true);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(projectsEqual(app.store.getState().domain, after)).toBe(true);
  });
  it('古い穴に重なる新しい穴は案内を出して確定しない', async () => {
    const app = await opened();
    const before = app.store.getState().domain;
    await draw(app, [[50, 25], [70, 25], [50, 55]]);
    expect(app.text('option-bar-next-step')).toContain(RING_EDIT_STRINGS.breaks['holes-cross']);
    expect(app.has('ring-edit-break')).toBe(true);
    await app.click('ring-edit-confirm');
    expect(app.store.getState().domain).toBe(before);
    expect(leaf(before, 1200).shape.rings).toHaveLength(2);
  });
});
