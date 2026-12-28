// B491: 重なりの解決の画面を［キャンセル］か Esc で閉じたら、点を打っている途中へ戻る（所有者の裁定 2026-12-23）。
// 描いた点は残り、点の追加・最後の点の取り消しができる。入力した名前・種別・選んだ上位領域は、もう一度確定して
// 名前の欄が開いたときに入れ直す。実際の App と確定の手続きで確認する（差し替えるのは時計と描画の予約だけ）。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import type { ProcessSteps } from '../domain/consistency';
import { history, leafTile } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { ADD_STRINGS } from './add/strings';
import { RESOLVED_STRINGS } from './conflict/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { StepRunnerOptions } from './shell/process-progress';
import { readProjectDrawing } from './shell/project-drawing';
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

/** 1000 年から在る面「A国」（描く面と重なる）と、離れた所の面「B国」（上位領域に選ぶ相手）。 */
function project(): DomainProject {
  const a = leafTile('A', 0, 0, 20, 20);
  const b = leafTile('B', 60, 40, 10, 10);
  return { ...buildEmptyProject(), histories: [
    history('A', [{ year: 1000, features: [withAttributes(a.feature, createBasicAttributes('A国', 1000, 3000))],
      vertices: a.vertices }]),
    history('B', [{ year: 1000, features: [withAttributes(b.feature, createBasicAttributes('B国', 1000, 3000))],
      vertices: b.vertices }]),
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
const field = (testId: string): string => (screen.getByTestId(testId) as HTMLInputElement | HTMLSelectElement).value;

/** A国に重なる面を描き、名前・種別・上位領域を入れて［保存］し、重なりの解決の画面が出る所まで進める。 */
async function toConflictDialog(during?: (app: AppBench) => Promise<void>): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project(), undefined, { waitForCommit: false });
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('tool-add.area');
  for (const [x, y] of [[-20, 5], [40, 5], [40, 15], [-20, 15]] as const) await app.tap('add-input-layer', x, y);
  await app.click('add-complete');
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } });
  fireEvent.change(screen.getByTestId('add-kind-label'), { target: { value: '州' } });
  act(() => {
    fireEvent.change(screen.getByTestId('add-parent'), { target: { value: 'B' } });
  });
  await app.click('add-save');
  if (during !== undefined) await during(app);
  await drain(app);
  expect(app.has('conflict-dialog')).toBe(true);
  return app;
}

const CLOSERS = [
  ['［キャンセル］', (app: AppBench) => app.click('conflict-cancel')],
  ['Esc', (app: AppBench) => app.key('Escape')],
] as const;

describe('B491: 重なりの解決の画面を閉じたら、点を打っている途中へ戻る', () => {
  it.each(CLOSERS)('%s: 描いた点が残り、記録も道具も変わらず、何が残ったかを言う', async (_label, close) => {
    const app = await toConflictDialog();
    const before = app.store.getState().domain;
    await close(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().activeTool).toBe('add.area');
    expect(phase()).toBe('drawing');
    expect(vertexCount()).toBe('4');
    expect(app.has('add-input-layer')).toBe(true);
    expect(app.has('add-property-form')).toBe(false);
    expect(app.text('statusbar-result')).toContain(RESOLVED_STRINGS.cancelledBackToDrawing);
    // 普通の描きかけとして、終了の確認にも数える。
    expect(readProjectDrawing(app.store)).not.toBeNull();
  });

  it.each(CLOSERS)('%s: 戻った後に最後の点を戻し、点を足して確定し直すと、前に打った名前・種別・上位領域が入っている', async (_label, close) => {
    const app = await toConflictDialog();
    const before = app.store.getState().domain;
    await close(app);
    // Ctrl+Z は最後の点を戻す（記録の取り消しにはならない）。
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(vertexCount()).toBe('3');
    expect(app.store.getState().domain).toBe(before);
    await app.tap('add-input-layer', -20, 12);
    expect(vertexCount()).toBe('4');
    await app.click('add-complete');
    expect(app.has('add-property-form')).toBe(true);
    expect(field('add-name')).toBe('新しい面');
    expect(field('add-kind-label')).toBe('州');
    expect(field('add-parent')).toBe('B');
  });

  it('戻った後は普通の描きかけ: 道具を持ち替えようとすると「捨てますか」を聞き、［続ける］で点が残る', async () => {
    const app = await toConflictDialog();
    await app.click('conflict-cancel');
    await app.click('tool-edit.select');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-no');
    expect(app.store.getState().activeTool).toBe('add.area');
    expect(vertexCount()).toBe('4');
  });

  it('戻った後に描きかけを捨てて別の図形を描いたら、前の名前・種別は入れない', async () => {
    const app = await toConflictDialog();
    await app.click('conflict-cancel');
    await app.key('Escape');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-yes');
    expect(vertexCount() ?? '0').toBe('0');
    for (const [x, y] of [[60, -40], [80, -40], [80, -20]] as const) await app.tap('add-input-layer', x, y);
    await app.click('add-complete');
    expect(field('add-name')).toBe('');
    expect(field('add-kind-label')).toBe('');
  });

  it('Esc を押しっぱなしにして閉じても、戻った描きかけは捨てない（繰り返しの Esc は道具が受けない）', async () => {
    const app = await toConflictDialog();
    await app.key('Escape');
    expect(app.has('conflict-dialog')).toBe(false);
    for (let i = 0; i < 3; i += 1) await app.key('Escape', { repeat: true });
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(vertexCount()).toBe('4');
    // 離して押し直した Esc は今までどおり 1 度聞く。
    await app.key('Escape');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    expect(vertexCount()).toBe('4');
  });

  it('戻った後に点を全部戻して別の所に描いたら、前の名前・種別は入れない', async () => {
    const app = await toConflictDialog();
    await app.click('conflict-cancel');
    for (let i = 0; i < 4; i += 1) await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(vertexCount() ?? '0').toBe('0');
    for (const [x, y] of [[60, -40], [80, -40], [80, -20]] as const) await app.tap('add-input-layer', x, y);
    await app.click('add-complete');
    expect(field('add-name')).toBe('');
    expect(field('add-kind-label')).toBe('');
  });

  it('戻ってそのまま確定し直して保存すると、同じ重なりの解決の画面がまた出て、適用すれば 1 手で記録される', async () => {
    const app = await toConflictDialog();
    const before = app.store.getState().domain;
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
    const after = app.store.getState().domain;
    // 新しい面の記録が入る（B国を上位領域に選んだので、B国の直轄領の記録も一緒に増える）。
    expect(after.histories.length).toBeGreaterThan(before.histories.length);
    expect(JSON.stringify(before.histories)).not.toContain('新しい面');
    expect(JSON.stringify(after.histories)).toContain('新しい面');
    // 取り消しの枠は 1 つだけ: Ctrl+Z 1 回で保存の前へ戻る。
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
  });

  it('保存の進み具合の間に頼まれた操作があったら、戻った文の後ろで行わなかったと言う（B489 と同じ）', async () => {
    const app = await toConflictDialog((bench) => bench.click('tool-edit.select'));
    // 確認は重なりで止まった時点で畳まれている（B493）。
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    await app.click('conflict-cancel');
    expect(app.store.getState().activeTool).toBe('add.area');
    expect(vertexCount()).toBe('4');
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    const status = app.text('statusbar-result');
    expect(status).toContain(RESOLVED_STRINGS.cancelledBackToDrawing);
    expect(status).toContain(ADD_STRINGS.saveNavigationNotApplied('tool'));
  });
});
