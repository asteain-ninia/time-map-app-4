// 作業リストの式の境目を、実際の一覧・状態行・次の一手・記録から確かめる。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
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
  captured.stores.length = 0;
});

const EMPTY = '式が空です。空の式はすべての地物に一致するため、条件を入力してください。';
const INVALID = '式の構文が正しくありません。括弧の対応や記号を確認してください（例: 付近の領域[0-9]+$）。';
const NO_MATCH = 'この式に一致する地物がありません。式を変更してください。';

/** 1200年の母集団は a,b,c,d の4件。過去の名前・重複名と、過去/未来だけの2地物を含む。 */
function world(): DomainProject {
  const a = leafTile('a', -100, 0, 10, 10);
  const b = leafTile('b', -70, 0, 10, 10);
  const c = leafTile('c', -40, 0, 10, 10);
  const d = leafTile('d', -10, 0, 10, 10);
  const old = leafTile('old', 20, 0, 10, 10);
  const future = leafTile('future', 50, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [
        { year: 1000, features: [withName(a.feature, '島１')], vertices: a.vertices },
        { year: 1150, features: [withName(a.feature, '正式名A')], vertices: a.vertices },
      ]),
      history('b', [{ year: 1000, features: [withName(b.feature, '島２')], vertices: b.vertices }]),
      history('c', [{ year: 1000, features: [withName(c.feature, '別地')], vertices: c.vertices }]),
      history('d', [{ year: 1000, features: [withName(d.feature, '島２')], vertices: d.vertices }]),
      history('old', [{ year: 1000, end: 1100, features: [withName(old.feature, '島３')], vertices: old.vertices }]),
      history('future', [{ year: 1300, features: [withName(future.feature, '島４')], vertices: future.vertices }]),
    ],
  };
}

async function mount(project = world()): Promise<AppBench> {
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('list-shape-flat');
  return app;
}

async function enter(app: AppBench, id: string, value: string): Promise<void> {
  act(() => { fireEvent.change(screen.getByTestId(id), { target: { value } }); });
  await app.flush();
}
async function make(app: AppBench, expression: string): Promise<void> {
  await enter(app, 'bundle-expression', expression);
  await app.click('bundle-make');
}
const memberIds = (app: AppBench): string[] =>
  app.store.getState().ledger.bundle?.members.map(m => String(m.featureId)).sort() ?? [];
const rowIds = (): string[] => Array.from(document.querySelectorAll('[data-testid^="ledger-row-"]'))
  .map(e => e.getAttribute('data-testid')!.slice('ledger-row-'.length)).sort();
function refused(app: AppBench, message: string): void {
  expect(app.text('statusbar-result')).toContain(message);
  expect(app.text('option-bar-next-step')).toContain(message);
  expect(app.text('statusbar-result')).not.toContain('作業リストを作成しました');
}

const REJECTIONS = [
  ['', EMPTY], [' 　 ', EMPTY], ['[', INVALID], ['［', INVALID], ['^該当なし$', NO_MATCH], ['(?!)', NO_MATCH],
] as const;

describe('作業リストの式の境目（実App）', () => {
  it.each(REJECTIONS)('まだリストが無いとき: %j は理由を示して作らない', async (expression, message) => {
    const app = await mount();
    expect(rowIds()).toEqual(['a', 'b', 'c', 'd']);
    await app.click('feature-list-item-c');
    const before = app.store.getState();
    expect(before.ledger.bundle).toBeNull();
    await make(app, expression);
    const after = app.store.getState();
    refused(app, message);
    expect(after.ledger.bundle).toBeNull();
    expect(after.domain).toBe(before.domain);
    expect(after.projectDirty).toBe(before.projectDirty);
    expect(after.activeFeature).toBe(before.activeFeature);
    expect(app.has('bundle-position')).toBe(false);
    expect(app.text('unified-list-count')).toBe('4件');
    expect(rowIds()).toEqual(['a','b','c','d']);
  });

  it('前のリストがあるときも、空・不正・0件で上書きせず、通った式で断りと件数を更新する', async () => {
    const app = await mount();
    await make(app, '^島２$');
    expect(memberIds(app)).toEqual(['b','d']);
    expect(app.text('bundle-position')).toBe('1 / 2');
    expect(app.text('bundle-label')).toBe('^島２$');
    expect(app.text('statusbar-result')).toContain('2 件の作業リストを作成しました。');
    await app.click('bundle-next');
    const before = app.store.getState();
    expect(app.text('bundle-position')).toBe('2 / 2');
    for (const [expression, message] of REJECTIONS) {
      await make(app, expression);
      const after = app.store.getState();
      refused(app, message);
      expect(after.ledger.bundle).toBe(before.ledger.bundle);
      expect(after.activeFeature).toBe(before.activeFeature);
      expect(after.domain).toBe(before.domain);
      expect(after.projectDirty).toBe(before.projectDirty);
      expect(app.text('bundle-position')).toBe('2 / 2');
      expect(app.text('bundle-label')).toBe('^島２$');
    }
    await make(app, '.*');
    expect(memberIds(app)).toEqual(['a','b','c','d']);
    expect(app.text('bundle-label')).toBe('.*');
    expect(app.text('statusbar-result')).toContain('4 件の作業リストを作成しました。');
    for (const [, message] of REJECTIONS) expect(app.text('option-bar-next-step')).not.toContain(message);
    expect(app.text('bundle-position')).toMatch(/^[1-4] \/ 4$/);
    expect(app.text('unified-list-count')).toBe('4件');
    expect(rowIds()).toEqual(['a','b','c','d']);
  });

  it('明示的な全件一致は、隠した地物も含む現在年の4件だけを一度ずつ集める', async () => {
    const app = await mount();
    await app.click('ledger-eye-c');
    expect(screen.getByTestId('ledger-row-c').getAttribute('data-hidden')).toBe('true');
    await make(app, '(?:)');
    expect(memberIds(app)).toEqual(['a','b','c','d']);
    expect(app.text('statusbar-result')).toContain('4 件の作業リストを作成しました。');
    expect(app.text('unified-list-count')).toBe('4件');
    expect(app.text('ledger-footer')).toContain('編集済み 1 件');
    expect(app.has('ledger-done-a')).toBe(true);
    const pos = app.text('bundle-position');
    expect(pos).toMatch(/^[1-4] \/ 4$/);
    await app.click('bundle-only-unfinished');
    expect(rowIds()).toEqual(['b','c','d']);
    expect(app.text('unified-list-count')).toBe('3 / 4件');
    expect(screen.getByTestId('ledger-row-c').getAttribute('data-hidden')).toBe('true');
  });

  it('全角の式は過去の名前も拾い、同名2件を1件にまとめない', async () => {
    const app = await mount();
    await make(app, '島［０－９］＋＄');
    expect(memberIds(app)).toEqual(['a','b','d']);
    expect(app.text('statusbar-result')).toContain('3 件の作業リストを作成しました。');
    expect(app.text('bundle-position')).toMatch(/^[1-3] \/ 3$/);
    expect(app.has('ledger-done-a')).toBe(true);
    await app.click('bundle-only-unfinished');
    expect(rowIds()).toEqual(['b','d']);
    expect(app.text('unified-list-count')).toBe('2 / 3件');
  });

  it('母集団が0件なら、非空の全件一致も0件として理由を出す', async () => {
    const app = await mount(buildEmptyProject());
    expect(rowIds()).toEqual([]);
    const before = app.store.getState();
    await make(app, '.*');
    refused(app, NO_MATCH);
    expect(app.store.getState().ledger.bundle).toBeNull();
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().projectDirty).toBe(before.projectDirty);
    expect(app.text('unified-list-count')).toBe('0件');
    expect(app.has('bundle-position')).toBe(false);
  });
});
