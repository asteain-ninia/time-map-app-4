// 実Appの錨レーン＋実際の地物系列で束と時間軸の上限を確認する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { toPersistedUiSettings } from './file-ops/ui-settings-bridge';
import { mountApp, withName } from './fixtures-app-bench';
import { DEFAULT_PROJECT_SETTINGS } from './state/settings';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); captured.stores.length = 0; vi.restoreAllMocks(); });

const july = timePointYearMonthDay(1200, 7, 1);
const face = leafTile('a', 0, 0, 10, 10);
function project(times: readonly TimePoint[], maxYear: number): DomainProject {
  return { ...buildEmptyProject(),
    uiSettings: toPersistedUiSettings({ ...DEFAULT_PROJECT_SETTINGS, timelineMaxYear: maxYear }),
    histories: [{
    featureId: fid('a'),
    series: { entries: times.map((start, i) => ({
      start, end: null,
      anchor: anchorOf(`rail-${String(i)}`, [withName(face.feature, `地物${String(i)}`)], face.vertices),
    })) },
  }] };
}
async function open(times: readonly TimePoint[], year: number, maxYear = 10000) {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project(times, maxYear),
  );
  await app.click('mode-view');
  act(() => {
    app.store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump);
    app.store.getState().setActiveFeature(fid('a'));
  });
  await app.flush();
  expect(readRailObservation()!.getAnchorLaneStats().anchorCount).toBe(times.length);
  return app;
}

it('B526: 同年の2件だけの束を押すと、後の無関係な錨を並べず、2番目の日へ移る', async () => {
  const app = await open([timePointYear(1200), july, timePointYear(1600), timePointYear(2200), timePointYear(3000)], 1500);
  const v = readRailObservation()!.getRailView();
  const lane = screen.getByTestId('anchor-lane');
  const px = ((1200.5 - v.minYear) / (v.maxYear - v.minYear)) * v.pixelLength;
  act(() => fireEvent.pointerDown(lane, { button: 0, clientX: px }));
  expect(screen.getByTestId('anchor-bundle-title').textContent).toContain('2 件');
  const rows = [...screen.getByTestId('anchor-bundle').querySelectorAll('li button')];
  expect(rows.map((row) => row.textContent)).toEqual(['1200年', '1200年7月1日']);
  act(() => fireEvent.click(rows[1]!));
  await app.flush();
  expect(app.text('timeline-current')).toBe('1200年7月1日');
  expect(screen.queryByTestId('anchor-bundle')).toBeNull();
});

it('B527: 既定上限の錨を列に描き、右クリックで錨の操作を出し、拡大しても飛べる', async () => {
  const app = await open([timePointYear(1000), timePointYear(10000)], 1100);
  const lane = screen.getByTestId('anchor-lane');
  const assertTerminalMark = () => {
    const o = readRailObservation()!;
    const v = o.getRailView();
    const marks = o.getAnchorMarkPositions();
    expect(v.maxYear).toBe(10000);
    expect(marks).toContain(Math.floor(v.pixelLength) - 1);
    return Math.floor(v.pixelLength) - 0.5;
  };
  const px = assertTerminalMark();
  act(() => fireEvent.contextMenu(lane, { clientX: px, clientY: 10 }));
  expect(screen.getByTestId('context-menu').getAttribute('data-rail-target')).toBe('anchor');
  expect(app.text('timeline-current')).toBe('1100年');
  const jump = screen.getByTestId('context-menu').querySelector('[data-rail-item="jumpToAnchor"]')!;
  act(() => fireEvent.click(jump));
  await app.flush();
  expect(app.text('timeline-current')).toBe('10000年');
  for (let i = 0; i < 3; i += 1) await app.click('rail-zoom-in');
  const zoomedPx = assertTerminalMark();
  await app.moveTo(9900);
  expect(app.text('timeline-current')).toBe('9900年');
  act(() => fireEvent.pointerDown(lane, { button: 0, clientX: zoomedPx }));
  await app.flush();
  expect(app.text('timeline-current')).toBe('10000年');
});

it('B527: 設定で上限を変えても、その上限の錨が最後の列に出る', async () => {
  const app = await open([timePointYear(1000), timePointYear(2400)], 1100, 2400);
  const o = readRailObservation()!;
  const v = o.getRailView();
  expect(v.maxYear).toBe(2400);
  expect(o.getAnchorMarkPositions()).toContain(v.pixelLength - 1);
  const lane = screen.getByTestId('anchor-lane');
  act(() => fireEvent.contextMenu(lane, { clientX: v.pixelLength - 0.5, clientY: 10 }));
  expect(screen.getByTestId('context-menu').getAttribute('data-rail-target')).toBe('anchor');
  const jump = screen.getByTestId('context-menu').querySelector('[data-rail-item="jumpToAnchor"]')!;
  act(() => fireEvent.click(jump));
  await app.flush();
  expect(app.text('timeline-current')).toBe('2400年');
});
