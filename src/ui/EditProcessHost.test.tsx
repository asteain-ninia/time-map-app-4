// B490: 面と頂点の移動・頂点の削除における、最初の確定の計算。すぐ終わる計算では何も表示せず、長い計算では Esc で
// 中止できる。また、計算中はほかの操作を受け付けず、前提が変われば古い結果を渡さない。
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MSG_INTERNAL_ERROR, PROCESS_STATUS, REJECTION_KIND, createEditProposal, type ProcessResult, type ProcessSteps } from '../domain/consistency';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildSnapshot } from '../domain/editing';
import type { DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { EditProcessHost, type StartEditProcess } from './EditProcessHost';
import { buildEmptyProject } from './file-ops/save-context';
import { runProcessSteps } from './shell/process-progress';
import { readCalculatingEdit } from './shell/project-drawing';
import { StatusMessageStore } from './shell/status-message';
import { PROCESS_PROGRESS_STRINGS } from './shell/strings';
import { EDIT_MODE } from './state/session';
import { TIME_CHANGE_SOURCE, createSessionStore } from './state/store';

afterEach(cleanup);

function project(): DomainProject {
  const a = leafTile('A', 0, 0, 20, 20);
  return { ...buildEmptyProject(), histories: [history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }])] };
}

const RESULT: ProcessResult<DomainProject> = { status: PROCESS_STATUS.Rejected, kind: 'constraint-violation', message: '結果' };

/** `stepMs` かかる区切りを 4 つ持つ計算を、時計と描画の予約を手で進める形で走らせる。 */
function setup(stepMs: number, strict = false) {
  const store = createSessionStore<DomainProject>({ initialDomain: project(), calendar: getCalendar('gregorian') });
  const status = new StatusMessageStore();
  const startRef: { current: StartEditProcess | null } = { current: null };
  const queued: (() => void)[] = [];
  const finished = vi.fn();
  let time = 0;
  let ran = 0;
  function* steps(): ProcessSteps<ProcessResult<DomainProject>> {
    for (let i = 0; i < 4; i += 1) {
      yield { stage: 'detect', slice: { current: i + 1, total: 4 }, part: 'overlaps' };
      time += stepMs;
      ran += 1;
    }
    return RESULT;
  }
  const host = <EditProcessHost store={store} statusMessageStore={status} startRef={startRef} />;
  const view = render(<><button type="button" data-testid="elsewhere">外</button>{strict ? <StrictMode>{host}</StrictMode> : host}</>);
  const start = (onFinished = finished, begin?: () => never): void => act(() => startRef.current!(
    { startProcessWithProgress: begin ?? ((_proposal, request) => runProcessSteps(steps(), {
      ...request, now: () => time, schedule: (run) => { queued.push(run); }, onError: (e) => { throw e; },
    })) },
    createEditProposal(fid('A'), timePointYear(1000), buildSnapshot({ vertices: [], deletedFeatureId: fid('A') })),
    onFinished,
  ));
  const drain = (): void => { while (queued.length > 0) act(() => queued.shift()!()); };
  return { store, status, queued, finished, view, start, drain, ran: () => ran };
}

const text = (s: StatusMessageStore): string => s.get()?.text ?? '';

describe('EditProcessHost', () => {
  it('すぐ終わる計算は、始めた実行の中で結果を渡し、進みの表示も描画の予約もしない', () => {
    const t = setup(20);
    const seen: boolean[] = [];
    const observer = new MutationObserver(() => seen.push(true));
    observer.observe(document.body, { childList: true, subtree: true });
    t.start();
    expect(t.finished.mock.calls).toEqual([[RESULT]]);
    expect(t.queued).toEqual([]);
    expect(observer.takeRecords()).toEqual([]);
    expect(seen).toEqual([]);
    observer.disconnect();
    expect(t.status.get()).toBeNull();
  });

  it.each([false, true])('長い計算は進みを出し、終わったら結果を 1 度だけ渡して表示と入力の止めを片付ける（StrictMode: %s）', (strict) => {
    const t = setup(130, strict);
    t.start();
    expect(t.finished).not.toHaveBeenCalled();
    expect(screen.getByTestId('edit-process-progress').textContent).toContain(PROCESS_PROGRESS_STRINGS.overlaps);
    expect(readCalculatingEdit(t.store)).not.toBeNull();
    t.drain();
    expect(t.finished.mock.calls).toEqual([[RESULT]]);
    expect(screen.queryByTestId('edit-process')).toBeNull();
    expect(readCalculatingEdit(t.store)).toBeNull();
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true);
    expect(fireEvent.pointerDown(screen.getByTestId('elsewhere'))).toBe(true);
    expect(t.status.get()).toBeNull();
  });

  it.each(['Esc', 'キャンセル'])('%s で取りやめると、残りを計算せず、結果も渡さず、取りやめたと言う', (how) => {
    const t = setup(130);
    t.start();
    const ran = t.ran();
    if (how === 'Esc') fireEvent.keyDown(document.body, { key: 'Escape' });
    else fireEvent.click(screen.getByTestId('edit-process-cancel'));
    expect(t.finished.mock.calls).toEqual([[undefined]]);
    expect(text(t.status)).toBe(PROCESS_PROGRESS_STRINGS.cancelledEdit);
    expect(screen.queryByTestId('edit-process')).toBeNull();
    t.drain();
    expect(t.finished).toHaveBeenCalledTimes(1);
    expect(t.ran()).toBe(ran);
  });

  it('計算の間の打鍵と押下は、描画を待たずに止めて理由を言い、計算は続く', () => {
    const t = setup(130);
    const reached = vi.fn();
    window.addEventListener('keydown', reached);
    screen.getByTestId('elsewhere').addEventListener('click', reached);
    t.start();
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false);
    expect(text(t.status)).toBe(PROCESS_PROGRESS_STRINGS.busyEdit);
    t.status.clear();
    fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true });
    expect(t.status.get()).toBeNull();
    fireEvent.pointerDown(screen.getByTestId('elsewhere'));
    fireEvent.click(screen.getByTestId('elsewhere'));
    expect(text(t.status)).toBe(PROCESS_PROGRESS_STRINGS.busyEdit);
    expect(reached).not.toHaveBeenCalled();
    window.removeEventListener('keydown', reached);
    t.drain();
    expect(t.finished.mock.calls).toEqual([[RESULT]]);
    expect(t.status.get()).toBeNull();
  });

  it('計算の間に出た確認の画面は押せて、Esc もその画面へ届く。画面の外は断ったまま', () => {
    const t = setup(130);
    t.start();
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    const inside = dialog.appendChild(document.createElement('button'));
    document.body.appendChild(dialog);
    expect(fireEvent.pointerDown(inside)).toBe(true);
    expect(fireEvent.click(inside)).toBe(true);
    expect(fireEvent.keyDown(inside, { key: 'Escape' })).toBe(true);
    expect(t.finished).not.toHaveBeenCalled();
    expect(fireEvent.pointerDown(screen.getByTestId('elsewhere'))).toBe(false);
    dialog.remove();
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(false);
    expect(t.finished.mock.calls).toEqual([[undefined]]);
  });

  it('計算の間に出た確認の画面が閉じるまで、終わった計算の結果を渡さない', () => {
    vi.useFakeTimers();
    try {
      const t = setup(130);
      t.start();
      const dialog = document.createElement('div');
      dialog.setAttribute('aria-modal', 'true');
      document.body.appendChild(dialog);
      t.drain();
      act(() => { vi.advanceTimersByTime(1000); });
      expect(t.finished).not.toHaveBeenCalled();
      expect(readCalculatingEdit(t.store)).not.toBeNull();
      dialog.remove();
      act(() => { vi.advanceTimersByTime(1000); });
      expect(t.finished.mock.calls).toEqual([[RESULT]]);
      expect(readCalculatingEdit(t.store)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('計算の間の 2 本目は始めずに断り、1 本目の結果は届く', () => {
    const t = setup(130);
    t.start();
    const second = vi.fn();
    t.start(second);
    expect(second.mock.calls).toEqual([[undefined]]);
    expect(text(t.status)).toBe(PROCESS_PROGRESS_STRINGS.busyEdit);
    t.drain();
    expect(t.finished.mock.calls).toEqual([[RESULT]]);
    expect(second).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(document.body, { key: 'z' })).toBe(true);
  });

  it('計算を始められなかったら内部エラーの断りを渡し、状態が変わったとは言わず、次の計算は始められる', async () => {
    const t = setup(130);
    t.start(t.finished, () => { throw new Error('始めの例外'); });
    await act(async () => { await Promise.resolve(); });
    expect(t.finished.mock.calls).toEqual([
      [{ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.Internal, message: MSG_INTERNAL_ERROR, detail: '始めの例外' }],
    ]);
    expect(t.status.get()).toBeNull();
    t.start();
    t.drain();
    expect(t.finished).toHaveBeenLastCalledWith(RESULT);
  });

  it('［キャンセル］をマウスで押しても、焦点は操作の前の所から動かない', async () => {
    const t = setup(130);
    screen.getByTestId('elsewhere').focus();
    t.start();
    await userEvent.setup().click(screen.getByTestId('edit-process-cancel'));
    expect(t.finished.mock.calls).toEqual([[undefined]]);
    expect(document.activeElement).toBe(screen.getByTestId('elsewhere'));
  });

  it('計算中に同じ粒度・年の別オブジェクトを書き込んでも結果を捨てない', () => {
    const t = setup(130);
    t.store.getState().setCurrentTime(timePointYear(1000), TIME_CHANGE_SOURCE.NumericJump);
    const before = t.store.getState().currentTime;
    t.start();
    expect(t.finished).not.toHaveBeenCalled();
    act(() => t.store.getState().setCurrentTime(timePointYear(1000), TIME_CHANGE_SOURCE.NumericJump));
    expect(t.store.getState().currentTime).toEqual(before);
    expect(t.store.getState().currentTime).not.toBe(before);
    expect(t.finished).not.toHaveBeenCalled();
    expect(screen.getByTestId('edit-process-progress')).toBeInTheDocument();
    t.drain();
    expect(t.finished.mock.calls).toEqual([[RESULT]]);
    expect(screen.queryByTestId('edit-process')).toBeNull();
  });

  it('計算の間は年を動かさず、理由を言う。設定の補正で動いたら古い結果を渡さない', () => {
    const t = setup(130);
    t.store.getState().setCurrentTime(timePointYear(1000), TIME_CHANGE_SOURCE.NumericJump);
    t.start();
    act(() => t.store.getState().setCurrentTime(timePointYear(1200), TIME_CHANGE_SOURCE.NumericJump));
    expect(t.store.getState().currentTime.year).toBe(1000);
    expect(text(t.status)).toBe(PROCESS_PROGRESS_STRINGS.busyEdit);
    // 再生は年を送るたびに来るので、止めるだけで言わない。
    t.status.clear();
    act(() => t.store.getState().setCurrentTime(timePointYear(1001), TIME_CHANGE_SOURCE.Playback));
    expect(t.store.getState().currentTime.year).toBe(1000);
    expect(t.status.get()).toBeNull();
    act(() => t.store.setState({ currentTime: timePointYear(1200) }));
    expect(t.finished.mock.calls).toEqual([[undefined]]);
  });

  it.each([
    ['根の入れ替え', (s: ReturnType<typeof setup>['store']) => s.setState({ domain: project() })],
    ['読み込みの始まり', (s: ReturnType<typeof setup>['store']) => s.setState({ documentLoadActive: true })],
    ['鍵の切り替え', (s: ReturnType<typeof setup>['store']) => s.setState({ mode: EDIT_MODE.Edit })],
  ])('計算の間の%sでは、古い結果を渡さず、やり直すよう言う', async (_name, change) => {
    const t = setup(130);
    t.start();
    act(() => change(t.store));
    expect(t.finished.mock.calls).toEqual([[undefined]]);
    await act(async () => { await Promise.resolve(); });
    expect(text(t.status)).toBe(PROCESS_PROGRESS_STRINGS.staleEdit);
    t.drain();
    expect(t.finished).toHaveBeenCalledTimes(1);
  });

  it('読み込みで捨てたときは、反映で状態行が消えた後にもう一度言う', async () => {
    const t = setup(130);
    t.start();
    act(() => t.store.setState({ documentLoadActive: true }));
    await act(async () => { await Promise.resolve(); });
    act(() => {
      t.status.clear();
      t.store.setState((s) => ({ documentLoadActive: false, projectLoadNonce: s.projectLoadNonce + 1 }));
    });
    expect(text(t.status)).toBe(PROCESS_PROGRESS_STRINGS.staleEdit);
  });

  it('部品が外れたら計算をやめ、入力の止めを外す', () => {
    const t = setup(130);
    t.start();
    t.view.unmount();
    expect(t.finished.mock.calls).toEqual([[undefined]]);
    expect(fireEvent.keyDown(document.body, { key: 'z' })).toBe(true);
    t.drain();
    expect(t.finished).toHaveBeenCalledTimes(1);
  });
});
