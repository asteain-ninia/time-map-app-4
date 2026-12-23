// 共有を解除した角を引いて確定し、取り消してからもう一度引く（B478）。App を丸ごと描き、右クリックの
// 「共有解除」・地図の引き・Ctrl+Z / Ctrl+Y を画面と同じ入口から通す。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid } from '../domain/deletion/fixtures';
import { asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';
import { TOOL_ID } from './shell/tools';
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

/** エーとビーが角 `s`（東経 40 度・北緯 0 度）を共有し、離れた所にシーがある。 */
const world = (): DomainProject => {
  const vertices = verts([
    ['a0', 0, 0], ['s', 40, 0], ['a2', 0, 40],
    ['b1', 80, 0], ['b2', 80, 40],
    ['c0', -80, 0], ['c1', -40, 0], ['c2', -80, 40],
  ]);
  const of = (...ids: string[]) => vertices.filter((v) => ids.includes(String(v.id)));
  return project([
    hist('a', [{ year: 1000, features: [leafOf('a', ['a0', 's', 'a2'])], vertices: of('a0', 's', 'a2') }]),
    hist('b', [{ year: 1000, features: [leafOf('b', ['s', 'b1', 'b2'])], vertices: of('s', 'b1', 'b2') }]),
    hist('c', [{ year: 1000, features: [leafOf('c', ['c0', 'c1', 'c2'])], vertices: of('c0', 'c1', 'c2') }]),
  ]);
};

const S = [40, 0] as const;
/** 吸着の距離の内。 */
const NEAR = [38, 0] as const;
const NEARER = [39, -2] as const;
/** 吸着の距離の外。 */
const FAR = [20, 0] as const;
/** ビーの側（東）へ引く先。内と外。 */
const NEAR_B = [42, 0] as const;
const FAR_B = [60, 0] as const;

async function openWorld(): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world());
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}

async function arm(app: AppBench, name: string): Promise<void> {
  act(() => app.store.getState().setActiveFeature(fid(name)));
  await app.flush();
  // 構えている道具のボタンをもう一度押すと道具を離すので、構えていないときだけ押す。
  if (app.store.getState().activeTool !== TOOL_ID.EditVertex) await app.click('tool-edit.vertex');
}

async function unshare(app: AppBench): Promise<void> {
  await arm(app, 'a');
  await app.rightClick('map-input-layer', ...S);
  const item = screen.getByTestId('context-menu').querySelector('[data-item-kind="unshare"]');
  act(() => {
    fireEvent.click(item!);
  });
  await app.flush();
  expect(shares(app)).toBe(false);
}

const undo = (app: AppBench): Promise<void> => app.key('z', { ctrlKey: true, code: 'KeyZ' });
const redo = (app: AppBench): Promise<void> => app.key('y', { ctrlKey: true, code: 'KeyY' });

const idsOf = (app: AppBench, name: string): readonly string[] => {
  const { domain, currentTime } = app.store.getState();
  const feature = featureByIdAt(domain, currentTime, fid(name));
  return feature?.kind === 'leaf' ? (feature.shape.rings[0]?.vertexIds ?? []).map(String) : [];
};
/** エーとビーが同じ頂点を引いているか。 */
const shares = (app: AppBench): boolean => idsOf(app, 'a').some((id) => idsOf(app, 'b').includes(id));
/** 地物の、角 `s` の側の頂点の経度。 */
const cornerLon = (app: AppBench, name: string, index: number): number | undefined => {
  const { domain, currentTime } = app.store.getState();
  return verticesAt(domain, currentTime).byId.get(asVertexId(idsOf(app, name)[index]!))?.coordinate.lon;
};

describe('B478: 共有を解除した角を引いて、取り消して、もう一度引く', () => {
  it('台の確かめ: 解除の直後は近くへ引いても吸着せず、一度離れてから戻すと吸着する', async () => {
    const app = await openWorld();
    await unshare(app);
    await app.drag(S, NEAR);
    expect(shares(app)).toBe(false);
    expect(cornerLon(app, 'a', 1)).toBeCloseTo(38, 0);
    // 離れてから戻すと、普通に吸着する。
    await app.drag(NEAR, FAR);
    await app.drag(FAR, NEAR);
    expect(shares(app)).toBe(true);
  });

  it.each([{ name: '近く', to: NEAR }, { name: '離れた所', to: FAR }])(
    '$name へ引いた確定を取り消すと、もう一度引いても元の相手へ吸着しない',
    async ({ to }) => {
      const app = await openWorld();
      await unshare(app);
      await app.drag(S, to);
      await undo(app);
      expect(cornerLon(app, 'a', 1)).toBe(40);
      await app.drag(S, NEAR);
      expect(shares(app)).toBe(false);
      expect(cornerLon(app, 'a', 1)).toBeCloseTo(38, 0);
    },
  );

  it('取り消した引きをやり直すと、やり直した位置からの引きは取り消す前と同じ吸着になる', async () => {
    const near = await openWorld();
    await unshare(near);
    await near.drag(S, NEAR);
    await undo(near);
    await redo(near);
    await near.drag(NEAR, NEARER);
    expect(shares(near)).toBe(false);
    expect(cornerLon(near, 'a', 1)).toBeCloseTo(39, 0);
    cleanup();

    // 距離の外へ引いた確定は、抑えを解いている。
    const far = await openWorld();
    await unshare(far);
    await far.drag(S, FAR);
    await undo(far);
    await redo(far);
    await far.drag(FAR, NEAR);
    expect(shares(far)).toBe(true);
  });

  it('共有の解除まで取り消すと 2 つの地物の角が一緒に動き、解除をやり直すと抑えも効く', async () => {
    const app = await openWorld();
    await unshare(app);
    await undo(app);
    expect(shares(app)).toBe(true);
    await redo(app);
    expect(shares(app)).toBe(false);
    await arm(app, 'a');
    await app.drag(S, NEAR);
    expect(shares(app)).toBe(false);
    expect(cornerLon(app, 'a', 1)).toBeCloseTo(38, 0);
    await undo(app);
    await undo(app);
    await arm(app, 'a');
    await app.drag(S, FAR);
    expect(shares(app)).toBe(true);
    expect(cornerLon(app, 'a', 1)).toBeCloseTo(20, 0);
  });

  it('元の相手の側を引いて取り消した後も、解除した角へ吸着しない', async () => {
    const app = await openWorld();
    await unshare(app);
    await arm(app, 'b');
    await app.drag(S, FAR_B);
    expect(cornerLon(app, 'b', 0)).toBeCloseTo(60, 0);
    await undo(app);
    await app.drag(S, NEAR_B);
    expect(shares(app)).toBe(false);
    expect(cornerLon(app, 'b', 0)).toBeCloseTo(42, 0);
  });

  it('ほかの地物の編集を挟んで取り消しても、解除した角の抑えは残る', async () => {
    const app = await openWorld();
    await unshare(app);
    await arm(app, 'c');
    await app.drag([-40, 0], [-50, 0]);
    expect(cornerLon(app, 'c', 1)).toBeCloseTo(-50, 0);
    await undo(app);
    await arm(app, 'a');
    await app.drag(S, NEAR);
    expect(shares(app)).toBe(false);
    expect(cornerLon(app, 'a', 1)).toBeCloseTo(38, 0);
  });

  it('ファイルを開き直すと、前のファイルで解除した覚えは残らない', async () => {
    const app = await openWorld();
    await unshare(app);
    const detachedWorld = app.store.getState().domain;
    await app.drop(detachedWorld);
    await app.click('unsaved-discard');
    await app.moveTo(1150);
    await app.click('mode-view');
    await arm(app, 'a');
    await app.drag(S, NEAR);
    expect(shares(app)).toBe(true);
  });
});
