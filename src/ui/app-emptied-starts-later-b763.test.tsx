// B763: 所属変更・結合・形を無くす確定で、国がより古いどの年にも存在しなくなるなら、確認は「再び存在します」でなく
// 「○年から始まります」と言う。実際の App で確認を読み、確定した記録と比べる。
//
//   npx vitest run src/ui/app-emptied-starts-later-b763.test.tsx

import { act, cleanup, screen, waitFor } from '@testing-library/react';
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

const OPERATED_AT = 1000;
const RETURNS_AT = 1200;

/**
 * 国 P の下位領域は、`since` 年からの州 a と、1200 年からの州 b。x は a の隣の最上位の面。`union` なら P は連合 U の下にある。
 */
async function opened(since: number, union = false): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const x = leafTile('x', 10, 0, 10, 10, undefined, [a]);
  const b = leafTile('b', 40, 0, 10, 10, 'P');
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [
      history('P', [{ year: since, features: [withName(aggregate('P', union ? 'U' : undefined), '国')], vertices: [] }]),
      ...(union ? [history('U', [{ year: since, features: [withName(aggregate('U'), '連合')], vertices: [] }])] : []),
      history('a', [{ year: since, features: [withName(a.feature, '州 a')], vertices: a.vertices }]),
      history('x', [{ year: since, features: [withName(x.feature, '面 x')], vertices: x.vertices }]),
      history('b', [{ year: RETURNS_AT, features: [withName(b.feature, '州 b')], vertices: b.vertices }]),
    ],
  });
  await app.moveTo(OPERATED_AT);
  await app.click('mode-view');
  if (union) await app.click('ledger-expand-U');
  await app.click('ledger-expand-P');
  return app;
}
const existsIn = (app: AppBench, years: readonly number[]): boolean[] =>
  years.map((year) => featureExistsAt(app.store.getState().domain, timePointYear(year), fid('P')));
/** `elements` のうち、国を名指しする文。 */
const linesAbout = (elements: Iterable<Element>): string[] =>
  Array.from(elements, (e) => e.textContent ?? '').filter((text) => /「国|「連合/.test(text));

interface Operation {
  /** 確認を開いて、国を名指しする文を返す。 */
  readonly open: (app: AppBench) => Promise<string[]>;
  readonly confirm: (app: AppBench) => Promise<void>;
}
const OPERATIONS: Readonly<Record<string, Operation>> = {
  所属変更: {
    open: async (app) => {
      await app.click('ledger-mark-a');
      await app.click('tool-edit.reparent');
      await app.click('reparent-confirm');
      await app.click('reparent-parent-none');
      await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
      return linesAbout(screen.getByTestId('reparent-preview').querySelectorAll('li'));
    },
    confirm: async (app) => {
      await app.click('reparent-options-confirm');
      await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
    },
  },
  結合: {
    open: async (app) => {
      await app.click('ledger-mark-a');
      await app.click('ledger-mark-x');
      await app.click('tool-edit.merge');
      await app.click('merge-confirm');
      await app.click('merge-parent-none');
      return linesAbout(screen.queryAllByTestId('merge-emptied-notice'));
    },
    confirm: async (app) => {
      await app.click('merge-options-confirm');
      await waitFor(() => expect(app.has('merge-options-dialog')).toBe(false));
    },
  },
  形を無くす確定: {
    open: async (app) => {
      await app.click('feature-list-item-a');
      await app.click('tool-edit.vertex');
      const vertexIds = leafTile('a', 0, 0, 10, 10).vertices.map((v) => v.id);
      act(() => app.store.getState().replaceVertexSelection(fid('a'), vertexIds));
      await app.flush();
      act(() => (document.activeElement as HTMLElement | null)?.blur());
      await app.key('Delete', { code: 'Delete' });
      return linesAbout(screen.getByTestId('vertex-delete-impact').querySelectorAll('li'));
    },
    confirm: (app) => app.click('vertex-delete-impact-confirm'),
  },
};

describe.each(Object.entries(OPERATIONS))('%s の確認で、下位領域を失う国の言い方（B763）', (_name, operation) => {
  it('より古いどの年にも存在しないなら、始まる年を 1 つの文で言う', async () => {
    const app = await opened(OPERATED_AT);
    expect(await operation.open(app)).toEqual([
      '集約地物「国」は下位領域がなくなるため、1000年からは存在しなくなり、1200年から始まります。',
    ]);
    await operation.confirm(app);
    expect(existsIn(app, [1000, 1199, 1200])).toEqual([false, false, true]);
  });

  it('一緒に始まる年が変わる連合も、同じ文にまとめる', async () => {
    const app = await opened(OPERATED_AT, true);
    expect(await operation.open(app)).toEqual([
      '集約地物「国・連合」は下位領域がなくなるため、1000年からは存在しなくなり、1200年から始まります。',
    ]);
  });

  it('より古い年に存在するなら、今までどおり、存在しなくなる年と再び存在する年を言う', async () => {
    const app = await opened(900);
    expect(await operation.open(app)).toEqual([
      '「国」は下位領域をすべて失うため、この年から存在しなくなります。',
      '存在しなくなる「国」は、1200年から再び存在します。',
    ]);
    await operation.confirm(app);
    expect(existsIn(app, [900, 1000, 1199, 1200])).toEqual([true, false, false, true]);
  });
});
