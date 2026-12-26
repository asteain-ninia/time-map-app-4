// B761: 上位領域の歴史の錨を削除する・開始年や終了年を動かすと、下位領域が最上位になる年ができる。そのことを、操作の前の
// 確認で言う（要件定義書 §4.7 原則 13）。App を丸ごと描いて画面の操作から確かめる。
//
//   npx vitest run src/ui/app-interval-promoted-children-b761.test.tsx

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

/** 国 P は 1000 年と 1200 年に歴史の錨を持つ。州 a は 1000 年から、州 b は 1100 年から P の下位領域。 */
function world(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 0, 20, 10, 10, 'P');
  return {
    ...buildEmptyProject(),
    histories: [
      history('P', [
        { year: 1000, features: [withName(aggregate('P'), '国')], vertices: [] },
        { year: 1200, features: [withName(aggregate('P'), '新しい国')], vertices: [] },
      ]),
      history('a', [{ year: 1000, features: [withName(a.feature, '州 a')], vertices: a.vertices }]),
      history('b', [{ year: 1100, features: [withName(b.feature, '州 b')], vertices: b.vertices }]),
    ],
  };
}

async function opened(selected: string, year: number): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world());
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid(selected)));
  await app.flush();
  return app;
}
const linesOf = (prefix: string): readonly (string | null)[] =>
  Array.from(screen.queryByTestId(`${prefix}-promoted`)?.querySelectorAll('li') ?? [], (e) => e.textContent);
const line = (name: string, range: string): string =>
  `下位領域 1 件（${name}）は、${range}、この地物の下位領域から外れて最上位になります`;
/** その年に存在する上位領域。最上位なら undefined。 */
const parentOf = (app: AppBench, id: string, year: number) => {
  const root = app.store.getState().domain;
  const at = timePointYear(year);
  const parentId = featureByIdAt(root, at, fid(id))?.parentId;
  return parentId !== undefined && featureExistsAt(root, at, parentId) ? parentId : undefined;
};

describe('上位領域の存続期間の編集で、下位領域が最上位になる年を先に言う（B761）', () => {
  it('歴史の錨の削除', async () => {
    const app = await opened('P', 1000);
    await app.click('anchor-interval-delete-anchor-P-0');
    expect(linesOf('anchor-delete-impact')).toEqual([line('州 a', '1000年から1200年まで'), line('州 b', '1100年から1200年まで')]);
    await app.click('anchor-delete-impact-confirm');
    expect([parentOf(app, 'a', 1050), parentOf(app, 'b', 1150), parentOf(app, 'a', 1200)]).toEqual([undefined, undefined, fid('P')]);
  });

  it('開始年を後ろへ動かす保存。やめれば何も確定しない', async () => {
    const app = await opened('P', 1000);
    const before = app.store.getState().domain;
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-P-0-year'), { target: { value: '1050' } });
    });
    await app.click('save-button');
    expect(linesOf('interval-save-impact')).toEqual([line('州 a', '1000年から1050年まで')]);
    await app.click('interval-save-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    await app.click('save-button');
    await app.click('interval-save-impact-confirm');
    expect([parentOf(app, 'a', 1020), parentOf(app, 'a', 1050)]).toEqual([undefined, fid('P')]);
  });

  it('終了年を書く保存', async () => {
    const app = await opened('P', 1200);
    act(() => { fireEvent.click(screen.getByTestId('anchor-interval-end-anchor-P-1-specify')); });
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-end-anchor-P-1-year'), { target: { value: '1500' } });
    });
    await app.click('save-button');
    expect(linesOf('interval-save-impact')).toEqual([
      '下位領域 2 件（州 a・州 b）は、1500年以降、この地物の下位領域から外れて最上位になります',
    ]);
    await app.click('interval-save-impact-confirm');
    expect([parentOf(app, 'a', 1400), parentOf(app, 'a', 1500), parentOf(app, 'b', 1500)]).toEqual([fid('P'), undefined, undefined]);
  });

  it('下位領域の所属が変わらない編集では言わない', async () => {
    const app = await opened('b', 1100);
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-b-0-year'), { target: { value: '1150' } });
    });
    await app.click('save-button');
    expect(app.has('interval-save-impact')).toBe(false);
  });
});
