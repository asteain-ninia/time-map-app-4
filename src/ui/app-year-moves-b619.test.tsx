// 右サイドバーの歴史の錨の行と、時間軸の案内文を画面から確かめる（B619・B622）。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import { asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear, timePointYearMonthDay } from '../domain/time/time-point';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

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
});

/** `year` 年に始まる「エー」だけの世界。 */
function world(year: number): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
    ],
  };
}

const mount = (year: number): Promise<AppBench> =>
  mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world(year));

async function pressAnchorRow(app: AppBench): Promise<void> {
  const row = screen
    .getAllByRole('option')
    .find((el) => el.dataset['testid']?.startsWith('anchor-row-') === true);
  if (row === undefined) throw new Error('歴史の錨の行が無い');
  act(() => { fireEvent.click(row); });
  await app.flush();
}

async function altLeft(app: AppBench): Promise<number> {
  act(() => {
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });
    fireEvent.keyUp(document.body, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });
  });
  await app.flush();
  return app.store.getState().currentTime.year;
}

describe('B619 — 表示中の時点の歴史の錨の行を押す', () => {
  it('その後の Alt+← は、1 回で前の年へ戻る', async () => {
    const app = await mount(1200);
    await app.moveTo(3000);
    await app.moveTo(1200);
    await app.click('feature-list-item-a');
    await pressAnchorRow(app);
    await pressAnchorRow(app);
    expect(await altLeft(app)).toBe(3000);
  });

  it.each([
    ['年だけの時点', timePointYear(1200)],
    ['同じ日を月日まで言う時点', timePointYearMonthDay(1200, 1, 1)],
  ])('共有を解除した頂点が元の相手へ吸着しない働きは残る（%s から押す）', async (_name, at) => {
    const app = await mount(1200);
    act(() => { app.store.getState().setCurrentTime(at, TIME_CHANGE_SOURCE.NumericJump); });
    await app.flush();
    await app.click('feature-list-item-a');
    const from = asVertexId('former');
    const detached = asVertexId('detached');
    const state = app.store.getState();
    state.getUnshareSuppression().remember(state, [{ from, detached }]);
    const suppressed = () => {
      const s = app.store.getState();
      return s.getUnshareSuppression().targets(
        s, detached, { lon: 1, lat: 0 }, 5, (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }),
      );
    };
    expect(suppressed()).toEqual([from]);
    await pressAnchorRow(app);
    expect(app.store.getState().currentTime).toEqual(timePointYear(1200));
    expect(suppressed()).toEqual([from]);
    // 年を移って戻っても残る（B506）。
    await app.moveTo(1300);
    await app.moveTo(1200);
    expect(suppressed()).toEqual([from]);
  });
});

describe('B622 — 歴史の錨が 1 つだけのときの案内文', () => {
  it('時間軸の始まりが紀元前500年なら、その年を言う', async () => {
    const app = await mount(-500);
    act(() => { app.store.getState().setProjectTimelineRangeYears(-500, 10000); });
    await app.moveTo(-500);
    await app.click('feature-list-item-a');
    expect(app.text('anchor-lane-empty')).toContain('紀元前500年から始まる歴史の錨');
  });
});
