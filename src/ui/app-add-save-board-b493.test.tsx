// B493: 追加の［保存］の進み具合が出ている間に出た「描きかけを捨てますか」が、保存が重なりで止まった後に
// 重なりの画面の裏へ残らないこと、記録が済んだ後にも残らないことを、実際の App と確定の手続きで
// 確認する。差し替えるのは時計と描画の予約だけ（`app-process-progress.test.tsx` と同じ）。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import type { ProcessSteps } from '../domain/consistency';
import { history, leafTile } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { StepRunnerOptions } from './shell/process-progress';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[], queued: [] as (() => void)[], time: 0 }));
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
  return { ...actual, runProcessSteps: <T,>(steps: ProcessSteps<T>, options: StepRunnerOptions<T>) =>
    actual.runProcessSteps(steps, { ...options, now: () => { harness.time += 130; return harness.time; },
      schedule: (run) => { harness.queued.push(run); } }) };
});

afterEach(() => {
  cleanup();
  harness.queued.length = 0;
  vi.restoreAllMocks();
});

/** 1000 年から在る面「A国」を 1 つ持つ書類を開き、1200 年で鍵を開ける。 */
async function mountWithA(): Promise<AppBench> {
  const tile = leafTile('A', 0, 0, 20, 20);
  const project: DomainProject = { ...buildEmptyProject(), histories: [
    history('A', [{ year: 1000, features: [withAttributes(tile.feature, createBasicAttributes('A国', 1000, 3000))],
      vertices: tile.vertices }]),
  ] };
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project, undefined, { waitForCommit: false });
  await app.moveTo(1200);
  await app.click('mode-view');
  return app;
}

/** A国に重なる面を描いて名前を打ち、［保存］を押す（進み具合が出た所で止まる）。 */
async function drawOverlapAndSave(app: AppBench): Promise<void> {
  await app.click('tool-add.area');
  for (const [x, y] of [[-20, 5], [40, 5], [40, 15], [-20, 15]] as const) await app.tap('add-input-layer', x, y);
  await app.click('add-complete');
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } });
  await app.click('add-save');
  expect(app.has('add-save-busy')).toBe(true);
}

/** 止めてある確定の手続きを最後まで進める。 */
async function drain(app: AppBench): Promise<void> {
  for (let pass = 0; harness.queued.length > 0 && pass < 200; pass += 1) {
    act(() => harness.queued.shift()!());
    await app.flush();
  }
  expect(harness.queued).toHaveLength(0);
}

/**
 * 止めてある確定の手続きを、**検査用のまとめ描き（`act`）の外で**最後まで進める。
 *
 * `act` の中では、確定のあとの構え直し（重なりで止まった局面 → 待機 → 作図）の途中の「待機」が必ず 1 度描かれる。
 * 実際の画面では、部品の後始末の中で出した状態の更新は次の描画へ回り、後から来た道具の構え直しと 1 回に
 * まとまるので、待機は描かれないことがある。待機を見て板を畳む作りの害は、この順でしか出ない。
 */
async function drainOutsideAct(): Promise<void> {
  const flag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
  const before = flag.IS_REACT_ACT_ENVIRONMENT;
  flag.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    for (let pass = 0; harness.queued.length > 0 && pass < 200; pass += 1) {
      harness.queued.shift()!();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(harness.queued).toHaveLength(0);
    // 描画の予約（マクロタスク）が片付くまで待つ。
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 5));
  } finally {
    flag.IS_REACT_ACT_ENVIRONMENT = before;
  }
}

async function chooseFirstPolicyAndApply(app: AppBench): Promise<void> {
  act(() => fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!));
  await app.flush();
  await app.click('conflict-apply');
}

describe('B493: 保存が重なりで止まったら、待っていた「描きかけを捨てますか」を畳む', () => {
  it.each([
    ['Esc', async (app: AppBench) => { await app.key('Escape'); }],
    ['道具の持ち替え', async (app: AppBench) => { await app.click('tool-edit.select'); }],
    ['年の移動', async (app: AppBench) => { await app.moveTo(1800); }],
    ['鍵', async (app: AppBench) => { await app.click('mode-view'); }],
  ] as const)('進み具合の間の %s で出た確認は、重なりの画面の裏に残らない', async (_label, ask) => {
    const app = await mountWithA();
    await drawOverlapAndSave(app);
    await ask(app);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(true);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    // 止まっている確定はそのまま（板を畳んでも、頼まれていた持ち替え・年の移動・鍵は行わない）。
    expect(app.store.getState().activeTool).toBe('add.area');
    expect(app.store.getState().currentTime.year).toBe(1200);
    expect(app.store.getState().mode).toBe('add');
  });

  it('記録が済んだ後にも確認は残らない（実際の画面の描き直しの順）', async () => {
    const app = await mountWithA();
    const before = app.store.getState().domain;
    await drawOverlapAndSave(app);
    await app.key('Escape');
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(true);
    await chooseFirstPolicyAndApply(app);
    await drainOutsideAct();
    await app.flush();
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
  });

  it('重ならない保存では今までどおり: 進み具合の間の Esc で確認が出て、［破棄する］で保存をやめられる', async () => {
    const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, buildEmptyProject(), undefined, { waitForCommit: false });
    await app.moveTo(1200);
    await app.click('mode-view');
    const before = app.store.getState().domain;
    await drawOverlapAndSave(app);
    await app.key('Escape');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-yes');
    await drain(app);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.has('add-property-form')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
  });
});
