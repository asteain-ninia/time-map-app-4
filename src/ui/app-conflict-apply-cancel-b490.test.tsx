// B490: 重なりの解決の［適用］の計算が進んでいる間も、［キャンセル］と Esc で取りやめられる。残った計算を最後まで
// 実行しても、結果は記録に入らない。実際の App と確定の手続きで確認する（差し替えるのは時計と描画の予約だけ）。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import type { ProcessSteps } from '../domain/consistency';
import { history, leafTile } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { RESOLVED_STRINGS } from './conflict/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { pressRaw, runScheduled } from './fixtures-raw-input';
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

/** 1000 年から在る面「A国」（描く面と重なる）。 */
function project(): DomainProject {
  const a = leafTile('A', 0, 0, 20, 20);
  return { ...buildEmptyProject(), histories: [
    history('A', [{ year: 1000, features: [withAttributes(a.feature, createBasicAttributes('A国', 1000, 3000))],
      vertices: a.vertices }]),
  ] };
}

async function drain(app: AppBench): Promise<void> {
  for (let pass = 0; harness.queued.length > 0 && pass < 200; pass += 1) {
    act(() => harness.queued.shift()!());
    await app.flush();
  }
  expect(harness.queued).toHaveLength(0);
}

const phase = (): string | null => screen.queryByTestId('add-tool')?.getAttribute('data-phase') ?? null;
const vertexCount = (): string | null => screen.queryByTestId('add-vertex-count')?.textContent ?? null;
/** 面を描き、名前を入れて［保存］を押し、計算の途中で返す。`lon` が -20 ならA国に重なる。 */
async function saveArea(lon: number): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project(), undefined, { waitForCommit: false });
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('tool-add.area');
  for (const [x, y] of [[lon, 5], [lon + 60, 5], [lon + 60, 15], [lon, 15]] as const) await app.tap('add-input-layer', x, y);
  await app.click('add-complete');
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } });
  await app.click('add-save');
  return app;
}

/** A国に重なる面を保存し、重なりの解決の画面が出る所まで進める。 */
async function toConflictDialog(): Promise<AppBench> {
  const app = await saveArea(-20);
  await drain(app);
  expect(app.has('conflict-dialog')).toBe(true);
  return app;
}

const CLOSERS = [
  ['［キャンセル］', (app: AppBench) => app.click('conflict-cancel')],
  ['Esc', (app: AppBench) => app.key('Escape')],
] as const;

/** 優先する側を選んで［適用］を押し、計算を 1 区切りだけ進めた所で返す。 */
async function applyHalfway(app: AppBench): Promise<void> {
  act(() => fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!));
  await app.flush();
  await app.click('conflict-apply');
  expect(app.has('conflict-progress')).toBe(true);
  act(() => harness.queued.shift()!());
  await app.flush();
  expect(app.has('conflict-progress')).toBe(true);
}

describe('B490: ［適用］の計算が進んでいる間も取りやめられる', () => {
  it.each(CLOSERS)('%s: 点を打っている途中へ戻り、残りの計算が回っても記録も取り消しの枠も増えない', async (_label, close) => {
    const app = await toConflictDialog();
    const before = app.store.getState().domain;
    await applyHalfway(app);
    await close(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(phase()).toBe('drawing');
    expect(vertexCount()).toBe('4');
    expect(app.text('statusbar-result')).toContain(RESOLVED_STRINGS.cancelledBackToDrawing);

    await drain(app);
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe('0');
    expect(app.has('conflict-dialog')).toBe(false);
    expect(vertexCount()).toBe('4');
    expect(app.text('statusbar-result')).toContain(RESOLVED_STRINGS.cancelledBackToDrawing);
  });

  it('取りやめた直後に確定し直して適用すると、残っていた前の計算に影響されずに 1 手で記録される', async () => {
    const app = await toConflictDialog();
    const before = app.store.getState().domain;
    await applyHalfway(app);
    await app.click('conflict-cancel');
    await app.click('add-complete');
    await app.click('add-save');
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(true);
    act(() => fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!));
    await app.flush();
    await app.click('conflict-apply');
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(JSON.stringify(app.store.getState().domain.histories)).toContain('新しい面');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
  });
});

/** 結果が出た実行の直後、React が次の実行で描く前に入力が届く形（`fixtures-raw-input.ts`）。 */
describe('B490: 追加の［保存］の計算が終わった実行の直後に届いた入力', () => {
  it.each([
    ['Esc', { key: 'Escape', code: 'Escape' }],
    ['Ctrl+Z', { key: 'z', code: 'KeyZ', ctrlKey: true }],
  ])('重なりで止まった直後の %s は、描いた形を捨てず、記録も変えない', async (_label, init) => {
    const app = await saveArea(-20);
    const before = app.store.getState().domain;
    expect(harness.queued).toHaveLength(1);
    runScheduled(harness.queued);
    expect(app.has('conflict-dialog')).toBe(true);
    pressRaw(init);
    await app.flush();
    if (app.has('conflict-dialog')) await app.click('conflict-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect([phase(), vertexCount()]).toEqual(['drawing', '4']);
  });

  it('保存できた直後の Esc は、保存した面を捨てたと言わない', async () => {
    const app = await saveArea(60);
    const before = app.store.getState().domain;
    runScheduled(harness.queued);
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.has('add-property-form')).toBe(false);
    const said = app.text('statusbar-result');
    pressRaw({ key: 'Escape', code: 'Escape' });
    await app.flush();
    expect(app.text('statusbar-result')).toBe(said);
    expect(app.text('app-can-undo')).toBe('1');
  });
});
