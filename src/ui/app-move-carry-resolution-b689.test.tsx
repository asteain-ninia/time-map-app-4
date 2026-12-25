// B689: 頂点・面の実際のドラッグと重なりの解決を通し、後の年の形と反映の知らせを比べる。
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, withLeafShape } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, getVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { sameLeafShape } from './same-records';
import { APP_STRINGS } from './shell/strings';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

function material(kind: 'vertex' | 'move', scenario: 'later' | 'stops' | 'direct' = 'later'): DomainProject {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 20, -10, 20, 40);
  if (a.feature.kind !== FEATURE_KIND.Leaf) throw new Error('fixture');
  const laterVertices = kind === 'vertex' ? a.vertices : a.vertices.map((v, i) =>
    i === 2 ? v : createVertex(asVertexId(`later-${i}`), v.coordinate));
  const later = withLeafShape(a.feature,
    createShape([createTerritoryRing(asRingId('r-a-later'), laterVertices.map(v=>v.id))]));
  return { ...buildEmptyProject(), histories: [
    history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
      { year: 1300, features: [withName(later, '後の名')], vertices: laterVertices },
      ...(scenario === 'stops' ? [{ year: 1600, features: [withName(later, 'さらに後の名')], vertices: laterVertices }] : [])]),
    ...(scenario === 'direct' ? [] : [history('b', [{ year: 1300, ...(scenario === 'stops' ? { end: 1500 } : {}),
      features: [withName(b.feature, 'ビー')], vertices: b.vertices }])]),
  ] };
}
async function open(kind: 'vertex'|'move', scenario: 'later' | 'stops' | 'direct' = 'later'): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, material(kind, scenario));
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(1100);
  await app.click('mode-view');
  await app.click('feature-list-item-a');
  await app.click(`tool-edit.${kind}`);
  act(() => app.store.getState().setSnapSettings({ enabled: false }));
  await app.flush();
  return app;
}
const coordinates = (root: DomainProject, year: number) => {
  const at = timePointYear(year);
  const f = featureByIdAt(root, at, fid('a'));
  if (f?.kind !== FEATURE_KIND.Leaf) return [];
  const vs = verticesAt(root, at);
  return f.shape.rings.map((ring) => ring.vertexIds.map((id) => ({ id, ...getVertex(vs, id)!.coordinate })));
};
async function resolve(app: AppBench, keep: string): Promise<void> {
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('statusbar-result')).toBe(true));
  const rows = [...document.querySelectorAll('[data-testid^="conflict-row-"][data-state]')];
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    const choice = row.querySelector(`[data-testid^="policy-"][data-testid$="-${keep}"]`);
    expect(choice).not.toBeNull();
    act(() => fireEvent.click(choice!));
    await app.flush();
  }
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
}


const plane = (root: DomainProject, year: number) => coordinates(root, year).map((ring) =>
  ring.map(({ lon, lat }) => `${lon},${lat}`).sort());
const square = [['0,0', '0,20', '20,0', '20,20']];
const notice = (to: number, count: number) => APP_STRINGS.vertexCarriedForward('1100年', `${to}年`, count);

async function move(app: AppBench, kind: 'vertex'|'move'): Promise<void> {
  if (kind === 'vertex') await app.drag([20,20],[28,20]);
  else await app.drag([10,10],[18,10]);
}

it.each(['vertex','move'] as const)('B689: %s の後年の輪郭が元へ戻れば、より新しい年へ反映したと表示しない', async (kind) => {
  const app = await open(kind);
  const before = app.store.getState().domain;
  expect(plane(before, 1300)).toEqual(square);
  // 1100年には隣が居ない。1300年の同じ頂点への引き継ぎで初めて重なりが生まれる。
  await move(app, kind);
  await resolve(app,'b');
  const after = app.store.getState().domain;
  expect(after).not.toBe(before);
  expect(plane(after, 1000)).toEqual(square);
  expect(plane(after, 1100)).not.toEqual(square);
  expect(plane(after, 1300)).toEqual(square);
  const y = timePointYear(1300);
  const was = featureByIdAt(before, y, fid('a')), now = featureByIdAt(after, y, fid('a'));
  // 交点の再採番があるので番号まで同じ形ではない。座標の反映は取り消されている。
  expect(was?.kind === 'leaf' && now?.kind === 'leaf' &&
    sameLeafShape(was, verticesAt(before, y), now, verticesAt(after, y))).toBe(false);
  expect(app.text('statusbar-result')).not.toContain(notice(1300, 1));
  expect(app.text('statusbar-result')).toContain('重なりを解消しました');
});

it.each(['vertex','move'] as const)('B689: %s の移動を残した場合は、後年への反映を今までどおり言う', async (kind) => {
  const app = await open(kind);
  await move(app, kind);
  await resolve(app,'a');
  const after = app.store.getState().domain;
  expect(plane(after, 1300)).not.toEqual(square);
  expect(app.text('statusbar-result')).toContain(notice(1300, 1));
});

it('B689: 1300年は元に戻り1600年には移動が残る場合、件数と最古の時点を選び直す', async () => {
  const app = await open('vertex', 'stops');
  await move(app, 'vertex');
  await resolve(app,'b');
  const after = app.store.getState().domain;
  expect(plane(after, 1300)).toEqual(square);
  expect(plane(after, 1600)).not.toEqual(square);
  expect(app.text('statusbar-result')).toContain(notice(1600, 1));
  expect(app.text('statusbar-result')).not.toContain(notice(1300, 2));
});

it('B689: 重なりの無い直接確定では、従来どおり後年への移動の反映を知らせる', async () => {
  const app = await open('vertex', 'direct');
  await move(app, 'vertex');
  expect(app.has('conflict-dialog')).toBe(false);
  expect(plane(app.store.getState().domain, 1300)).not.toEqual(square);
  expect(app.text('statusbar-result')).toContain(notice(1300, 1));
});
