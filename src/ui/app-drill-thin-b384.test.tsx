// B384・B409: 穴あけの範囲が細くつぶれているとき、「予期しないエラー」にせず、原因と次にできることを画面に出す。
//
//   npx vitest run src/ui/app-drill-thin-b384.test.tsx

import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { history } from '../domain/deletion/fixtures';
import { DRILL_REJECT, drillRejectMessage } from '../domain/drill/index';
import { createLeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { createShape, createTerritoryRing } from '../domain/ring';
import { createVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

type Pt = readonly [number, number];

function project(points: readonly Pt[]): DomainProject {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`v-${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(asFeatureId('A'), createBasicAttributes('国A', 0, 1),
    createColorInfo(false, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId('r'), vertices.map((v) => v.id))]));
  return { ...buildEmptyProject(), histories: [history('A', [{ year: 1000, features: [feature], vertices }])] };
}

const SQUARE: readonly Pt[] = [[0, -30], [30, -30], [30, 10], [0, 10]];

it.each([
  ['斜めの辺の上を折り返す範囲', [
    [8.384402381922918, -12.175087506711947], [19.34410827962167, -19.673833647242667],
    [12.329896505094469, -14.874636117303007], [5.546415381045138, -12.844206393097764]], DRILL_REJECT.EdgeFoldsBack],
  ['目盛りへ丸めると一直線になる範囲', [[2.00000001, 2], [2.1, 2.30000001], [2.29999999, 2.9]], DRILL_REJECT.NoArea],
] as const)('B384・B409: %sは、理由を画面に出し、点を残して描き直しへ戻れる', async (_, region, reason) => {
  const alert = vi.fn();
  vi.stubGlobal('alert', alert);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project(SQUARE));
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('feature-list-item-A');
  await app.click('tool-edit.drill');
  const before = app.store.getState().domain;
  await app.tap('drill-input-layer', 8, 8);
  for (const [lon, lat] of region) await app.tap('drill-input-layer', lon, lat);
  expect(app.text('drill-vertex-count')).toBe(String(region.length));
  await app.click('drill-confirm');
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新領' } });
  await app.click('add-save');

  expect(alert.mock.calls).toEqual([]);
  expect(app.store.getState().domain).toBe(before);
  expect(app.text('drill-message')).toBe(drillRejectMessage(reason));
  await app.click('drill-rejected-back');
  expect(app.text('drill-vertex-count')).toBe(String(region.length));
  vi.unstubAllGlobals();
});
