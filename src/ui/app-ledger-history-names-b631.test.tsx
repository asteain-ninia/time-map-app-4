// B631: 通史の一覧で、形の無い年の行も、記録から引いた名前で出し、名前で絞り込めるようにする（仮決定 74）。

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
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

async function mount(histories: DomainProject['histories'], year: number): Promise<AppBench> {
  // 名前欄への焦点移動が呼ぶ（jsdom には無い）。
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories,
  });
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}

const rows = (): string[] =>
  screen.queryAllByTestId(/^event-list-item-/).map((e) => e.textContent ?? '');

describe('B631: 通史の一覧の名前', () => {
  it('形の無い年の行にも地物の名前を出し、名前の絞り込みに残す', async () => {
    const a = leafTile('f-1-2', 0, 0, 10, 10);
    const named = withName(a.feature, 'エー国');
    const app = await mount(
      [
        history('f-1-2', [
          { year: 1000, features: [named], vertices: a.vertices },
          { year: 1200, features: [], vertices: [] },
          { year: 1400, features: [named], vertices: a.vertices },
        ]),
      ],
      1100,
    );
    await app.click('list-mode-history');
    expect(rows()).toHaveLength(3);
    for (const row of rows()) expect(row).toContain('エー国');
    act(() => {
      fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: 'エー国' } });
    });
    await app.flush();
    expect(rows()).toHaveLength(3);
  });

  it('名前がどの年にも無い地物は、id で出す', async () => {
    const a = leafTile('f-1-2', 0, 0, 10, 10);
    const app = await mount(
      [
        history('f-1-2', [
          { year: 1000, features: [withName(a.feature, '')], vertices: a.vertices },
          { year: 1200, features: [], vertices: [] },
        ]),
      ],
      1100,
    );
    await app.click('list-mode-history');
    for (const row of rows()) expect(row).toContain('f-1-2');
  });

  it('幅が足りずに省略される名前は、一覧の行でも右サイドバーの見出しでも、吹き出しで全部読める（B942）', async () => {
    const a = leafTile('f-1-2', 0, 0, 10, 10);
    const long = '東方辺境諸侯領連合王国及び北部高原自治都市同盟共同統治地域特別行政管区第七番区画';
    const app = await mount(
      [history('f-1-2', [{ year: 1000, end: 1200, features: [withName(a.feature, long)], vertices: a.vertices }])],
      1100,
    );
    await app.click('list-mode-history');
    const row = screen.getByTestId(/^event-list-item-/);
    expect(within(row).getByTitle(row.textContent!)).toHaveTextContent(long);
    fireEvent.click(row);
    await app.flush();
    expect(screen.getByTestId('property-title-name')).toHaveAttribute('title', long);
    // 終わった後の年（存在しない年）の見出しも同じ。
    await app.moveTo(1300);
    expect(screen.getByTestId('property-absent')).toBeInTheDocument();
    expect(screen.getByTestId('property-title-name')).toHaveAttribute('title', long);
  });
});
