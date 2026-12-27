// B420: 隣り合う頂点が同じ位置にある線情報は、修復の確認を出さずに開き、件数を 1 回知らせる。
import { cleanup, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { history } from '../../domain/deletion/fixtures';
import { asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence';
import { createVertex } from '../../domain/vertex';
import { mountApp } from '../fixtures-app-bench';
import { lineOf } from '../fixtures-edit-rig';
import type { SessionStore } from '../state/store';
import { buildEmptyProject } from './save-context';
import { REPAIR_STRINGS } from './strings';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('../state/store', async (importActual) => {
  const actual = await importActual<typeof import('../state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); harness.stores.length = 0; });

function project(points: readonly (readonly [number, number])[]): DomainProject {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`v${String(i)}`), { lon, lat }));
  return { ...buildEmptyProject(), histories: [history('L', [{ year: 0, features: [lineOf('L', vertices.map((v) => v.id))], vertices }])] };
}

it('そのまま開いて知らせ、記録は変えない。自分と交わる線では知らせない', async () => {
  const collapsed = project([[0, 0], [10, 0], [10, 0], [20, 0]]);
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, collapsed);
  await waitFor(() => expect(app.store.getState().domain.histories).toEqual(collapsed.histories));
  expect(app.has('repair-dialog')).toBe(false);
  await waitFor(() => expect(app.text('statusbar-result')).toContain(REPAIR_STRINGS.lineZeroLengthEdges(1)));

  const crossing = project([[0, 0], [20, 0], [20, 20], [10, 20], [10, -10]]);
  await app.open(crossing);
  await waitFor(() => expect(app.store.getState().domain.histories).toEqual(crossing.histories));
  expect(app.text('statusbar-result')).not.toContain('そのまま残しました');
});
