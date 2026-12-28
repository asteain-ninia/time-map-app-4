import { act, cleanup, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import { leafTile, history } from '../domain/deletion/fixtures';
import { withAttributes } from '../domain/feature';
import { checkConsistency, type DomainProject } from '../domain/persistence';
import { CAL } from '../domain/persistence/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import type { SessionStore } from './state/store';
import type { ProcessSteps } from '../domain/consistency';
import type { StepRunnerOptions } from './shell/process-progress';
import { readProjectDrawing } from './shell/project-drawing';

const harness = vi.hoisted(() => ({ stores: [] as unknown[], queued: [] as (() => void)[], time: 0,
  close: null as null | (() => Promise<boolean>) }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});
// Only the clock and paint scheduler are simulated. The generator, pure ports,
// App's real Add + Conflict handlers, recordCommit and history are untouched.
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

describe('B4 App real add+conflict path', () => {
  it('exposes long stages without a partial root, records exactly one undo after applying overlap policies', async () => {
    const tile = leafTile('A', 0, 0, 20, 20);
    const original: DomainProject = { ...buildEmptyProject(), histories: [
      history('A', [{ year: 1000, features: [withAttributes(tile.feature, createBasicAttributes('A国',1000,3000))],
        vertices: tile.vertices }]),
    ] };
    const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, original,
      (bench) => { Object.assign(bench.api, { onCloseRequest: (run: () => Promise<boolean>) => {
        harness.close = run; return () => {}; } }); }, { waitForCommit: false });
    await app.moveTo(1200);
    await app.click('mode-view');
    const before = app.store.getState().domain;
    await app.click('tool-add.area');
    for (const [x,y] of [[-20,5],[40,5],[40,15],[-20,15]] as const) await app.tap('add-input-layer',x,y);
    await app.click('add-complete');
    expect(app.has('add-property-form')).toBe(true);
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい面' } });
    await app.click('add-save');
    expect(app.has('add-save-busy')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
    const stages = new Set<string>();
    for (let pass = 0; harness.queued.length > 0 && pass < 60; pass += 1) {
      if (app.has('add-save-busy')) stages.add(app.text('add-save-busy'));
      act(() => harness.queued.shift()!());
      await app.flush();
      expect(app.store.getState().domain).toBe(before);
    }
    expect(harness.queued).toHaveLength(0);
    expect(stages.size).toBeGreaterThan(1);
    expect(app.has('conflict-dialog')).toBe(true);
    expect(app.has('add-save-busy')).toBe(false);
    // 範囲6・止める3: 保存済みの文書でも、重なり画面で止まっている確定処理は終了確認の対象に
    // 含める。キャンセルしても閉じず、画面もそのまま残る。
    const askClose = async (): Promise<() => boolean | undefined> => {
      let result: boolean | undefined;
      act(() => { void harness.close!().then((v) => { result = v; }); });
      await app.flush();
      return () => result;
    };
    expect(readProjectDrawing(app.store)).not.toBeNull();
    const quitWhilePaused = await askClose();
    expect(app.has('unsaved-dialog')).toBe(true);
    expect(app.text('unsaved-body')).toContain('作成中の形');
    expect(app.text('unsaved-discard')).toContain('作成中の形を破棄して終了');
    await app.click('unsaved-cancel');
    expect(quitWhilePaused()).toBe(false);
    expect(app.has('conflict-dialog')).toBe(true);
    // 破棄を選べば閉じてよい（確認を経た明示の選択）。
    const quitDiscarding = await askClose();
    await app.click('unsaved-discard');
    expect(quitDiscarding()).toBe(true);
    act(() => fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!));
    await app.flush();
    await app.click('conflict-apply');
    expect(app.has('conflict-progress')).toBe(true);
    // 適用中（busy）も登録は消えず、終了要求で確認が出る。
    expect(readProjectDrawing(app.store)).not.toBeNull();
    const quitWhileBusy = await askClose();
    expect(app.has('unsaved-dialog')).toBe(true);
    await app.click('unsaved-cancel');
    expect(quitWhileBusy()).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    const resolutionStages = new Set<string>();
    for (let pass = 0; harness.queued.length > 0 && pass < 100; pass += 1) {
      if (app.has('conflict-progress')) resolutionStages.add(app.text('conflict-progress'));
      if (harness.queued.length > 0) expect(app.store.getState().domain).toBe(before);
      act(() => harness.queued.shift()!());
      await app.flush();
    }
    expect(harness.queued).toHaveLength(0);
    expect(resolutionStages.size).toBeGreaterThan(1);
    expect([...resolutionStages].some(s => s.includes('解消しています'))).toBe(true);
    expect(app.has('conflict-dialog')).toBe(false);
    // 完了後は登録が消え、選択が新しい地物へ移っても破棄の確認は出ない。状態行には解消を示す文が
    // 表示されたままになる（ツール側の述語は変えていない）。
    expect(readProjectDrawing(app.store)).toBeNull();
    expect(app.store.getState().activeFeature).not.toBeNull();
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.text('statusbar')).toContain('解消しました');
    expect(app.store.getState().domain).not.toBe(before);
    expect(checkConsistency(app.store.getState().domain, CAL).ok).toBe(true);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
  });
});
