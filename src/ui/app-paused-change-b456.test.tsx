// B456: 何も描いていない変更が重なりの画面で止まっているとき、終了の確認では「描きかけ」と
// 表示しない。

import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import { asRingId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { createHoleRing, createShape } from '../domain/ring';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({
  stores: [] as unknown[],
  close: null as null | (() => Promise<boolean>),
}));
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

const PAUSED = '重なりの解決待ちの変更';

/**
 * b は 1200 年で終わり、c は 1300 年から b の場所まで広がる（b の終わりを外すと重なる）。`bEnds` が
 * 偽なら、b は終わらず、1300 年の時点で初めから重なっている。
 */
function laterOverlapWorld(bEnds = true): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
  const c = leafTile('c', 20, 0, 10, 10, undefined, [b]);
  const wide = leafTile('c', 12, 0, 18, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 1000, ...(bEnds ? { end: 1200 } : {}), features: [b.feature], vertices: b.vertices }]),
      history('c', [
        { year: 1000, features: [c.feature], vertices: c.vertices },
        { year: 1300, features: [wide.feature], vertices: wide.vertices },
      ]),
    ],
  };
}

/** 穴の中に別の地物がある面（穴を消すと重なる）。 */
function filledHoleWorld(): DomainProject {
  const outer = leafTile('p', 0, 0, 30, 30);
  const inner = leafTile('q', 10, 10, 10, 10);
  if (outer.feature.kind !== 'leaf') throw new Error('末端地物のはず');
  const territory = outer.feature.shape.rings[0]!;
  const holed: Feature = {
    ...outer.feature,
    shape: createShape([
      territory,
      createHoleRing(asRingId('hole-p'), inner.vertices.map((v) => v.id), territory.id),
    ]),
  };
  return {
    ...buildEmptyProject(),
    histories: [
      history('p', [{ year: 1000, features: [holed], vertices: [...outer.vertices, ...inner.vertices] }]),
      history('q', [{ year: 1000, features: [inner.feature], vertices: inner.vertices }]),
    ],
  };
}

async function mountEditing(world: DomainProject, selected?: string): Promise<AppBench> {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    world,
    ({ api }) => {
      Object.assign(api, {
        onCloseRequest: (run: () => Promise<boolean>) => {
          captured.close = run;
          return () => {};
        },
      });
    },
  );
  if (app.has('repair-dialog')) await app.click('repair-apply'); // 重なりを残す。
  await app.moveTo(1150);
  await app.click('mode-view');
  if (selected !== undefined) {
    act(() => app.store.getState().setActiveFeature(fid(selected)));
    await app.flush();
  }
  return app;
}

/** 終了を頼み、出た確認の本文とボタンの字を返す。 */
async function askClose(app: AppBench): Promise<{ body: string; discard: string; result: () => boolean | undefined }> {
  expect(app.has('conflict-dialog')).toBe(true);
  let result: boolean | undefined;
  act(() => { void captured.close!().then((v) => { result = v; }); });
  await app.flush();
  expect(app.has('unsaved-dialog')).toBe(true);
  return { body: app.text('unsaved-body'), discard: app.text('unsaved-discard'), result: () => result };
}

describe('B456: 重なりの画面で止まっている変更と終了の確認', () => {
  it('「終わりを外す」で止まっているとき、描きかけと言わない。やめれば閉じず、破棄すれば閉じる', async () => {
    const app = await mountEditing(laterOverlapWorld(), 'b');
    await app.click('anchor-interval-end-anchor-b-0-clear');
    await app.click('save-button');
    const first = await askClose(app);
    expect(first.body).toContain(PAUSED);
    expect(first.body).not.toContain('作成中の形');
    expect(first.discard).not.toContain('作成中の形');
    await app.click('unsaved-cancel');
    expect(first.result()).toBe(false);
    expect(app.has('conflict-dialog')).toBe(true);
    const second = await askClose(app);
    await app.click('unsaved-discard');
    expect(second.result()).toBe(true);
  });

  it('分断線を描いている途中なら、描きかけと止まっている変更の両方を言う', async () => {
    const app = await mountEditing(laterOverlapWorld(), 'b');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 14, 11);
    await app.tap('knife-input-layer', 14, -1);
    await app.click('anchor-interval-end-anchor-b-0-clear');
    await app.click('save-button');
    const asked = await askClose(app);
    expect(asked.body).toContain('作成中の形');
    expect(asked.body).toContain(PAUSED);
  });

  it('結合で止まっているときも、描きかけと言わない', async () => {
    const app = await mountEditing(laterOverlapWorld(false));
    act(() => app.store.getState().setFeatureMarks([fid('a'), fid('b')]));
    await app.click('tool-edit.merge');
    await app.click('merge-confirm');
    await app.click('merge-options-confirm');
    const asked = await askClose(app);
    expect(asked.body).toContain(PAUSED);
    expect(asked.body).not.toContain('作成中の形');
  });

  it('穴を消して止まっているときも、描きかけと言わない', async () => {
    const app = await mountEditing(filledHoleWorld(), 'p');
    if (!app.has('ring-edit-submode')) await app.click('tool-edit.ring');
    await app.click('ring-edit-submode');
    await app.tap('ring-edit-input-layer', 2, 2);
    await app.tap('ring-edit-input-layer', 15, 15);
    await app.click('ring-delete-impact-confirm');
    const asked = await askClose(app);
    expect(asked.body).toContain(PAUSED);
    expect(asked.body).not.toContain('作成中の形');
  });
});
