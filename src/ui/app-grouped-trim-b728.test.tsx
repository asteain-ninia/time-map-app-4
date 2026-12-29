// B728: App で一周する面を足し、12 個の普通の面を保持する。確定、取り消し・やり直し、実 ZIP の往復を比べる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { withAutoColorEnabled } from '../domain/attributes';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import * as grouped from '../domain/world-ring/grouped-subtraction';
import { worldAreaDeg2 } from '../domain/world-ring/world-ring';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import type { SaveRequest, SaveResponse } from '../shell/ipc/contract';
import { mountApp } from './fixtures-app-bench';
import { hist, project } from './fixtures-vanish-shape';
import { box, face, landAt } from './fixtures-world-circling';
import { featuresAt } from './live-lookup';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  captured.stores.length = 0;
});

it.each([1, -1])('12面を残した一周の面の確定、極の側 %s', async (sign) => {
  const keep = Array.from({ length: 12 }, (_, i) => {
    const x = -150 + (i % 6) * 45;
    const y = sign * (50 + Math.floor(i / 6) * 20);
    return face('K' + String(i), box(x, y, x + 3, y + 4));
  });
  const initial = project(keep.map((k) => hist(String(k.feature.id), [{
    year: 900, features: [{ ...k.feature, color: withAutoColorEnabled(k.feature.color, false) }], vertices: k.vertices,
  }])));
  const written: Uint8Array[] = [];
  let hits = 0;
  const actual = grouped.prepareGroupedLandCuts;
  vi.spyOn(grouped, 'prepareGroupedLandCuts').mockImplementation(function* (...args) {
    const cache = yield* actual(...args);
    if (!cache) return undefined;
    return {
      next(...input) {
        const result = cache.next(...input);
        if (result) hits += 1;
        return result;
      },
    };
  });

  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    initial,
    ({ api }) => {
      const save = async (request: SaveRequest): Promise<SaveResponse> => {
        written.push(buildTmap(request));
        return { ok: true, path: '/tmp/grouped.gimoza' };
      };
      Object.assign(api, { save, saveAs: save });
    },
  );
  const root = () => app.store.getState().domain;
  const stamp = () => serialize(root());
  await app.moveTo(1150);
  await app.click('mode-view');
  const before = stamp();
  await app.click('tool-add.area');
  await app.tap('add-input-layer', -60, sign * 35);
  await app.click('add-circle-world');
  await app.click('add-complete');
  await screen.findByTestId('add-name');
  act(() => fireEvent.change(screen.getByTestId('add-name'), { target: { value: 'New cap' } }));
  await app.click('add-save');
  const dialog = await screen.findByTestId('conflict-dialog');
  const choices = [...dialog.querySelectorAll<HTMLInputElement>('input[data-testid^="policy-"]')]
    .filter((el) => keep.some((f) => el.dataset.testid?.endsWith('-' + String(f.feature.id))));
  expect(choices).toHaveLength(12);
  for (const choice of choices) {
    act(() => fireEvent.click(choice));
    await app.flush();
  }
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
  await waitFor(() => expect(app.has('add-name')).toBe(false));
  const after = stamp();
  const made = featuresAt(root(), timePointYear(1150)).find((f) => f.attributes.name === 'New cap')!;
  expect(made).toBeDefined();
  expect(worldAreaDeg2(landAt(root(), String(made.id), 1150)!)).toBeCloseTo(360 * 55 - 12 * 12, 5);
  expect(hits).toBeGreaterThanOrEqual(12);
  expect(checkConsistency(root(), getCalendar('gregorian')).inconsistencies).toEqual([]);
  for (const f of keep) {
    expect(after.histories.find((h) => h.featureId === f.feature.id))
      .toEqual(before.histories.find((h) => h.featureId === f.feature.id));
  }
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(stamp()).toEqual(before);
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(stamp()).toEqual(after);
  await app.click('tool-edit.select');
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' });
  if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
  await waitFor(() => expect(written.length).toBeGreaterThan(0));
  const loaded = loadTmapBytes('/tmp/grouped.gimoza', written.at(-1)!);
  if (!loaded.ok) throw Error(loaded.reason);
  const old = root();
  app.api.next = async () => loaded;
  await app.key('o', { ctrlKey: true, code: 'KeyO' });
  if (app.has('unsaved-dialog')) await app.click('unsaved-discard');
  await waitFor(() => expect(root()).not.toBe(old));
  expect(app.has('repair-dialog')).toBe(false);
  expect(stamp()).toEqual(loaded.manifest);
  expect(loaded.manifest.histories).toEqual(after.histories);
}, 60_000);
