// @vitest-environment jsdom
// B555・B655: 右サイドバーに未確定の変更がある地物が、元に戻す・やり直す・結合・所属変更で表示中の年に存在しなく
// なるときは、記録を変える前に確認を出す。［元の場所に戻る］なら、記録・入力・履歴・ツールの対象のどれも変わらない。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { withParentId } from '../domain/feature';
import type { FeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';

import { RESOLVED_STRINGS } from './conflict/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, featuresAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      harness.stores.push(store);
      return store;
    },
  };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const YEAR = 1150;
const DRAFT = '編集中';

async function mount(histories: DomainProject['histories']): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [...histories],
  });
  if (app.has('repair-dialog')) await app.click('repair-apply');
  await app.moveTo(YEAR);
  await app.click('mode-view');
  return app;
}

type Tile = ReturnType<typeof leafTile>;
const land = (tile: Tile, name: string, parent?: string) =>
  history(String(tile.feature.id), [{
    year: 1000,
    features: [withName(parent === undefined ? tile.feature : withParentId(tile.feature, fid(parent)), name)],
    vertices: tile.vertices,
  }]);
const group = (id: string, name: string) =>
  history(id, [{ year: 1000, features: [withName(aggregate(id), name)], vertices: [] }]);

const A = leafTile('a', 0, 0, 10, 10);
const B = leafTile('b', 10, 0, 10, 10, undefined, [A]);
const C = leafTile('c', 20, 0, 10, 10, undefined, [B]);

/** a と b が隣り合う。`later` が真なら、c が 1300 年に b の土地まで広がり、結合した国と重なる。 */
function mergeWorld(later: boolean): DomainProject['histories'] {
  const wide = leafTile('c', 12, 0, 18, 10);
  return [
    land(A, 'エー'),
    land(B, 'ビー'),
    history('c', [
      { year: 1000, features: [withName(C.feature, 'シー')], vertices: C.vertices },
      ...(later ? [{ year: 1300, features: [withName(wide.feature, 'シー')], vertices: wide.vertices }] : []),
    ]),
  ];
}

/** 国 p の下位領域は x だけ。`overlap` が真なら、q の東の端に y が重なっていて、x を q の下へ移すと重なりの解決で止まる。 */
function reparentWorld(overlap: boolean): DomainProject['histories'] {
  const q = leafTile('q', 0, 0, 40, 40);
  const x = leafTile('x', -10, 0, 10, 40, undefined, [q]);
  const y = leafTile('y', overlap ? 30 : 60, 0, 10, 40, undefined, [q]);
  return [group('p', 'ピー'), land(x, 'エックス', 'p'), land(q, 'キュー'), land(y, 'ワイ')];
}

const root = (app: AppBench) => app.store.getState().domain;
const present = (app: AppBench, id: FeatureId) => featureByIdAt(root(app), timePointYear(YEAR), id) !== undefined;
const asked = (app: AppBench) => app.has('draft-discard-confirm');
const nameField = () => screen.getByLabelText(PROPERTY_STRINGS.nameLabel);

async function draftOn(app: AppBench, id: FeatureId): Promise<void> {
  act(() => { app.store.getState().setActiveFeature(id); });
  await app.flush();
  act(() => { fireEvent.change(nameField(), { target: { value: DRAFT } }); });
  await app.flush();
}

/** 確認が 1 枚だけ出て、［元の場所に戻る］を選べる。選ぶと、記録・入力・履歴・選択が変わらない。 */
async function keepLeavesEverything(app: AppBench, owner: FeatureId, act_: () => Promise<void>): Promise<void> {
  const before = root(app);
  const undo = app.text('app-can-undo');
  const redo = app.text('app-can-redo');
  await act_();
  expect(asked(app)).toBe(true);
  expect(root(app)).toBe(before);
  expect(screen.getByTestId('draft-discard-confirm-cancel')).not.toBeDisabled();
  await app.click('draft-discard-confirm-cancel');
  expect(asked(app)).toBe(false);
  expect(root(app)).toBe(before);
  expect(app.text('app-can-undo')).toBe(undo);
  expect(app.text('app-can-redo')).toBe(redo);
  expect(app.store.getState().activeFeature).toBe(owner);
  expect(nameField()).toHaveValue(DRAFT);
}

async function dropCommitsOnce(app: AppBench, owner: FeatureId, act_: () => Promise<void>): Promise<void> {
  await act_();
  expect(asked(app)).toBe(true);
  await app.click('draft-discard-confirm-confirm');
  await waitFor(() => expect(present(app, owner)).toBe(false));
  expect(asked(app)).toBe(false);
}

const undo = (app: AppBench) => () => app.key('z', { ctrlKey: true });
const redo = (app: AppBench) => () => app.key('y', { ctrlKey: true });

describe('B555: 元に戻す・やり直すで、入力している地物が表示中の年に存在しなくなるとき', () => {
  it('追加を取り消す前に確認し、戻れば名前の入力を続けられる', async () => {
    const app = await mount([land(A, 'エー')]);
    await app.click('tool-add.area');
    for (const [lon, lat] of [[110, 5], [130, 5], [120, 25]] as const) await app.tap('add-input-layer', lon, lat);
    await app.click('add-complete');
    await app.click('add-save');
    const added = featuresAt(root(app), timePointYear(YEAR)).find((f) => f.id !== fid('a'))!.id;
    await app.click('tool-edit.select');
    await draftOn(app, added);
    await keepLeavesEverything(app, added, undo(app));
    await dropCommitsOnce(app, added, undo(app));
    expect(app.text('app-can-undo')).toBe('0');
    expect(app.text('app-can-redo')).toBe('1');
  });

  it('結合をやり直す前に確認する', async () => {
    const app = await mount(mergeWorld(false));
    await merge(app);
    await undo(app)();
    await app.click('tool-edit.select');
    await draftOn(app, fid('b'));
    await keepLeavesEverything(app, fid('b'), redo(app));
    await dropCommitsOnce(app, fid('b'), redo(app));
  });

  it('入力している地物が残る取り消しでは確認しない', async () => {
    const app = await mount(mergeWorld(false));
    act(() => { app.store.getState().setActiveFeature(fid('c')); });
    await app.flush();
    await app.key('k', { ctrlKey: true });
    expect(app.text('app-can-undo')).toBe('1');
    await draftOn(app, fid('a'));
    await undo(app)();
    expect(asked(app)).toBe(false);
    expect(app.text('app-can-undo')).toBe('0');
    expect(nameField()).toHaveValue(DRAFT);
  });
});

async function merge(app: AppBench): Promise<void> {
  act(() => { app.store.getState().setFeatureMarks([fid('a'), fid('b')]); });
  await app.flush();
  await app.click('tool-edit.merge');
  await confirmMerge(app);
}
async function confirmMerge(app: AppBench): Promise<void> {
  await app.click('merge-confirm');
  await app.click('merge-options-confirm');
}
async function resolve(app: AppBench): Promise<void> {
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
  const inputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')];
  for (const name of new Set(inputs.map((input) => input.name))) {
    act(() => { fireEvent.click(inputs.find((input) => input.name === name)!); });
  }
  await app.flush();
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
}

describe('B655: 結合で、入力している地物が表示中の年に存在しなくなるとき', () => {
  it('確定の前に確認し、戻れば対象を選んだまま結合をやり直せる', async () => {
    const app = await mount(mergeWorld(false));
    await draftOn(app, fid('b'));
    await keepLeavesEverything(app, fid('b'), () => merge(app));
    expect(app.has('merge-options-dialog')).toBe(false);
    expect(app.text('merge-target-count')).toBe('2');
    await dropCommitsOnce(app, fid('b'), () => confirmMerge(app));
    expect(app.text('app-can-undo')).toBe('1');
    expect(app.text('merge-target-count')).toBe('0');
    expect([...app.store.getState().ledger.marked]).toEqual([]);
  });

  it('重なりの解決を通っても、記録する前に確認し、戻れば対象を選んだ所へ戻る', async () => {
    const app = await mount(mergeWorld(true));
    await draftOn(app, fid('b'));
    await keepLeavesEverything(app, fid('b'), async () => { await merge(app); await resolve(app); });
    expect(app.text('statusbar-result')).toContain(RESOLVED_STRINGS.cancelledBackToTool);
    expect(app.text('merge-target-count')).toBe('2');
    await dropCommitsOnce(app, fid('b'), async () => { await confirmMerge(app); await resolve(app); });
    expect(app.text('app-can-undo')).toBe('1');
    expect(app.text('merge-target-count')).toBe('0');
  });
});

async function openReparent(app: AppBench): Promise<void> {
  act(() => { app.store.getState().setFeatureMarks([fid('x')]); });
  await app.flush();
  await app.click('tool-edit.reparent');
  await confirmReparent(app, true);
}
async function confirmReparent(app: AppBench, pick: boolean): Promise<void> {
  await app.click('reparent-confirm');
  if (pick) await app.click('reparent-parent-existing-pick-item-q');
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
}

describe('B655: 所属変更で、対象でない上位領域に入力があり、その上位領域が存在しなくなるとき', () => {
  it.each([false, true])('確定の前に確認し、戻れば行き先を選んだままやり直せる（重なりの解決 %s）', async (overlap) => {
    const app = await mount(reparentWorld(overlap));
    const finish = async () => { if (overlap) await resolve(app); };
    await draftOn(app, fid('p'));
    await keepLeavesEverything(app, fid('p'), async () => { await openReparent(app); await finish(); });
    expect([...app.store.getState().ledger.marked]).toEqual([fid('x')]);
    await dropCommitsOnce(app, fid('p'), async () => { await confirmReparent(app, false); await finish(); });
    expect(featureByIdAt(root(app), timePointYear(YEAR), fid('x'))?.parentId).toBe(fid('q'));
    expect(app.text('app-can-undo')).toBe('1');
    expect([...app.store.getState().ledger.marked]).toEqual([]);
  });
});
