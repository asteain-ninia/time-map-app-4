// B467: 日付変更線をまたぐ穴と穴の中の飛び地を、App の輪郭ツールで追加する。［0度中心］で地図の左右の端に
// 分けて打っても、［180度中心］で続けて打ったときと同じ記録になる。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND } from '../domain/feature';
import { checkConsistency, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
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
});

const YEAR = timePointYear(1200);
type Point = readonly [number, number];
const HOLE: readonly Point[] = [[174, -7], [186, -7], [186, 7], [174, 7]];
const ENCLAVE: readonly Point[] = [[177, -3], [183, -3], [183, 3], [177, 3]];

/** 170〜190 度の面に、穴と穴の中の飛び地を順に打って、輪ごとの種類と座標を返す。 */
async function drawRings(preset: string, lonOnMap: (lon: number) => number): Promise<readonly unknown[]> {
  const a = leafTile('a', 170, -10, 20, 20);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }])],
  });
  await app.moveTo(1200);
  await app.click('mode-view');
  // 既存の頂点への吸着は切る。テスト環境の縮尺では吸着の許容距離が約 5.4 度あり、この面の角や穴の角の近くに
  // 配置する点がその頂点へ吸着する（吸着した輪は `app-ring-snap-b671.test.tsx` で確認する）。
  act(() => app.store.getState().setSnapSettings({ vertex: false }));
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: preset }));
  });
  await app.flush();
  for (const ring of [HOLE, ENCLAVE]) {
    if (!app.has('ring-edit-input-layer')) await app.click('tool-edit.ring');
    await app.tap('ring-edit-input-layer', lonOnMap(172), 0);
    for (const [lon, lat] of ring) await app.tap('ring-edit-input-layer', lonOnMap(lon), lat);
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe('');
  }
  const root = app.store.getState().domain;
  expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
  const feature = featureByIdAt(root, YEAR, fid('a'));
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error('面が存在しない');
  const store = verticesAt(root, YEAR);
  const rings = feature.shape.rings.map((r) => [r.kind, r.vertexIds.map((id) => getVertex(store, id)?.coordinate)]);
  cleanup();
  return rings;
}

describe('日付変更線をまたぐ輪は、地図の中心の経度によらず同じ記録になる', () => {
  it('［0度中心］で左右の端に分けて打つ／［180度中心］で続けて打つ', async () => {
    const split = await drawRings(LONGITUDE_SHIFT_TEXT.presetPrimeMeridian, (lon) => (lon > 180 ? lon - 360 : lon));
    expect(split).toHaveLength(3);
    expect(split).toEqual(await drawRings(LONGITUDE_SHIFT_TEXT.presetPacific, (lon) => lon));
  });
});
