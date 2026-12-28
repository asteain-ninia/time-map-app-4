// 地物一覧が、前の描画で組み立てた行を持ち続けないこと（B791）。
//
// 依存の違う `useCallback` が同じ部品の中に並ぶと、作り直す時がずれるたびに、新しい描画の関数が
// 1 つ前の描画の関数を、その関数がさらに前の描画の関数を持つ形でつながり、行の配列が描画のたびに残る。
// 画面の見た目には出ないので、ごみ集めの後に残っている行の配列の数で確かめる。

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { act, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const builtRows: WeakRef<object>[] = [];
vi.mock('./ledger', async (importActual) => {
  const actual = await importActual<typeof import('./ledger')>();
  return {
    ...actual,
    buildLedgerRows: (...args: Parameters<typeof actual.buildLedgerRows>) => {
      const built = actual.buildLedgerRows(...args);
      builtRows.push(new WeakRef(built.rows));
      return built;
    },
  };
});

import type { DomainRoot } from '../consistency-context';
import { EDIT_MODE } from '../state/session';
import { createSessionStore } from '../state/store';
import { FeatureLedger } from './FeatureLedger';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const EMPTY: DomainRoot = {
  histories: [],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
};

async function collectGarbage(): Promise<void> {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
  }
}

it('鍵の切り替えと行の組み直しを繰り返しても、前の行の配列が残らない', async () => {
  const store = createSessionStore<DomainRoot>({ initialDomain: EMPTY });
  const getRoot = (): DomainRoot => store.getState().domain;
  const getTime = () => store.getState().currentTime;
  render(<FeatureLedger<DomainRoot> store={store} getRoot={getRoot} getTime={getTime} />);

  const rounds = 30;
  for (let i = 0; i < rounds; i += 1) {
    act(() => store.getState().setMode(i % 2 === 0 ? EDIT_MODE.Edit : EDIT_MODE.View));
    act(() => store.getState().setLedgerQuery(`語${String(i)}`));
  }
  await collectGarbage();

  expect(builtRows.length).toBeGreaterThanOrEqual(rounds);
  const alive = builtRows.filter((ref) => ref.deref() !== undefined).length;
  // 今の描画・React が控えに持つ 1 つ前の描画・最初の描画の分だけは残ってよい。
  expect(alive).toBeLessThanOrEqual(5);
});
