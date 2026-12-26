// B743: 国の海岸の頂点だけを使って湾を埋める面を追加したとき、上位領域の初期値はその国にならない。
// 地図でのクリックから保存までを通し、記録も確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid } from '../domain/deletion/fixtures';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import { face, oneYear } from './fixtures-world-circling';
import { featureByIdAt, featuresAt } from './live-lookup';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('海岸の頂点だけを使って湾を埋める面の上位領域（B743）', () => {
  it('初期値は最上位で、保存しても国は末端地物のまま変わらない', async () => {
    const country = face('C', { at: [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]] });
    const app = await mountApp(() => harness.stores.at(-1) as never, { ...buildEmptyProject(), histories: [oneYear(country)] });
    await app.moveTo(1000);
    await app.click('mode-view');
    await app.click('tool-add.area');
    for (const point of [[10, 10], [20, 10], [20, 30], [10, 30]] as const) await app.tap('add-input-layer', point[0], point[1]);
    await app.key('Enter', { code: 'Enter' });
    expect((screen.getByTestId('add-parent') as HTMLSelectElement).value).toBe('');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '湾の国' } }); });
    await app.click('add-save');
    await waitFor(() => expect(featuresAt(app.store.getState().domain, timePointYear(1000))).toHaveLength(2));
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1000), fid('C'))?.kind).toBe('leaf');
  });
});
