// B653: 日付変更線をまたぐ線情報を一覧でクリックすると、地図がその線にズームして表示される。［全体］も
// 世界全体より広く表示しない。実際の App で、一覧と［全体］のボタンを使って確認する。

import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature } from '../domain/feature';
import { asFeatureId, asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { createVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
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

type History = DomainProject['histories'][number];

function lineHistory(id: string, name: string, coords: readonly (readonly [number, number])[]): History {
  const vertices = coords.map(([lon, lat], i) => createVertex(asVertexId(`v-${id}-${i}`), createCoordinate(lon, lat)));
  const feature = createLineFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    vertices.map((v) => v.id),
  );
  return history(id, [{ year: 1000, features: [feature], vertices }]);
}

/** 150〜160 度の面と、175 → -175 → -165 度の線（日付変更線をまたぐ。長さは経度 20 度ぶん）。 */
async function mount(): Promise<AppBench> {
  Element.prototype.scrollIntoView = () => {};
  const west = leafTile('w', 150, 0, 10, 10);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [
      history('w', [{ year: 1000, features: [withName(west.feature, '西の面')], vertices: west.vertices }]),
      lineHistory('sl', '日付変更線の線', [
        [175, 20],
        [-175, 20],
        [-165, 25],
      ]),
    ],
  });
  await app.moveTo(1100);
  return app;
}

/** 地図の左端と右端の経度の差（度）。 */
async function shownLonSpan(app: AppBench): Promise<number> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  await app.flush();
  const hook = (window as unknown as { __E2E__: { screenToWorld: (x: number, y: number) => { lon: number } } }).__E2E__;
  return hook.screenToWorld(799, 300).lon - hook.screenToWorld(0, 300).lon;
}

describe('B653: 日付変更線をまたぐ線情報へ地図を寄せる', () => {
  it('一覧で線を押すと、線の範囲（経度 20 度）へ寄り、世界より広く表示しない', async () => {
    const app = await mount();
    await app.click('feature-list-item-w');
    const faceSpan = await shownLonSpan(app);
    await app.click('feature-list-item-sl');
    const lineSpan = await shownLonSpan(app);
    expect(faceSpan).toBeLessThan(60);
    expect(lineSpan).toBeLessThan(120);
  });

  it('［全体］は、面と線を合わせた範囲（経度 45 度）へ寄る', async () => {
    const app = await mount();
    await app.click('map-fit-all');
    expect(await shownLonSpan(app)).toBeLessThan(180);
  });
});
