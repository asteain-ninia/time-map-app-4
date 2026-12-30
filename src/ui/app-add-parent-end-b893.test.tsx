// B893 / FR-77（2026-12-30 裁定）: 上位領域を選ぶ欄の候補と、現在の記録での終了時点。
// 歴史の錨の終了・飾りの終了年・地物の存在の終了を区別する。App の追加操作で確認する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { setEndWithChildren } from '../domain/anchor-series';
import { isAreaFeature } from '../domain/feature';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as Y, timePointYearMonthDay as D } from '../domain/time/time-point';
import type { DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featuresAt } from './live-lookup';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function leaf(
  id: string,
  name: string,
  x: number,
  y: number,
  end?: number,
  parent?: string,
): FeatureHistory {
  const { feature, vertices } = leafTile(id, x, y, 12, 12, parent);
  return history(id, [{ year: 1000, ...(end === undefined ? {} : { end }), features: [withName(feature, name)], vertices }]);
}

function project(): DomainProject {
  const fixed = leaf('fixed', '確定国', -65, 10, 1500);
  const rename = leaf('rename', '旧国名', -45, 10);
  const original = rename.series.entries[0]!;
  const renamed = leafTile('rename', -45, 10, 12, 12);
  const nextEntry = history('rename-next', [{ year: 1200, features: [withName(renamed.feature, '新国名')], vertices: renamed.vertices }]).series.entries[0]!;
  const gap = leaf('gap', '再興国', -25, 10, 1200);
  const returnLand = leafTile('gap', -25, 10, 12, 12);
  const returned = history('gap-return', [{ year: 1350, end: 1600, features: [withName(returnLand.feature, '再興国')], vertices: returnLand.vertices }]).series.entries[0]!;
  const monthly = leaf('monthly', '月日国', -5, 10);
  const opening = monthly.series.entries[0]!;
  const child = leaf('child', '州', 15, 10, 1470, 'agg');
  const sole = leaf('sole', '直轄領', 35, 10, 1500, 'country');
  const soleAnchor = sole.series.entries[0]!;
  const soleArea = soleAnchor.anchor.snapshot.features.find(isAreaFeature)!;
  const soleRecord = { ...soleArea, directDomain: true as const };
  const together = history('together', [{ year: 1000, end: 1500, features: [withName(aggregate('together'), '下位領域ごと終わる国')], vertices: [] }]);
  return { ...buildEmptyProject(), histories: [
    fixed,
    { ...rename, series: { entries: [{ ...original, end: Y(1200) }, nextEntry] } },
    { ...gap, series: { entries: [...gap.series.entries, returned] } },
    { ...monthly, series: { entries: [{ ...opening, end: D(1200, 8, 17) }] } },
    history('agg', [{ year: 1000, features: [withName(aggregate('agg'), '下位領域で続く国')], vertices: [] }]),
    child,
    history('country', [{ year: 1000, end: 1500, features: [withName(aggregate('country'), '直轄だけの国')], vertices: [] }]),
    { ...sole, series: { entries: [{ ...soleAnchor, anchor: { ...soleAnchor.anchor, snapshot: { ...soleAnchor.anchor.snapshot, features: [soleRecord] } } }] } },
    { ...together, series: setEndWithChildren(together.series, Y(1500), true, getCalendar('gregorian')) },
    leaf('together-child', '一緒に終わる州', 55, 30, undefined, 'together'),
    history('absent', [{ year: 1000, features: [withName(aggregate('absent'), '不在国')], vertices: [] }]),
    history('old-child', [{ year: 1000, end: 1100, features: [leafTile('old-child', 55, 10, 12, 12, 'absent').feature], vertices: leafTile('old-child', 55, 10, 12, 12, 'absent').vertices }]),
  ] };
}

async function mounted(p = project()): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, p);
  expect(app.has('repair-dialog'), app.text('repair-dialog')).toBe(false);
  expect(app.store.getState().domain.histories.map((h) => h.featureId)).toEqual(p.histories.map((h) => h.featureId));
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}

async function draw(app: AppBench, points: readonly (readonly [number, number])[] = [[-10, -18], [6, -18], [6, -4], [-10, -4]]): Promise<HTMLSelectElement> {
  await app.click('tool-add.area');
  for (const [x, y] of points) await app.tap('add-input-layer', x, y);
  await app.click('add-complete');
  return screen.getByTestId('add-parent') as HTMLSelectElement;
}

function labels(select: HTMLSelectElement): Record<string, string | null> {
  return Object.fromEntries([...select.options].map((option) => [option.value, option.textContent]));
}

describe('B893: 面追加時の上位領域の終了時点', () => {
  it('現在の区間を表示し、歴史の錨の切り替え・飾りの年とは区別する', async () => {
    const app = await mounted();
    const select = await draw(app);
    expect(select.value).toBe('');
    expect(labels(select)).toEqual({
      '': '最上位（上位領域を持たない）',
      fixed: '確定国（現在の記録では1500年で終了）',
      rename: '旧国名',
      gap: '再興国（現在の記録では1200年で終了）',
      monthly: '月日国（現在の記録では1200年8月17日で終了）',
      agg: '下位領域で続く国（現在の記録では1470年で終了）',
      child: '州（現在の記録では1470年で終了）',
      country: '直轄だけの国（現在の記録では1500年で終了）',
      together: '下位領域ごと終わる国（現在の記録では1500年で下位領域も一緒に終了）',
      'together-child': '一緒に終わる州（現在の記録では1500年で下位領域も一緒に終了）',
      absent: '不在国（この年は存在しません）',
    });
    expect([...select.options].every((option) => !option.disabled)).toBe(true);
  });

  it('終了したあとに再興した区間を表示し、終了した候補を選べるまま残すことはしない', async () => {
    const app = await mounted();
    await app.moveTo(1400);
    const select = await draw(app);
    expect(labels(select).gap).toBe('再興国（現在の記録では1600年で終了）');
    expect(labels(select).rename).toBe('新国名');
    expect(labels(select)).not.toHaveProperty('monthly');
    expect(labels(select).absent).toBe('不在国（この年は存在しません）');
  });

  it('有限の上位領域も既定に入り、今までと同じ番号で選び直せて保存できる', async () => {
    const app = await mounted();
    const select = await draw(app, [[-62, 13], [-56, 13], [-56, 19], [-62, 19]]);
    expect(select.value).toBe('fixed');
    expect(labels(select).fixed).toBe('確定国（現在の記録では1500年で終了）');
    for (const value of ['', 'fixed']) {
      act(() => fireEvent.change(select, { target: { value } }));
      await app.flush();
      expect(select.value).toBe(value);
    }
    act(() => fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新州' } }));
    await app.click('add-save');
    expect(app.has('add-property-form')).toBe(false);
    expect(app.has('conflict-dialog')).toBe(false);
    const root = app.store.getState().domain;
    expect(featuresAt(root, Y(1150)).find((f) => f.attributes.name === '新州')?.parentId).toBe('fixed');
    expect(featuresAt(root, Y(1500)).find((f) => f.id === 'fixed')).toBeUndefined();
    expect(featuresAt(root, Y(1500)).find((f) => f.attributes.name === '新州')).toMatchObject({ kind: 'leaf' });
  });
});
