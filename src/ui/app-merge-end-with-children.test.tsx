// 結合の確認の画面の、下位領域の終了の選択（B730）。実際の App で画面を操作し、初めの選択・確定した記録・元に戻す・重なりの解決を
// やめたときの持ち越しを確かめる。選択ごとの記録の中身は `merge/merge-end-with-children.test.tsx` が見る。

import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { setEndWithChildren } from '../domain/anchor-series';
import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import type { LeafFeature } from '../domain/feature';
import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 1500 年に下位領域ごと終わる国 N（州 P・直轄領 D）と、`end` 年に終わる国 M（州 Q）。`extra` は足す記録。 */
function world(end: number | undefined, ...extra: DomainProject['histories']): DomainProject {
  const [p, d, q] = [leafTile('P', 0, 0, 10, 10, 'N'), leafTile('D', 10, 0, 10, 10, 'N'), leafTile('Q', 20, 0, 10, 10, 'M')];
  const n = history('N', [{ year: 1000, end: 1500, features: [withName(aggregate('N'), '北国')], vertices: [] }]);
  return {
    ...buildEmptyProject(),
    histories: [
      { ...n, series: setEndWithChildren(n.series, timePointYear(1500), true, getCalendar('gregorian')) },
      history('P', [{ year: 1000, features: [withName(p.feature, '北州')], vertices: p.vertices }]),
      history('D', [{ year: 1000, features: [{ ...(withName(d.feature, '北国 直轄領') as LeafFeature), directDomain: true }], vertices: d.vertices }]),
      history('M', [{ year: 1000, ...(end === undefined ? {} : { end }), features: [withName(aggregate('M'), '南国')], vertices: [] }]),
      history('Q', [{ year: 1000, features: [withName(q.feature, '南州')], vertices: q.vertices }]),
      ...extra,
    ],
  };
}
async function open(root: DomainProject): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  if (app.has('repair-dialog')) await app.click('repair-apply');
  await app.moveTo(1300);
  await app.click('mode-view');
  for (const id of ['N', 'M']) await app.click(`ledger-mark-${id}`);
  await app.click('tool-edit.merge');
  await app.click('merge-confirm');
  expect(app.has('merge-options-dialog')).toBe(true);
  return app;
}
async function confirm(app: AppBench): Promise<DomainProject> {
  await app.click('merge-options-confirm');
  await waitFor(() => expect(app.has('merge-options-dialog')).toBe(false));
  return app.store.getState().domain;
}
const namesAt = (root: DomainProject, year: number): string[] => featuresAt(root, timePointYear(year)).map((f) => f.attributes.name).sort();

describe('下位領域ごと終わる予定の国を結合する確認の画面（B730）', () => {
  it('初めの選択は「下位領域は残す」で、州と直轄領は 1500 年から後も続く', async () => {
    const app = await open(world(1400));
    expect(app.text('merge-end-children')).toContain(
      '「北国」は、下位領域 2 件（北州・北国 直轄領）と一緒に1500年で終了する予定です。その年からの下位領域の扱いを選択してください。',
    );
    expect(screen.getByTestId('merge-end-children-keep')).toBeChecked();
    expect(namesAt(await confirm(app), 1500)).toEqual(['北国 直轄領', '北州', '南州'].sort());
  });

  it('「下位領域も同じ年に終わらせる」を選ぶと、州と直轄領も 1500 年で終わる。元に戻せる', async () => {
    const app = await open(world(1400));
    const before = app.store.getState().domain;
    await app.click('merge-end-children-together');
    const after = await confirm(app);
    expect(namesAt(after, 1499)).toContain('北州');
    expect(namesAt(after, 1500)).toEqual(['南州']);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(projectsEqual(app.store.getState().domain, before)).toBe(true);
  });

  it('結合する相手が終わらない国でも選べる。終わる州と外れる土地を言い、選ぶと 1500 年で終わる。元に戻せる', async () => {
    const app = await open(world(undefined));
    const before = app.store.getState().domain;
    const text = app.text('merge-end-children');
    expect(text).toContain('下位領域 2 件（北州・北国 直轄領）と一緒に1500年で終了する予定です。');
    expect(text).toContain('終わらせる場合は、下位領域それぞれの終了年が1500年になります。');
    expect(text).toContain('直轄領「北国 直轄領」だった土地は、1500年に結合後の地物の直轄領から外れます。');
    expect(screen.getByTestId('merge-end-children-keep')).toBeChecked();
    await app.click('merge-end-children-together');
    const after = await confirm(app);
    expect(namesAt(after, 1499)).toEqual(expect.arrayContaining(['北州', '南州']));
    expect(namesAt(after, 1500)).toHaveLength(2);
    expect(namesAt(after, 1500)).toContain('南州');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(projectsEqual(app.store.getState().domain, before)).toBe(true);
  });

  it('重なりの解決をやめて開き直すと前に選んだままで、解決すると予定どおり終わる', async () => {
    // 1350〜1380 年に、1 つにまとまる直轄領と重なる隣国。
    const [narrow, wide, e] = [leafTile('c', 50, 0, 10, 10), leafTile('c', 35, 0, 25, 10), leafTile('E', 30, 0, 10, 10, 'M')];
    const c = withName(narrow.feature, '隣国');
    const app = await open(world(1400, history('E', [
      { year: 1000, features: [{ ...(withName(e.feature, '南国 直轄領') as LeafFeature), directDomain: true }], vertices: e.vertices },
    ]), history('c', [
      { year: 1000, features: [c], vertices: narrow.vertices },
      { year: 1350, features: [withName(wide.feature, '隣国')], vertices: wide.vertices },
      { year: 1380, features: [c], vertices: narrow.vertices },
    ])));
    await app.click('merge-end-children-together');
    await app.click('merge-options-confirm');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await app.key('Escape');
    await app.click('merge-confirm');
    expect(screen.getByTestId('merge-end-children-together')).toBeChecked();
    // 重なりを解決して確定しても、北国の州と直轄領は 1500 年で終わる。
    await app.click('merge-options-confirm');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    for (const input of document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')) {
      if (input.closest('label')?.textContent?.includes('隣国') === true) await app.click(input.dataset['testid']!);
    }
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    const after = app.store.getState().domain;
    expect(namesAt(after, 1499)).toContain('北州');
    expect(namesAt(after, 1500)).toEqual(['南国 直轄領', '南州', '隣国'].sort());
  });
});
