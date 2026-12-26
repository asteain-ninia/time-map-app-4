// B765: 右サイドバーの［保存］で存続期間を変えると、国などの上位領域が一部の年に存在しなくなるとき、確定の前に、
// ［○年で終了する］・歴史の錨の削除と同じ文で言う（要件定義書 §4.7 原則 13）。1 回の［保存］で確認は 1 枚だけ。
//
//   npx vitest run src/ui/app-interval-save-cascaded-b765.test.tsx

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, featureExistsAt } from './live-lookup';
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
type Period = readonly [start: number, end: number | undefined, parent?: string];
let column = 0;
const leaf = (id: string, name: string, ...periods: readonly Period[]): History => {
  const x = (column++ % 10) * 12;
  return history(id, periods.map(([year, end, parent]) => {
    const tile = leafTile(id, x, 0, 10, 10, parent);
    return { year, ...(end === undefined ? {} : { end }), features: [withName(tile.feature, name)], vertices: tile.vertices };
  }));
};
const group = (id: string, name: string, ...periods: readonly Period[]): History =>
  history(id, periods.map(([year, end, parent]) => ({
    year, ...(end === undefined ? {} : { end }), features: [withName(aggregate(id, parent), name)], vertices: [],
  })));

async function opened(selected: string, year: number, histories: readonly History[]): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [...histories],
  });
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid(selected)));
  await app.flush();
  return app;
}
const rootOf = (app: AppBench): DomainProject => app.store.getState().domain;
const existsIn = (app: AppBench, id: string, years: readonly number[]): boolean[] =>
  years.map((year) => featureExistsAt(rootOf(app), timePointYear(year), fid(id)));
const linesOf = (testId: string): (string | null)[] =>
  Array.from(screen.queryByTestId(testId)?.querySelectorAll('li') ?? [], (e) => e.textContent);
const yearField = (anchor: string, edge: 'start' | 'end'): HTMLInputElement =>
  screen.getByTestId<HTMLInputElement>(`anchor-interval-${edge}-anchor-${anchor}-year`);
async function enterYear(app: AppBench, anchor: string, edge: 'start' | 'end', year: number): Promise<void> {
  if (edge === 'end' && yearField(anchor, edge).disabled) await app.click(`anchor-interval-end-anchor-${anchor}-specify`);
  act(() => {
    fireEvent.change(yearField(anchor, edge), { target: { value: String(year) } });
  });
  await app.flush();
}
const SAVE = 'interval-save-impact';
const UNEND = 'anchor-unend-impact';

describe('存続期間の［保存］で、上位領域が一部の年に存在しなくなる（B765）', () => {
  it('終了年を縮めると、国と連合が終了する年と再び存在する年を言う。［キャンセル］なら記録も入力も残る', async () => {
    const app = await opened('a', 1000, [
      group('U', '連合', [1000, undefined]),
      group('N', '国', [1000, undefined, 'U']),
      leaf('a', '州 a', [1000, undefined, 'N']),
      leaf('b', '州 b', [1400, undefined, 'N']),
    ]);
    const before = rootOf(app);
    await enterYear(app, 'a-0', 'end', 1100);
    await app.click('save-button');
    expect(linesOf(SAVE)).toEqual([
      '集約地物「国」は下位領域がなくなるため、1100年で終了します',
      '同時に終了する集約地物「国」は、1400年から再び存在します',
      '集約地物「連合」は下位領域がなくなるため、1100年で終了します',
      '同時に終了する集約地物「連合」は、1400年から再び存在します',
    ]);
    await app.click(`${SAVE}-cancel`);
    expect(rootOf(app)).toBe(before);
    expect(yearField('a-0', 'end').value).toBe('1100');

    await app.click('save-button');
    await app.click(`${SAVE}-confirm`);
    expect(app.has(SAVE)).toBe(false);
    for (const id of ['N', 'U']) expect(existsIn(app, id, [1000, 1100, 1399, 1400])).toEqual([true, false, false, true]);
    expect(app.text('app-can-undo')).toBe('1');
  });

  it('下位領域が最上位になることと一緒に、1 枚の確認で言う', async () => {
    const app = await opened('N', 1000, [
      group('U', '連合', [1000, undefined]),
      group('N', '国', [1000, undefined, 'U']),
      leaf('a', '州 a', [1000, undefined, 'N']),
    ]);
    await enterYear(app, 'N-0', 'end', 1100);
    await app.click('save-button');
    expect(linesOf(SAVE)).toEqual([
      '下位領域 1 件（州 a）は、1100年以降、この地物の下位領域から外れて最上位になります',
      '集約地物「連合」は下位領域がなくなるため、1100年で終了します',
    ]);
    await app.click(`${SAVE}-confirm`);
    expect([app.has(SAVE), app.has(UNEND)]).toEqual([false, false]);
    expect(existsIn(app, 'U', [1099, 1100])).toEqual([true, false]);
  });

  it('兄弟が居て国が存在し続けるなら、確認を出さずに保存する', async () => {
    const app = await opened('a', 1000, [
      group('N', '国', [1000, undefined]),
      leaf('a', '州 a', [1000, undefined, 'N']),
      leaf('b', '州 b', [1000, undefined, 'N']),
    ]);
    await enterYear(app, 'a-0', 'end', 1100);
    await app.click('save-button');
    expect(app.has(SAVE)).toBe(false);
    expect(existsIn(app, 'a', [1099, 1100])).toEqual([true, false]);
    expect(existsIn(app, 'N', [1100])).toEqual([true]);
  });

  it('終了年を外す確認も要るときは、その確認に加えて 1 枚で言う', async () => {
    const app = await opened('a', 1200, [
      group('N', '国', [1000, 1400]),
      leaf('a', '州 a', [1000, 1500, 'N']),
    ]);
    const before = rootOf(app);
    await enterYear(app, 'a-0', 'start', 1100);
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('save-button');
    expect([app.has(UNEND), app.has(SAVE)]).toEqual([true, false]);
    expect(linesOf(`${UNEND}-unend-parent`)).toHaveLength(1);
    expect(linesOf(`${UNEND}-cascaded`)).toEqual([
      '集約地物「国」は下位領域がなくなるため、1000年からは存在しなくなり、1100年から始まります',
    ]);
    await app.click(`${UNEND}-cancel`);
    expect(rootOf(app)).toBe(before);
    expect(yearField('a-0', 'start').value).toBe('1100');

    await app.click('save-button');
    await app.click(`${UNEND}-confirm`);
    expect([app.has(UNEND), app.has(SAVE)]).toEqual([false, false]);
    expect(existsIn(app, 'a', [1099, 1100, 1600])).toEqual([false, true, true]);
    expect(existsIn(app, 'N', [1099, 1100, 1400])).toEqual([false, true, false]);
    expect(app.text('app-can-undo')).toBe('1');
  });

  it('開始年を元の終了年より新しくして終了年を外すと、保存した後に存在する年だけを言う', async () => {
    const app = await opened('a', 1100, [
      group('N', '国', [1000, 1200], [1400, undefined]),
      leaf('a', '州 a', [1000, 1200, 'N']),
      leaf('b', '州 b', [1400, undefined, 'N']),
    ]);
    await enterYear(app, 'a-0', 'start', 1300);
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('save-button');
    expect(linesOf(`${UNEND}-unend-parent`)).toEqual([
      '上位領域「国」は1300年から1400年まで存在しないため、この期間中は最上位として扱われます',
    ]);
    await app.click(`${UNEND}-confirm`);
    expect(existsIn(app, 'a', [1100, 1299, 1300, 1400])).toEqual([false, false, true, true]);
    expect(existsIn(app, 'N', [1100, 1300, 1400])).toEqual([false, false, true]);
  });

  it('下位領域が戻らない期間も、保存した後に存在する年だけを言う', async () => {
    const app = await opened('N', 1100, [
      group('N', '国', [1000, undefined]),
      leaf('a', '州 a', [1000, 1200, 'N'], [1200, undefined]),
      leaf('b', '州 b', [1000, undefined, 'N']),
    ]);
    await enterYear(app, 'N-0', 'end', 1200);
    await app.click('save-button');
    await app.click(`${SAVE}-confirm`);
    await enterYear(app, 'N-0', 'start', 1300);
    await app.click('anchor-interval-end-anchor-N-0-clear');
    await app.click('save-button');
    expect(linesOf(`${UNEND}-unend-children`)).toEqual([
      '下位領域「州 a」は1300年以降、最上位にあるため、この地物の配下には戻りません',
    ]);
  });

  it('延ばした期間の所属を選ぶ確認では、選んだ所属の結果を言い、選んだとおりに確定する', async () => {
    const app = await opened('a', 1200, [
      group('N', '国', [1000, undefined]),
      group('M', '隣国', [1000, undefined]),
      leaf('a', '州 a', [1000, 1500, 'N'], [2000, undefined, 'M']),
      leaf('b', '州 b', [1700, undefined, 'N']),
      leaf('c', '州 c', [1000, undefined, 'M']),
    ]);
    await enterYear(app, 'a-0', 'start', 1100);
    await app.click('anchor-interval-end-anchor-a-0-clear');
    await app.click('save-button');
    const line = '集約地物「国」は下位領域がなくなるため、1000年からは存在しなくなり、1100年から始まります';
    expect(linesOf(`${UNEND}-cascaded`)).toEqual([line]);
    await app.click(`${UNEND}-choice-later`);
    expect(linesOf(`${UNEND}-cascaded`)).toEqual([line]);
    await app.click(`${UNEND}-confirm`);
    expect([app.has(UNEND), app.has(SAVE)]).toEqual([false, false]);
    expect(featureByIdAt(rootOf(app), timePointYear(1600), fid('a'))?.parentId).toBe(fid('M'));
    expect(existsIn(app, 'N', [1099, 1100, 1600, 1700])).toEqual([false, true, false, true]);
  });
});
