// B118: 分ける・穴あけ・輪郭の下書きを持ったまま、同じ年の別の地物を一覧で選んだとき。
//
// 実機の 3 道具の通し検査は `e2e/b117-b118-leftovers.spec.ts`。ここは見張りの分かれ道を見る。

import { act, render } from '@testing-library/react';
import { useEffect } from 'react';
import { useStore } from 'zustand';
import { describe, expect, it, vi } from 'vitest';

import { asFeatureId, type FeatureId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import { EDIT_MODE } from '../state/session';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';

import { DISCARD_REASON } from './DraftDiscardConfirm';
import { TOOL_ID } from './tools';
import { DRAFT_LOSS_CAUSE } from './useDraftTimeGate';
import { useDraftSwitchGuard, type DraftSwitchGuard } from './useDraftSwitchGuard';

const A = asFeatureId('A');
const B = asFeatureId('B');

function makeStore() {
  return createSessionStore<{ readonly tag: string }>({
    initialDomain: { tag: 'd0' },
    existence: { featureExistsAt: () => true, vertexExistsAt: () => true },
    initial: { mode: EDIT_MODE.Edit, activeTool: TOOL_ID.EditRing, activeFeature: A },
  });
}

type TestStore = ReturnType<typeof makeStore>;

interface Draft {
  readonly committable: boolean;
  readonly count: number;
  /** 素性を入れている局面（点数は 0 だが、年を動かすときは聞く）。 */
  readonly asksOnTimeMove?: boolean;
  readonly describe?: string;
}

function setup(initial: Draft) {
  const store: TestStore = makeStore();
  const calls = {
    discardForTime: vi.fn(),
    discardPoints: vi.fn(),
    discarded: vi.fn(),
    focus: vi.fn(),
    held: vi.fn(),
    disarm: vi.fn(),
    lost: vi.fn(),
  };
  let guard: DraftSwitchGuard | null = null;
  function Harness(props: Draft): null {
    guard = useDraftSwitchGuard({
      store,
      toolId: TOOL_ID.EditRing,
      asksOnToolSwitch: props.committable,
      asksOnTimeMove: props.asksOnTimeMove,
      vertexCount: props.count,
      describeDraft: props.describe === undefined ? undefined : () => props.describe!,
      onArm: () => {},
      onDisarm: calls.disarm,
      onDiscardPoints: calls.discardPoints,
      onDiscardForTimeMove: calls.discardForTime,
      onDraftDiscarded: calls.discarded,
      onDraftLost: calls.lost,
      onFocusSelection: calls.focus,
      onDraftHeldChange: calls.held,
    });
    return null;
  }
  const utils = render(<Harness {...initial} />);
  return {
    store,
    calls,
    current: (): DraftSwitchGuard => guard!,
    redraft: (next: Draft) => utils.rerender(<Harness {...next} />),
    select: (id: FeatureId | null) => act(() => store.getState().setActiveFeature(id)),
  };
}

const COMMITTABLE: Draft = { committable: true, count: 3 };
const SHORT: Draft = { committable: false, count: 2 };
const NONE: Draft = { committable: false, count: 0 };

describe('useDraftSwitchGuard — 一覧で別の地物を選んだ', () => {
  it('確定できる下書き: 聞く。続けるで選択を戻し、下書きは触らず、開き直さない', () => {
    const h = setup(COMMITTABLE);
    h.select(B);
    expect(h.current().pending).toBe(DISCARD_REASON.Select);
    expect(h.calls.discardForTime).not.toHaveBeenCalled();
    expect(h.calls.focus).not.toHaveBeenCalled();

    act(() => h.current().keep());
    expect(h.current().pending).toBeNull();
    expect(h.store.getState().activeFeature).toBe(A);
    expect(h.calls.discardForTime).not.toHaveBeenCalled();
  });

  it('板が出ているあいだに道具が下書きを捨てて降りたら、板も閉じて、道具を戻さない', () => {
    const h = setup(COMMITTABLE);
    h.select(B);
    expect(h.current().pending).toBe(DISCARD_REASON.Select);
    h.redraft(NONE);
    act(() => h.store.getState().setActiveTool(null));
    expect(h.current().pending).toBeNull();
    expect(h.store.getState().activeTool).toBeNull();
    expect(h.calls.disarm).toHaveBeenCalled();
  });

  it('板を開くと決めた回の後ろの effect にも、板のことが読める（対象の見張りが待つため。B134）', () => {
    const store: TestStore = makeStore();
    const seen: Array<readonly [FeatureId | null, boolean]> = [];
    function Harness(): null {
      const guard = useDraftSwitchGuard({
        store,
        toolId: TOOL_ID.EditRing,
        asksOnToolSwitch: true,
        vertexCount: 3,
        onArm: () => {},
        onDisarm: () => {},
        onDiscardPoints: () => {},
      });
      // 宿主の対象の見張りと同じ置き方。見張りの hook の後ろで、選択が動いた回に読む。
      const activeFeature = useStore(store, (s) => s.activeFeature);
      useEffect(() => {
        seen.push([activeFeature, guard.isBoardOpen()]);
      }, [activeFeature, guard]);
      return null;
    }
    render(<Harness />);
    act(() => store.getState().setActiveFeature(B));
    // B へ動いた最初の回から、板のことが読める（`pending` はこの回ではまだ古い）。
    expect(seen.find(([id]) => id === B)?.[1]).toBe(true);
  });

  it('確定できる下書き: 捨てるで選んだほうを残し、下書きだけ捨てて言い、視点を合わせる', () => {
    const h = setup(COMMITTABLE);
    h.select(B);
    act(() => h.current().discard());
    expect(h.current().pending).toBeNull();
    expect(h.store.getState().activeFeature).toBe(B);
    expect(h.calls.discardForTime).toHaveBeenCalledTimes(1);
    expect(h.calls.discarded).toHaveBeenCalledWith(3);
    expect(h.calls.focus).toHaveBeenCalledTimes(1);
    // 道具からは降りない。
    expect(h.calls.disarm).not.toHaveBeenCalled();
    expect(h.current().armed).toBe(true);

    // 下書きが片付いたあとの選択は聞かない。
    h.redraft(NONE);
    h.select(A);
    expect(h.current().pending).toBeNull();
  });

  it('確定できない点数: 聞かずに捨てて言い、視点を合わせる', () => {
    const h = setup(SHORT);
    h.select(B);
    expect(h.current().pending).toBeNull();
    expect(h.store.getState().activeFeature).toBe(B);
    expect(h.calls.discardForTime).toHaveBeenCalledTimes(1);
    expect(h.calls.discarded).toHaveBeenCalledWith(2);
    expect(h.calls.focus).toHaveBeenCalledTimes(1);
  });

  it('下書きが無い（道具が自分で対象を選んだときも）: 何もしない', () => {
    const h = setup(NONE);
    h.select(B);
    expect(h.current().pending).toBeNull();
    expect(h.calls.discardForTime).not.toHaveBeenCalled();
    expect(h.calls.discarded).not.toHaveBeenCalled();
    expect(h.calls.focus).not.toHaveBeenCalled();
  });

  it('選択を外しただけなら聞かない', () => {
    const h = setup(COMMITTABLE);
    h.select(null);
    expect(h.current().pending).toBeNull();
    expect(h.calls.discardForTime).not.toHaveBeenCalled();
  });

  it('年の移動の［破棄する］: 年の移動の続きが走る前に「もう持っていない」と知らせる（通史の行の視点）', () => {
    const h = setup(COMMITTABLE);
    const heldAtMove: unknown[] = [];
    const unsubscribe = h.store.subscribe(() => {
      heldAtMove.push(h.calls.held.mock.lastCall?.[0]);
    });
    act(() => h.store.getState().setCurrentTime(timePointYear(1700), TIME_CHANGE_SOURCE.NumericJump));
    expect(h.current().pending).toBe(DISCARD_REASON.Time);
    heldAtMove.length = 0;
    act(() => h.current().discard());
    unsubscribe();
    expect(h.store.getState().currentTime.year).toBe(1700);
    expect(heldAtMove[0]).toBe(false);
  });

  it('視点を止めるための知らせ: 聞く下書きか点があるあいだだけ真', () => {
    const h = setup(NONE);
    expect(h.calls.held).toHaveBeenLastCalledWith(false);
    h.redraft(SHORT);
    expect(h.calls.held).toHaveBeenLastCalledWith(true);
    h.redraft(COMMITTABLE);
    expect(h.calls.held).toHaveBeenLastCalledWith(true);
    h.redraft(NONE);
    expect(h.calls.held).toHaveBeenLastCalledWith(false);
  });
});

describe('useDraftSwitchGuard — B406: 素性を入れている局面で道具を降りる', () => {
  // 素性を入れている局面: 点数は 0 だが、持ち替え・鍵でも聞く（所有者裁定 2026-12-22）。
  const ENTERING: Draft = {
    committable: true,
    count: 0,
    asksOnTimeMove: true,
    describe: '作成中の分断線と入力中の内容を破棄しました',
  };

  it('別の道具へ持ち替えようとしたら聞く。続けるで何も変わらず、捨てるで持ち替わり、打った内容まで言う', () => {
    const h = setup(ENTERING);
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditSelect));
    expect(h.current().pending).toBe(DISCARD_REASON.Tool);
    expect(h.calls.disarm).not.toHaveBeenCalled();
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditRing);
    act(() => h.current().keep());
    expect(h.current().pending).toBeNull();
    expect(h.calls.disarm).not.toHaveBeenCalled();
    expect(h.calls.lost).not.toHaveBeenCalled();
    act(() => h.store.getState().setActiveTool(TOOL_ID.EditSelect));
    expect(h.current().pending).toBe(DISCARD_REASON.Tool);
    act(() => h.current().discard());
    expect(h.calls.disarm).toHaveBeenCalledTimes(1);
    expect(h.store.getState().activeTool).toBe(TOOL_ID.EditSelect);
    expect(h.calls.discarded).not.toHaveBeenCalled();
    expect(h.calls.lost).toHaveBeenCalledTimes(1);
    expect(h.calls.lost).toHaveBeenCalledWith(
      '作成中の分断線と入力中の内容を破棄しました',
      DRAFT_LOSS_CAUSE.ToolSwitched,
      h.store.getState().currentTime,
    );
  });

  it('鍵を閉じようとしたら聞く。捨てるで読むだけになり、打った内容まで言う', () => {
    const h = setup(ENTERING);
    act(() => h.store.getState().setMode(EDIT_MODE.View));
    expect(h.current().pending).toBe(DISCARD_REASON.Lock);
    expect(h.store.getState().mode).toBe(EDIT_MODE.Edit);
    expect(h.calls.disarm).not.toHaveBeenCalled();
    act(() => h.current().discard());
    expect(h.store.getState().mode).toBe(EDIT_MODE.View);
    expect(h.calls.lost).toHaveBeenCalledWith(
      '作成中の分断線と入力中の内容を破棄しました',
      DRAFT_LOSS_CAUSE.ToolSwitched,
      h.store.getState().currentTime,
    );
  });

  it('事前の確認（右クリック・測量）でも、答えるまで続きは実行されない', () => {
    const h = setup(ENTERING);
    const proceed = vi.fn();
    act(() => h.store.getState().runAfterDraftSettled(proceed, false, 'action'));
    expect(h.current().pending).toBe(DISCARD_REASON.Action);
    expect(proceed).not.toHaveBeenCalled();
    act(() => h.current().keep());
    expect(proceed).not.toHaveBeenCalled();
    act(() => h.store.getState().runAfterDraftSettled(proceed, false, 'action'));
    act(() => h.current().discard());
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(h.calls.lost).toHaveBeenCalledWith(
      '作成中の分断線と入力中の内容を破棄しました',
      DRAFT_LOSS_CAUSE.ToolSwitched,
      h.store.getState().currentTime,
    );
  });

  it('聞く局面でなければ（競合で止まっている等）、道具を外しても板は出ず言わない', () => {
    const h = setup({ committable: false, count: 0, asksOnTimeMove: false, describe: '' });
    act(() => h.store.getState().setActiveTool(null));
    expect(h.current().pending).toBeNull();
    expect(h.calls.disarm).toHaveBeenCalledTimes(1);
    expect(h.calls.lost).not.toHaveBeenCalled();
    expect(h.calls.discarded).not.toHaveBeenCalled();
  });
});
