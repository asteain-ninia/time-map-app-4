// 世界を一周する分断線で国を北側と南側に分ける操作を、App の画面から確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { FEATURE_KIND } from '../domain/feature';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { project } from './fixtures-vanish-shape';
import { box, circle, face, N, oneYear, type Face } from './fixtures-world-circling';
import { featuresAt } from './live-lookup';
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
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Point = readonly [number, number];
const LAYER = 'knife-input-layer';
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;
const guide = (app: AppBench): string => app.text('option-bar-next-step');
/** その年の面ごとの、外周と穴の、一周の側と頂点の数。 */
const shapesOf = (app: AppBench): string[] =>
  featuresAt(domainOf(app), timePointYear(1000)).map((f) => (f.kind !== FEATURE_KIND.Leaf ? '集約' : f.shape.rings
    .map((r) => `${r.kind}${r.circlingSide ?? ''}${String(r.vertexIds.length)}`).join(' ')));

/** 国を開き、［分割］で国 `at` を選ぶ。 */
async function begin(f: Face, at: Point = [10, 70]): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project([oneYear(f)]));
  await app.moveTo(1000);
  await app.click('mode-view');
  await app.click('tool-edit.knife');
  await app.tap(LAYER, ...at);
  return app;
}
const tap = async (app: AppBench, points: readonly Point[]): Promise<void> => {
  for (const [lon, lat] of points) await app.tap(LAYER, lon, lat);
};
/** 確定して、残す側を選ばずに進み、新しい国に名前を付けて保存する。 */
async function finish(app: AppBench): Promise<void> {
  await app.click('knife-confirm-cut');
  await screen.findByTestId('knife-confirm-inheritor');
  await app.click('knife-confirm-inheritor');
  await screen.findByTestId('add-name');
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい国' } }); });
  await app.click('add-save');
  await waitFor(() => expect(app.has('add-name')).toBe(false));
}
async function expectKept(app: AppBench, start: DomainProject): Promise<void> {
  const checked = checkConsistency(domainOf(app), getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices ?? []).toEqual([]);
  const after = serialize(domainOf(app));
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(domainOf(app))).toEqual(serialize(start));
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(serialize(domainOf(app))).toEqual(after);
  await app.click('tool-edit.select');
  await app.open(domainOf(app));
  await app.click('unsaved-discard');
  expect(app.has('repair-dialog')).toBe(false);
  expect(serialize(domainOf(app))).toEqual(after);
}

it.each([
  ['東回り', [[-150, 50], [-30, 55], [90, 50]]],
  ['西回り', [[150, 50], [30, 55], [-90, 50]]],
] as const)('%sに一周して最初の点の円をクリックすると、北側と南側に分かれる', async (_, line) => {
  const app = await begin(face('A', circle(20, N)));
  const start = domainOf(app);
  await tap(app, [...line, line[0]]);
  expect(guide(app)).toContain('北側と南側');
  await finish(app);
  expect(shapesOf(app).sort()).toEqual(['territorynorth3', 'territorynorth3 holenorth3']);
  await expectKept(app, start);
});

it.each([
  ['1 個', [[30, 50]], 1], ['2 個', [[30, 50], [100, 55]], 2],
] as const)('点が %sのときは、［一周の輪郭にする］で一周する', async (_, line, count) => {
  const app = await begin(face('A', circle(20, N)));
  const start = domainOf(app);
  expect(app.has('knife-circle-world')).toBe(false);
  await tap(app, line);
  await app.click('knife-circle-world');
  expect(app.has('knife-circle-world')).toBe(false);
  expect(guide(app)).toContain('北側と南側');
  // 一周した線には、点を足さない。
  await tap(app, [[-100, 30]]);
  await finish(app);
  expect(shapesOf(app).sort()).toEqual([`territorynorth${String(count)}`, `territorynorth3 holenorth${String(count)}`].sort());
  await expectKept(app, start);
});

it('世界の全部を、緯度の円で北と南に分けられる', async () => {
  const app = await begin(face('A', { at: [], side: N }));
  const start = domainOf(app);
  await tap(app, [[0, 0]]);
  await app.click('knife-circle-world');
  await finish(app);
  expect(shapesOf(app).sort()).toEqual(['territorynorth1', 'territorysouth1']);
  await expectKept(app, start);
});

it('［1 つ戻す］で一周が解けて、線の続きを描ける。点が無くなれば、確定もできない', async () => {
  const app = await begin(face('A', circle(20, N)));
  await tap(app, [[30, 50]]);
  await app.click('knife-circle-world');
  await app.click('knife-undo');
  expect(app.has('knife-circle-world')).toBe(false);
  expect(screen.getByTestId('knife-confirm-cut')).toBeDisabled();
  await tap(app, [[30, 50], [100, 55]]);
  await app.click('knife-circle-world');
  await app.click('knife-undo');
  expect(app.has('knife-circle-world')).toBe(true);
});

it('1 点で一周した線も、Escape とツールの切り替えで破棄の確認をする', async () => {
  const app = await begin(face('A', circle(20, N)));
  await tap(app, [[30, 50]]);
  await app.click('knife-circle-world');
  await app.key('Escape');
  expect(app.has('knife-draft-discard-confirm')).toBe(true);
  await app.click('knife-draft-discard-no');
  await app.click('tool-edit.vertex');
  expect(app.has('knife-draft-discard-confirm')).toBe(true);
});

it('経度が同じ 2 点は、［一周の輪郭にする］を押したときに理由を言って断る', async () => {
  const app = await begin(face('A', circle(20, N)));
  await tap(app, [[30, 50], [30, 60]]);
  await app.click('knife-circle-world');
  expect(guide(app)).toContain('経度');
  expect(app.has('knife-circle-world')).toBe(true);
});

it('断られた線の文は、一周させるか、極に点を置くか、1 つ戻すと消える', async () => {
  const app = await begin(face('A', circle(20, N)));
  const refuse = async (): Promise<void> => {
    await app.click('knife-confirm-cut');
    await waitFor(() => expect(app.has('knife-message')).toBe(true));
  };
  await tap(app, [[30, 10], [40, 50]]); // 面の中で終わる線
  await refuse();
  await app.click('knife-circle-world');
  expect(app.has('knife-message')).toBe(false);
  expect(guide(app)).toContain('北側と南側');
  await app.click('knife-undo');
  await tap(app, [[40, 50]]);
  await refuse();
  await tap(app, [[40, 95]]); // 地図の上の端の外
  expect(app.has('knife-message')).toBe(false);
  await refuse();
  await app.click('knife-undo');
  expect(app.has('knife-message')).toBe(false);
});

it('片側に土地が無ければ、理由を言って断り、記録を変えない', async () => {
  const app = await begin(face('A', circle(60, N)));
  const start = domainOf(app);
  await tap(app, [[30, 20]]);
  await app.click('knife-circle-world');
  await app.click('knife-confirm-cut');
  await waitFor(() => expect(guide(app)).toContain('片側に'));
  expect(domainOf(app)).toBe(start);
});

it('普通の輪郭の面では、［一周の輪郭にする］を出さない', async () => {
  const app = await begin(face('A', box(-50, 40, 50, 80)));
  await tap(app, [[0, 30]]);
  expect(app.has('knife-circle-world')).toBe(false);
});
