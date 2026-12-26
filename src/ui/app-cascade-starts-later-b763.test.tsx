// B763: ただ 1 つの州の最初の年が無くなると、国は後の年から始まる。「○年で終了し、△年から再び存在する」とは言わない。
//
//   npx vitest run src/ui/app-cascade-starts-later-b763.test.tsx

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureExistsAt } from './live-lookup';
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

/** 国 P（1000 年から）の下位領域は州 a だけ。a は 1000 年と 1200 年に歴史の錨を持つ。 */
async function opened(): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: [
      history('P', [{ year: 1000, features: [withName(aggregate('P'), '国')], vertices: [] }]),
      history('a', [
        { year: 1000, features: [withName(a.feature, '州 a')], vertices: a.vertices },
        { year: 1200, features: [withName(a.feature, '新しい州 a')], vertices: a.vertices },
      ]),
    ],
  };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  await app.moveTo(1000);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  return app;
}
const existsAt = (app: AppBench, year: number): boolean =>
  featureExistsAt(app.store.getState().domain, timePointYear(year), fid('P'));

describe('下位領域の最初の年が無くなって、上位領域が後の年から始まる（B763）', () => {
  it('歴史の錨の削除の確認と結果の文', async () => {
    const app = await opened();
    await app.click('anchor-interval-delete-anchor-a-0');
    const lines = screen.queryByTestId('anchor-delete-impact-cascaded')?.querySelectorAll('li') ?? [];
    expect(Array.from(lines, (e) => e.textContent)).toEqual([
      '集約地物「国」は下位領域がなくなるため、1000年からは存在しなくなり、1200年から始まります',
    ]);
    await app.click('anchor-delete-impact-confirm');
    expect([existsAt(app, 1100), existsAt(app, 1200)]).toEqual([false, true]);
    expect(app.text('statusbar-result')).toContain('下位領域がなくなった「国」は、1000年からは存在しなくなり、1200年から始まります。');
    expect(app.text('statusbar-result')).not.toContain('終了');
  });

  it('開始年を後ろへ動かした保存の、確認と結果の文', async () => {
    const app = await opened();
    act(() => {
      fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-a-0-year'), { target: { value: '1100' } });
    });
    await app.click('save-button');
    expect(app.text('interval-save-impact-cascaded')).toContain(
      '集約地物「国」は下位領域がなくなるため、1000年からは存在しなくなり、1100年から始まります',
    );
    await app.click('interval-save-impact-confirm');
    expect([existsAt(app, 1050), existsAt(app, 1100)]).toEqual([false, true]);
    expect(app.text('statusbar-result')).toContain('下位領域がなくなった「国」は、1000年からは存在しなくなり、1100年から始まります。');
    expect(app.text('statusbar-result')).not.toContain('終了');
  });
});
