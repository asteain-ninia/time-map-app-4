// 実際の年送り・素性欄の結線で、予告関数の中だけ歴史の錨の読み込み回数を数える。時間の
// 絶対値ではなく、ウォームアップ後の実際の読み込み回数を検査する。実際の Electron の時間ではない。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { AnchorEntry } from '../domain/anchor-series';
import { withEntrySnapshot } from '../domain/anchor-series';
import { createAnchorSnapshot } from '../domain/anchor';
import type { DomainProject } from '../domain/persistence/index';
import { buildSyntheticAnchorProject } from './e2e/synthetic-project';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName } from './fixtures-app-bench';
import { RAIL_STRINGS } from './timeline/rail-strings';
import type { SessionStore } from './state/store';

const observed = vi.hoisted(() => ({
  stores: [] as unknown[],
  calls: [] as { indexed: boolean | undefined; reads: number; endYear: number | undefined }[],
}));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      observed.stores.push(store);
      return store;
    },
  };
});
vi.mock('../domain/editing/carry-forward', async (importActual) => {
  const actual = await importActual<typeof import('../domain/editing/carry-forward')>();
  // Each actual immutable array gets exactly one proxy, as in the unwrapped
  // function. Only numeric reads performed during nextDivergingEntry count.
  const proxies = new WeakMap<readonly AnchorEntry[], readonly AnchorEntry[]>();
  let reads = 0;
  const next: typeof actual.nextDivergingEntry = (entries, ...args) => {
    let proxy = proxies.get(entries);
    if (proxy === undefined) {
      proxy = new Proxy(entries, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key, receiver);
        },
      });
      proxies.set(entries, proxy);
    }
    reads = 0;
    const answer = actual.nextDivergingEntry(proxy, ...args);
    observed.calls.push({ indexed: args[5], reads, endYear: answer?.start.year });
    return answer;
  };
  return { ...actual, nextDivergingEntry: next };
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('B59: warm year steps read at most 40 historical entries in the save preview; an interval draft uses the old walk', async () => {
  const base = buildEmptyProject();
  const app = await mountApp(() => observed.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, base);
  const profile = process.env.B59_INDEX_PROFILE === '1';
  const count = profile ? 50_000 : 5000;
  const synthetic = buildSyntheticAnchorProject(base, count, { asAggregateChild: false });
  const history = synthetic.histories[0]!;
  const boundary = count - 100;
  const entries = history.series.entries.map((e, i) => i < boundary ? e : withEntrySnapshot(e,
    createAnchorSnapshot(e.anchor.snapshot.features.map(f => withName(f, 'B')), e.anchor.snapshot.vertices)));
  const project = { ...synthetic, histories: [{ ...history, series: { entries } }] };
  act(() => app.store.getState().reflectLoadedProject(project, {}));
  await app.flush();
  await app.click('sidebar-tab-list');
  act(() => fireEvent.click(screen.getAllByTestId(/^feature-list-item-/)[0]!));
  await app.flush();
  await app.click('sidebar-tab-properties');
  expect(screen.getByTestId('app-active-feature').textContent).toMatch(/\S/);
  expect(observed.calls.some(c => c.endYear === boundary)).toBe(true);
  const button = screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, '年') });
  for (let i = 0; i < 3; i++) {
    const year = app.store.getState().currentTime.year;
    observed.calls.length = 0;
    act(() => {
      fireEvent.pointerDown(button, { button: 0, buttons: 1, pointerId: 1 });
      fireEvent.pointerUp(button, { button: 0, buttons: 0, pointerId: 1 });
    });
    await app.flush();
    expect(app.store.getState().currentTime.year).toBe(year + 1);
    expect(observed.calls.length).toBeGreaterThan(0);
    expect(observed.calls.every(c => c.endYear === boundary)).toBe(true);
    const reads = observed.calls.reduce((sum, c) => sum + c.reads, 0);
    if (profile) console.log('B59_INDEX_FRAME', JSON.stringify({ count, reads, calls: observed.calls }));
    expect(reads).toBeLessThanOrEqual(40);
    expect(observed.calls.every(c => c.indexed)).toBe(true);
  }

  // A date-only draft does not change the carried attributes: the actual
  // attribute comparison alone cannot establish that there is no draft.
  await app.click('mode-view');
  const summary = screen.getByTestId(/^anchor-interval-summary-/);
  act(() => fireEvent.click(summary));
  const start = screen.getByTestId(/^anchor-interval-start-.*-year$/) as HTMLInputElement;
  const original = start.value;
  observed.calls.length = 0;
  act(() => fireEvent.change(start, { target: { value: '' } }));
  await app.flush();
  expect(start.value).not.toBe(original);
  if (profile) console.log('B59_INDEX_DRAFT', JSON.stringify({ count, calls: observed.calls }));
  expect(observed.calls.some(c => c.indexed === false && c.reads >= boundary && c.endYear === boundary)).toBe(true);
});
