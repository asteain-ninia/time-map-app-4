// 探索台本の再設定で、案内なしにツールを押し直してよい場合と、確認が必要な場合を実 App で区別する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes } from '../domain/attributes';
import type { ProcessSteps } from '../domain/consistency';
import { history, leafTile } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';
import type { StepRunnerOptions } from './shell/process-progress';

const harness = vi.hoisted(() => ({ stores: [] as unknown[], defer: false, queued: [] as (() => void)[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});
vi.mock('./shell/process-progress', async (importActual) => {
  const actual = await importActual<typeof import('./shell/process-progress')>();
  return { ...actual, runProcessSteps: <T,>(steps: ProcessSteps<T>, options: StepRunnerOptions<T>) => {
    if (!harness.defer) return actual.runProcessSteps(steps, options);
    let clock = 0;
    return actual.runProcessSteps(steps, { ...options,
      now: () => { clock += 130; return clock; },
      schedule: (run) => { harness.queued.push(run); },
    });
  } };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  harness.stores.length = 0;
  harness.defer = false;
  harness.queued.length = 0;
});

const phase = () => screen.queryByTestId('add-tool')?.getAttribute('data-phase');
const corners = [[-20, 5], [40, 5], [40, 15], [-20, 15]] as const;

async function start(project = buildEmptyProject()): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project, undefined, { waitForCommit: false });
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('tool-add.area');
  return app;
}

async function draw(app: AppBench, points = corners): Promise<void> {
  for (const [x, y] of points) await app.tap('add-input-layer', x, y);
  expect(app.text('add-vertex-count')).toBe(String(points.length));
}

describe('探索：面の道具を構え直すときの確認', () => {
  it('確定できる4点は、同じ道具の押し直しでも［続ける］で残り、［破棄する］で外れる', async () => {
    const app = await start();
    await draw(app);
    const before = app.store.getState().domain;
    await app.click('tool-add.area');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    expect(app.has('add-draft-discard-confirm-backdrop')).toBe(true);
    expect(screen.getByTestId('tool-add.area')).toHaveAttribute('aria-pressed', 'true');
    await app.click('add-draft-discard-no');
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.text('add-vertex-count')).toBe('4');

    await app.click('tool-add.area');
    await app.click('add-draft-discard-yes');
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(screen.getByTestId('tool-add.area')).toHaveAttribute('aria-pressed', 'false');
    await app.click('tool-add.area');
    expect(app.text('add-vertex-count')).toBe('0');
    await draw(app);
    expect(app.store.getState().domain).toBe(before);
  });

  it('普通に保存が済むと、確認なしで構え直せる。前の選択も確定結果も失わない', async () => {
    const app = await start();
    await draw(app);
    await app.click('add-complete');
    await app.click('add-save');
    await waitFor(() => expect(phase()).toBe('idle'));
    const after = app.store.getState().domain;
    expect(after.histories).toHaveLength(1);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    await app.click('tool-add.area');
    expect(screen.getByTestId('tool-add.area')).toHaveAttribute('aria-pressed', 'false');
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    await app.click('tool-add.area');
    expect(app.text('add-vertex-count')).toBe('0');
    expect(app.store.getState().domain).toBe(after);
  });

  it('保存の計算が区切られている間は前の選択が残る。非空の選択だけでは完了と読めない', async () => {
    const app = await start();
    await draw(app);
    await app.click('add-complete');
    await app.click('add-save');
    await waitFor(() => expect(phase()).toBe('idle'));
    const prior = app.store.getState().activeFeature;
    expect(prior).not.toBeNull();
    for (const [x, y] of [[50, 5], [70, 5], [70, 15], [50, 15]] as const) {
      await app.tap('add-input-layer', x, y);
    }
    await app.click('add-complete');
    harness.defer = true;
    const before = app.store.getState().domain;
    await app.click('add-save');
    expect(app.has('add-save-busy')).toBe(true);
    expect(phase()).toBe('propertyForm');
    expect(app.store.getState().activeFeature).toBe(prior);
    expect(app.store.getState().domain).toBe(before);

    for (let i = 0; harness.queued.length > 0 && i < 100; i += 1) {
      act(() => harness.queued.shift()!());
      await app.flush();
    }
    expect(harness.queued).toHaveLength(0);
    expect(phase()).toBe('idle');
    expect(app.store.getState().activeFeature).not.toBe(prior);
    expect(app.store.getState().domain.histories).toHaveLength(2);
  });

  it('重なりの解決を取りやめると描きかけへ戻る。構え直しは確認を答えるまで保留される', async () => {
    const tile = leafTile('A', 0, 0, 20, 20);
    const app = await start({ ...buildEmptyProject(), histories: [
      history('A', [{ year: 1000, features: [withAttributes(tile.feature, createBasicAttributes('A', 1000, 3000))], vertices: tile.vertices }]),
    ] });
    await draw(app);
    await app.click('add-complete');
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '未確定' } });
    await app.click('add-save');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    await app.click('conflict-cancel');
    expect(phase()).toBe('drawing');
    expect(app.text('add-vertex-count')).toBe('4');
    const before = app.store.getState().domain;
    await app.click('tool-add.area');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-no');
    expect(app.text('add-vertex-count')).toBe('4');
    await app.click('add-complete');
    expect(screen.getByTestId('add-name')).toHaveValue('未確定');
    await app.click('add-form-cancel');
    // キャンセルは操作そのものなので、追加の領域が確定されることはない。
    expect(app.store.getState().domain).toBe(before);
  });
});
