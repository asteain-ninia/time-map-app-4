// @vitest-environment jsdom
// B738: 確定で新しくできるはずだった地物が、重なりの解決で全部覆われてどの年にも残らなかったら、結果の文で言う。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';

import { RESOLVED_STRINGS } from './conflict/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      harness.stores.push(store);
      return store;
    },
  };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NEW = '新国';
const NOTE = RESOLVED_STRINGS.neverCreated([NEW]);

type Tile = ReturnType<typeof leafTile>;
const land = (tile: Tile, name: string, end?: number) =>
  history(String(tile.feature.id), [{
    year: 1000,
    ...(end === undefined ? {} : { end }),
    features: [withName(tile.feature, name)],
    vertices: tile.vertices,
  }]);

async function mount(...histories: DomainProject['histories']): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories,
  });
  if (app.has('repair-dialog')) await app.click('repair-apply');
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}

async function saveAs(app: AppBench, name: string): Promise<void> {
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: name } }); });
  await app.flush();
  await app.click('add-save');
}

/** 重なりの解決で、新しくできる地物でない側を全部残す。 */
async function keepOthers(app: AppBench): Promise<void> {
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
  const inputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')];
  for (const name of new Set(inputs.map((input) => input.name))) {
    act(() => {
      fireEvent.click(inputs.find((input) => input.name === name && input.closest('label')?.textContent?.includes(NEW) === false)!);
    });
  }
  await app.flush();
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
}

const names = (app: AppBench) => app.store.getState().domain.histories.map((h) => String(h.featureId));
const result = (app: AppBench) => app.text('statusbar-result');

/** 手前のユーに穴をあける。穴の土地には、もとからティーが重なっている。 */
async function drillUnder(app: AppBench): Promise<void> {
  await app.click('tool-edit.drill');
  for (const [lon, lat] of [[5, 10], [3, 5], [9, 5], [6, 12]] as const) await app.tap('drill-input-layer', lon, lat);
  await app.click('drill-confirm');
  await saveAs(app, NEW);
  await keepOthers(app);
}

/** ティーを経度 10 で分割する。新しくできる西側には、もとからユーが重なっている。 */
async function splitUnder(app: AppBench): Promise<void> {
  await app.click('tool-edit.knife');
  for (const [lon, lat] of [[25, 10], [10, 35], [10, -15]] as const) await app.tap('knife-input-layer', lon, lat);
  await app.click('knife-confirm-cut');
  await waitFor(() => expect(app.has('knife-confirm-inheritor')).toBe(true));
  await app.click('knife-confirm-inheritor');
  await saveAs(app, NEW);
  await keepOthers(app);
}

const T = leafTile('t', 0, 0, 30, 20);
const U = leafTile('u', -5, -5, 16, 30);

describe('B738: 新しくできるはずの地物が、重なりの解決で全部覆われたとき', () => {
  it.each([['穴あけ', drillUnder], ['分割', splitUnder]] as const)('%s: どの年にも残らなければ、結果の文で言う', async (_name, run) => {
    const app = await mount(land(T, 'ティー'), land(U, 'ユー'));
    await run(app);
    expect(names(app).sort()).toEqual(['t', 'u']);
    expect(result(app)).toContain('重なりを解消しました');
    expect(result(app)).toContain(NOTE);
  });

  it('ほかの年に残るなら言わない', async () => {
    const app = await mount(land(T, 'ティー'), land(U, 'ユー', 1300));
    await splitUnder(app);
    expect(names(app)).toHaveLength(3);
    expect(result(app)).toContain('重なりを解消しました');
    expect(result(app)).not.toContain(NOTE);
  });

  it('元からある地物がどの年にも残らなくなっても、作成されなかったとは言わない', async () => {
    const app = await mount(land(leafTile('c', 20, 0, 10, 10), NEW));
    act(() => { app.store.getState().setActiveFeature(fid('c')); });
    await app.flush();
    await app.click('tool-add.area');
    for (const [lon, lat] of [[20, 0], [30, 0], [30, 10], [20, 10]] as const) await app.tap('add-input-layer', lon, lat);
    await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-parent'), { target: { value: '' } }); });
    await app.flush();
    await saveAs(app, '別の国');
    await keepOthers(app);
    expect(result(app)).toContain('重なりを解消しました');
    expect(result(app)).not.toContain('作成されませんでした');
  });

  it('自動でできる直轄領が全部覆われたことは言わない', async () => {
    const land40 = leafTile('q', 0, 0, 40, 40);
    const app = await mount(land(land40, 'キュー'), land(leafTile('y', -5, -5, 50, 50), 'ワイ'));
    await app.click('tool-add.area');
    for (const [lon, lat] of [[5, 5], [5, 15], [15, 15], [15, 5]] as const) await app.tap('add-input-layer', lon, lat);
    await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-parent'), { target: { value: 'q' } }); });
    await app.flush();
    await saveAs(app, NEW);
    for (let round = 0; round < 3 && app.has('conflict-dialog'); round++) {
      const kept = [...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')]
        .filter((input) => input.closest('label')?.textContent?.includes('ワイ') === true);
      act(() => { for (const input of kept) fireEvent.click(input); });
      await app.flush();
      expect(screen.getByTestId('conflict-apply')).not.toBeDisabled();
      await app.click('conflict-apply');
      await waitFor(() => {
        if (!app.has('conflict-dialog')) return;
        expect(screen.getByTestId('conflict-apply')).toHaveAttribute('aria-busy', 'false');
        expect(app.has('conflict-rejection'), app.text('conflict-rejection')).toBe(false);
        expect(document.querySelector('[data-testid^="conflict-row-"][data-state="unresolved"]')).not.toBeNull();
      });
    }
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    expect(names(app)).toEqual(['q', 'y']);
    expect(result(app)).toContain(NOTE);
    expect(result(app)).not.toContain('直轄領は');
  });
});
