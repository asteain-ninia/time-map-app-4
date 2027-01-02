// 「時間のかかる確定に進行表示を出し、二重に適用させない」共通の仕組みの検査
//（設計書 §C.2 の 25）。
//
// 実測で所属変更の確定は 2.8 秒、分割は 2.5〜3.1 秒かかる。押したあと画面が動かないので
// **もう一度押される** ―― そして 2 回目が本当に走る（確定は同期なので 1 回目の最中でも
// 押せる）。ここで固定するのは 2 つ: ①進行表示が **実際に出る**（1 コマ遅らせるので、
// 走らせる前に busy が真になる）②走っている間の 2 回目は走らない。

import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { defaultCommitScheduler, useDeferredCommit, type CommitScheduler } from './useDeferredCommit';

/** 遅らせを手で進める足場（本番の rAF＋setTimeout を検査から操れる形にする）。 */
function manualScheduler(): { schedule: CommitScheduler; flush: () => void } {
  const queue: (() => void)[] = [];
  return {
    schedule: (run) => queue.push(run),
    flush: () => {
      const pending = [...queue];
      queue.length = 0;
      for (const run of pending) run();
    },
  };
}

function Harness(props: {
  readonly schedule: CommitScheduler;
  readonly onRun: () => void;
}): JSX.Element {
  const deferred = useDeferredCommit({ schedule: props.schedule });
  return (
    <div>
      <span data-testid="busy">{deferred.busy ? 'yes' : 'no'}</span>
      <button type="button" data-testid="go" onClick={() => deferred.run(props.onRun)}>
        確定
      </button>
    </div>
  );
}

describe('useDeferredCommit — 進行表示と二重クリック防止（増分 7 の中身 9）', () => {
  it('押した時点で busy になり、仕事はまだ走っていない（進行表示が 1 コマ出る）', () => {
    const s = manualScheduler();
    const onRun = vi.fn();
    render(<Harness schedule={s.schedule} onRun={onRun} />);

    act(() => screen.getByTestId('go').click());
    expect(screen.getByTestId('busy').textContent).toBe('yes');
    // **ここが肝**: 同じ実行の中で走らせると、進行表示は 1 度も画面に出ない。
    expect(onRun).not.toHaveBeenCalled();

    act(() => s.flush());
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('busy').textContent).toBe('no');
  });

  it('実行中に押し直しても 2 回は実行されない（二重適用の防止）', () => {
    const s = manualScheduler();
    const onRun = vi.fn();
    render(<Harness schedule={s.schedule} onRun={onRun} />);

    act(() => {
      // 1 コミットの中に 2 発（マウスのダブルクリックはこう入る）。
      screen.getByTestId('go').click();
      screen.getByTestId('go').click();
    });
    act(() => s.flush());
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it('処理が終われば次の確定は通る（押せないままにならない）', () => {
    const s = manualScheduler();
    const onRun = vi.fn();
    render(<Harness schedule={s.schedule} onRun={onRun} />);

    act(() => screen.getByTestId('go').click());
    act(() => s.flush());
    act(() => screen.getByTestId('go').click());
    act(() => s.flush());
    expect(onRun).toHaveBeenCalledTimes(2);
  });

  it('処理が例外を投げても次の操作を受け付ける（例外で押せなくならない）', () => {
    const s = manualScheduler();
    const boom = (): void => {
      throw new Error('確定できません');
    };
    render(<Harness schedule={s.schedule} onRun={boom} />);

    act(() => screen.getByTestId('go').click());
    expect(() => act(() => s.flush())).toThrow('確定できません');
    // 例外の後でも busy は解除されている（`finally` で必ず解除する）。**例外を投げた実行は
    // 中断されるため、React の更新は次の `act` で反映する**（テスト上の都合であり、実際の動作では
    // 例外はその場で捕捉され、再描画は続く）。
    act(() => {
      /* 中断された更新を流す */
    });
    expect(screen.getByTestId('busy').textContent).toBe('no');
  });

  it('走っている間に部品が消えても、消えた木へ書き戻さない（教訓 5.2）', () => {
    const s = manualScheduler();
    const onRun = vi.fn();
    const view = render(<Harness schedule={s.schedule} onRun={onRun} />);

    act(() => screen.getByTestId('go').click());
    view.unmount();
    // 消えたあとに走らせても、React の警告なしに完了する。
    expect(() => act(() => s.flush())).not.toThrow();
    expect(onRun).toHaveBeenCalledTimes(1);
  });
});

describe('defaultCommitScheduler — 隠れたウィンドウでも終わる', () => {
  // 非表示のウィンドウの setTimeout は約 1 秒に 1 回に制限される。区切りごとに待つと、数秒の計算が
  // 何分にもなる（B535）。
  it('隠れている間は、タイマーも描画の合図も待たずに、別の実行で 1 回だけ進む', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
    try {
      const run = vi.fn();
      const ran = new Promise<void>((resolve) => { run.mockImplementation(resolve); });
      defaultCommitScheduler(run);
      expect(run).not.toHaveBeenCalled();
      await ran;
      expect(run).toHaveBeenCalledTimes(1);
      expect(timer).not.toHaveBeenCalled();
      expect(frame).not.toHaveBeenCalled();
    } finally {
      hidden.mockRestore();
      timer.mockRestore();
      frame.mockRestore();
    }
  });

  it('待っている間に隠れて requestAnimationFrame が来なくても時間切れで1回だけ進む', () => {
    vi.useFakeTimers();
    const original = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (() => 0) as typeof requestAnimationFrame;
    try {
      const run = vi.fn();
      defaultCommitScheduler(run);
      vi.advanceTimersByTime(99);
      expect(run).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(run).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.requestAnimationFrame = original;
      vi.useRealTimers();
    }
  });
});
