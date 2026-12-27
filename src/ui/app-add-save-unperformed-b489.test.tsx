// B489（B446 の残り）: 追加の［保存］の進み具合が出ている間に頼まれた操作を、保存が先に終わって行わなかったときに、
// 鍵・測量でも、保存が重なりの解決へ進んだときでも、一番下の行で言う。実際の App と確定の手続きで見る。
// 差し替えるのは時計と描画の予約だけ（`app-process-progress.test.tsx` と同じ）。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import type { ProcessSteps } from '../domain/consistency';
import { history, leafTile } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { ADD_STRINGS, type SaveNavigationKind } from './add/strings';
import { RESOLVED_STRINGS } from './conflict/strings';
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

/** 1000 年から在る面「A国」を 1 つ持つ書類。 */
function projectWithA(): DomainProject {
  const tile = leafTile('A', 0, 0, 20, 20);
  return { ...buildEmptyProject(), histories: [
    history('A', [{ year: 1000, features: [withAttributes(tile.feature, createBasicAttributes('A国', 1000, 3000))],
      vertices: tile.vertices }]),
  ] };
}

/** 書類を開き、1200 年で鍵を開ける。 */
async function mount(project: DomainProject): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project, undefined, { waitForCommit: false });
  await app.moveTo(1200);
  await app.click('mode-view');
  return app;
}

/** 面を描いて名前を打ち、［保存］を押す（進み具合が出た所で止まる）。A国があれば重なる形。 */
async function drawAndSave(app: AppBench): Promise<void> {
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

/** 進み具合の間に頼む操作。`again` は、保存の後に同じ操作を頼み直したら通ることの確かめ。 */
const REQUESTS: readonly {
  readonly label: string;
  readonly kind: SaveNavigationKind;
  readonly ask: (app: AppBench) => Promise<void>;
  readonly performed: (app: AppBench) => boolean;
}[] = [
  {
    label: '道具の持ち替え',
    kind: 'tool',
    ask: (app) => app.click('tool-edit.select'),
    performed: (app) => app.store.getState().activeTool === 'edit.select',
  },
  {
    label: '年の移動',
    kind: 'time',
    ask: (app) => app.moveTo(1800),
    performed: (app) => app.store.getState().currentTime.year === 1800,
  },
  {
    label: '鍵',
    kind: 'lock',
    ask: (app) => app.click('mode-view'),
    performed: (app) => app.store.getState().mode === 'view',
  },
  {
    label: '測量',
    kind: 'other',
    ask: (app) => app.click('survey-toggle'),
    performed: (app) => app.store.getState().survey.active,
  },
];

describe('B489: 保存の進み具合の間に頼まれた操作を行わなかったら、そう言う', () => {
  it.each(REQUESTS)('重ならない保存: $label は行わず、追加の結果の後ろで言う。頼み直せば通る', async (request) => {
    const app = await mount(buildEmptyProject());
    await drawAndSave(app);
    await request.ask(app);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await drain(app);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.store.getState().domain.histories).toHaveLength(1);
    expect(request.performed(app)).toBe(false);
    expect(app.text('statusbar-result')).toContain('地物の追加');
    expect(app.text('statusbar-result')).toContain(ADD_STRINGS.saveNavigationNotApplied(request.kind));
    await request.ask(app);
    expect(request.performed(app)).toBe(true);
  });

  it.each(REQUESTS)('重なりの解決へ進んで［適用］: $label は行わず、解消の文の後ろで言う', async (request) => {
    const app = await mount(projectWithA());
    await drawAndSave(app);
    await request.ask(app);
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(true);
    act(() => fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!));
    await app.flush();
    await app.click('conflict-apply');
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain.histories).toHaveLength(2);
    expect(request.performed(app)).toBe(false);
    expect(app.text('statusbar-result')).toContain('解消しました');
    expect(app.text('statusbar-result')).toContain(ADD_STRINGS.saveNavigationNotApplied(request.kind));
  });

  it.each(REQUESTS)('重なりの解決へ進んで［キャンセル］: $label は行わず、やめた文の後ろで言う', async (request) => {
    const app = await mount(projectWithA());
    await drawAndSave(app);
    await request.ask(app);
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(true);
    await app.click('conflict-cancel');
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain.histories).toHaveLength(1);
    expect(request.performed(app)).toBe(false);
    // キャンセルすると点を打っている途中へ戻る（B491）。その文の後ろで言う。
    expect(app.text('statusbar-result')).toContain(RESOLVED_STRINGS.cancelledBackToDrawing);
    expect(app.text('statusbar-result')).toContain(ADD_STRINGS.saveNavigationNotApplied(request.kind));
  });

  it('保存が終わる前に［続ける］と答えていたら、重なりの解決の後にも言わない', async () => {
    const app = await mount(projectWithA());
    await drawAndSave(app);
    await app.click('tool-edit.select');
    await app.click('add-draft-discard-no');
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(true);
    await app.click('conflict-cancel');
    expect(app.text('statusbar-result')).toBe(`${RESOLVED_STRINGS.cancelledBackToDrawing}×`);
  });

  it('進み具合の間の Esc は頼まれた操作ではないので、重なりの解決の後にも言わない', async () => {
    const app = await mount(projectWithA());
    await drawAndSave(app);
    await app.key('Escape');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await drain(app);
    expect(app.has('conflict-dialog')).toBe(true);
    await app.click('conflict-cancel');
    expect(app.text('statusbar-result')).toBe(`${RESOLVED_STRINGS.cancelledBackToDrawing}×`);
  });
});
