// Opt-in mounted-App measurement of B59/B63. No absolute latency assertion under jsdom.
// B59_PROFILE=timing|counts npx vitest run src/ui/b59-year-step-profile.test.tsx
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createSeriesResolver, resolveAt } from '../domain/anchor-series';
import { getCalendar } from '../domain/time/calendar';
import { normalize } from '../domain/time/normalized';
import { timePointYear } from '../domain/time/time-point';
import type { DomainProject } from '../domain/persistence/index';
import { buildSyntheticAnchorProject } from './e2e/synthetic-project';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import { StatusMessageStore } from './shell/status-message';
import { RAIL_STRINGS } from './timeline/rail-strings';
import type { SessionStore } from './state/store';

const profile = vi.hoisted(() => ({
  stores: [] as unknown[], active: false, depth: 0, calls: 0, totalEntries: 0,
  normalizations: 0, comparisons: 0, longCalls: 0,
}));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      profile.stores.push(store);
      return store;
    },
  };
});
vi.mock('../domain/anchor-series', async (importActual) => {
  const actual = await importActual<typeof import('../domain/anchor-series')>();
  if (process.env.B59_PROFILE !== 'counts') return actual;
  const wrapped: typeof actual.resolveAt = (series, time, calendar) => {
    if (!profile.active) return actual.resolveAt(series, time, calendar);
    profile.calls++;
    profile.totalEntries += series.entries.length;
    if (series.entries.length >= 50_000) profile.longCalls++;
    profile.depth++;
    try { return actual.resolveAt(series, time, calendar); }
    finally { profile.depth--; }
  };
  return { ...actual, resolveAt: wrapped };
});
vi.mock('../domain/time/normalized', async (importActual) => {
  const actual = await importActual<typeof import('../domain/time/normalized')>();
  if (process.env.B59_PROFILE !== 'counts') return actual;
  const norm: typeof actual.normalize = (...args) => {
    if (profile.active && profile.depth > 0) profile.normalizations++;
    return actual.normalize(...args);
  };
  const compare: typeof actual.compareNormalized = (...args) => {
    if (profile.active && profile.depth > 0) profile.comparisons++;
    return actual.compareNormalized(...args);
  };
  return { ...actual, normalize: norm, compareNormalized: compare };
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const median = (samples: readonly number[]): number => {
  const s = [...samples].sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2;
};

it.skipIf(!process.env.B59_PROFILE)('B59: mounted 50k-anchor year step with and without status publication', async () => {
  const base = buildEmptyProject();
  const app = await mountApp(
    () => profile.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    base,
  );
  const synthetic = buildSyntheticAnchorProject(base, 50_000, { asAggregateChild: false });
  act(() => app.store.getState().reflectLoadedProject(synthetic, {}));
  await app.flush();
  const status = StatusMessageStore.prototype.notice;
  let suppress = false;
  let announcements = 0;
  vi.spyOn(StatusMessageStore.prototype, 'notice').mockImplementation(function (this: StatusMessageStore, text) {
    if (text.includes(RAIL_STRINGS.movedTo(''))) {
      announcements++;
      if (suppress) return;
    }
    status.call(this, text);
  });
  const measure = async (label: string, muted: boolean) => {
    suppress = muted;
    const samples: number[] = [];
    const counted: unknown[] = [];
    const button = screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, '年') });
    const readout = screen.getByTestId('timeline-current');
    for (let i = 0; i < 12; i++) {
      const before = readout.textContent;
      const year = app.store.getState().currentTime.year;
      announcements = 0;
      Object.assign(profile, { calls: 0, totalEntries: 0, longCalls: 0, normalizations: 0, comparisons: 0 });
      profile.active = true;
      const start = performance.now();
      try {
        act(() => {
          fireEvent.pointerDown(button, { button: 0, buttons: 1, pointerId: 1 });
          fireEvent.pointerUp(button, { button: 0, buttons: 0, pointerId: 1 });
        });
      } finally { profile.active = false; }
      const elapsed = performance.now() - start;
      expect(readout.textContent).not.toBe(before);
      expect(app.store.getState().currentTime.year).toBe(year + 1);
      expect(announcements).toBe(1);
      if (i >= 2) {
        samples.push(elapsed);
        counted.push({ calls: profile.calls, longCalls: profile.longCalls, totalEntries: profile.totalEntries,
          normalizations: profile.normalizations, comparisons: profile.comparisons });
      }
      // Allow unrelated timers/microtasks to settle between observed frames.
      await app.flush();
    }
    console.log('B59_SAMPLE', JSON.stringify({ label, mode: process.env.B59_PROFILE,
      milliseconds: samples, median: median(samples), counted }));
  };
  await measure('unselected/status', false);
  await measure('unselected/muted', true);
  await app.click('sidebar-tab-list');
  const row = screen.getAllByTestId(/^feature-list-item-/)[0]!;
  act(() => fireEvent.click(row));
  await app.flush();
  await app.click('sidebar-tab-properties');
  expect(screen.getByTestId('app-active-feature').textContent).toMatch(/\S/);
  // ABBA controls reduce drift from status muting order.
  await measure('selected/status A', false);
  await measure('selected/muted B', true);
  await measure('selected/muted B2', true);
  await measure('selected/status A2', false);

  if (process.env.B59_PROFILE === 'timing') {
    const series = synthetic.histories[0]!.series;
    const cal = getCalendar('gregorian');
    const queries = Array.from({ length: 40 }, (_, i) => timePointYear(1000 + i * 973));
    const resolver = createSeriesResolver(series, cal);
    const ns = queries.map(q => normalize(q, cal));
    const plain: number[] = [], precomputed: number[] = [];
    const loop = (resolved: boolean) => {
      let count = 0;
      const begin = performance.now();
      for (let j = 0; j < queries.length; j++) {
        const r = resolved ? resolver(ns[j]!) : resolveAt(series, queries[j]!, cal);
        if (r.kind === 'present') count++;
      }
      const elapsed = performance.now() - begin;
      expect(count).toBe(queries.length);
      return elapsed / queries.length;
    };
    for (let i = 0; i < 10; i++) {
      const a = loop(i % 2 === 0);
      const b = loop(i % 2 !== 0);
      if (i >= 2) {
        plain.push(i % 2 === 0 ? b : a);
        precomputed.push(i % 2 === 0 ? a : b);
      }
    }
    const cold: number[] = [];
    for (let i = 0; i < 14; i++) {
      // A fresh immutable array invalidates any previous order proof.
      const unseen = { entries: [...series.entries] };
      const begin = performance.now();
      const r = resolveAt(unseen, queries[i]!, cal);
      const elapsed = performance.now() - begin;
      expect(r.kind).toBe('present');
      if (i >= 2) cold.push(elapsed);
    }
    console.log('B59_PURE', JSON.stringify({ plain, precomputed, cold,
      medians: [median(plain), median(precomputed), median(cold)] }));
  }
}, 180_000);
