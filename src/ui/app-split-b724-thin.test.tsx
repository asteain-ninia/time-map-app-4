// B724: 画面で閉じた分断線を確定する入口と、記録・取り消しを確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createCoordinate as c } from '../domain/coordinate';
import { withLeafShape } from '../domain/feature';
import { squareLeaf } from '../domain/knife/fixtures';
import { SPLIT_REJECT_TEXT } from '../domain/knife/messages';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { hist } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options); captured.stores.push(store); return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

const y = timePointYear(1200);
const current = (app: AppBench) => app.store.getState().domain;
const draft = [[-74.3339941, 42.4521952], [-136.7765334, 34.2236107], [-104.0022, 26.5522]] as const;

async function open(world: boolean): Promise<AppBench> {
  const { feature, store } = squareLeaf('base', world
    ? [c(-162, 30.8997), c(-55, 45), c(65, 60), c(150, 60)]
    : [c(-55, 45), c(-162, 30.8997), c(-162, 60), c(-55, 60)]);
  const ring = feature.shape.rings[0]!;
  const f = world ? withLeafShape(feature, createShape([createTerritoryRing(ring.id, ring.vertexIds, undefined, 'north')])) : feature;
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(), histories: [hist('base', [{ year: 1000, features: [f], vertices: [...store.byId.values()] }])],
  });
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('tool-edit.knife');
  await app.tap('knife-input-layer', -104, 52);
  return app;
}
async function draw(app: AppBench, delta: number): Promise<void> {
  const points = draft.map(([x, lat], i) => [x, lat + (i < 2 ? delta : 0)] as const);
  for (const [x, lat] of [...points, points[0]!]) await app.tap('knife-input-layer', x, lat);
  await app.click('knife-confirm-cut');
  await waitFor(() => expect(app.has('knife-confirm-inheritor') || app.text('knife-message') !== '').toBe(true));
}

describe.each([false, true])('B724 実App（一周の輪あり=%s）', (world) => {
  it('海岸線に沿った細片は引き継ぎ先を出さず、記録を変えずに断る', async () => {
    const app = await open(world);
    const before = serialize(current(app));
    await draw(app, 0);
    expect(app.has('knife-confirm-inheritor')).toBe(false);
    expect(app.text('knife-message')).toBe(SPLIT_REJECT_TEXT.tooThin);
    expect(serialize(current(app))).toEqual(before);
    expect(app.has('add-name')).toBe(false);
  });
  it('同じ線を陸へ寄せて分けた面は、記録し一度で元に戻せる', async () => {
    const app = await open(world);
    const before = serialize(current(app));
    await draw(app, 0.1);
    expect(app.has('knife-confirm-inheritor')).toBe(true);
    await app.click('knife-confirm-inheritor');
    const input = await screen.findByTestId('add-name');
    fireEvent.change(input, { target: { value: '新しい地物' } });
    await app.click('add-save');
    await waitFor(() => expect(featuresAt(current(app), y)).toHaveLength(2));
    const after = serialize(current(app));
    expect(checkConsistency(current(app), getCalendar('gregorian')).inconsistencies).toEqual([]);
    await app.click('tool-edit.select');
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(serialize(current(app))).toEqual(before);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(serialize(current(app))).toEqual(after);
  });
});
