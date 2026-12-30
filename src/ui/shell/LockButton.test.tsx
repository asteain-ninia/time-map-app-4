// 鍵のボタン（設計書 §C.1 の 4 / §H.2）の単体テスト。増分 5 の手直し D1 で、
// レールの一番上からアプリバーの 96px 枠へ引っ越した部品である。
//
// **寸法そのものはここでは測らない。** jsdom はレイアウトを計算せず矩形が常に 0 なので、
// px を測ると中身が何であっても一致して「永久に緑」になる（開発ガイド §5.49）。
// 枠が 96px であることは CSS の宣言を読む契約テスト（`shell-layout.test.ts`）が、
// 文字が切れずに収まることは E2E（`e2e/inc5-shell.spec.ts`）が受け持つ。

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createSessionStore, type DraftContinuation, type SessionStore } from '../state/store';
import { EDIT_MODE, type EditMode } from '../state/session';
import type { StoreApi } from 'zustand/vanilla';

import { LockButton } from './LockButton';
import { setShellLocked } from './useShell';
import { LOCK_LABELS } from './strings';

type S = Record<string, never>;

function makeStore(mode: EditMode = EDIT_MODE.View): StoreApi<SessionStore<S>> {
  return createSessionStore<S>({ initialDomain: {}, initial: { mode } });
}

describe('LockButton（鍵 1 個）', () => {
  it('状態で文字が入れ替わり、押されている印は「閉じている」ときに立つ', () => {
    const store = makeStore(EDIT_MODE.View);
    render(<LockButton store={store} onSetLocked={(locked) => setShellLocked(store, locked)} />);
    const btn = screen.getByTestId('mode-view');
    expect(btn).toHaveTextContent(LOCK_LABELS.locked);
    expect(btn).toHaveAttribute('aria-pressed', 'true');

    act(() => store.getState().setMode(EDIT_MODE.Edit));
    expect(btn).toHaveTextContent(LOCK_LABELS.unlocked);
    expect(btn).toHaveAttribute('aria-pressed', 'false');
  });

  it('押すと読むだけ ⇄ 直せるを往復する（K-6 の唯一の判定点）', () => {
    const store = makeStore(EDIT_MODE.View);
    render(<LockButton store={store} onSetLocked={(locked) => setShellLocked(store, locked)} />);
    const btn = screen.getByTestId('mode-view');

    fireEvent.click(btn);
    expect(store.getState().mode).toBe(EDIT_MODE.Edit);

    fireEvent.click(btn);
    expect(store.getState().mode).toBe(EDIT_MODE.View);
    // 閉めると道具は外れる（設計書 §D.2）。
    expect(store.getState().activeTool).toBeNull();
  });

  // 確認は画面を覆うので、待つ間に利用者が道具を替えることは無い。裏で終わる読み込みだけを見る。
  it.each(['project', 'allowed'] as const)('確認後に元の鍵の操作を再開できるか: %s', (change) => {
    const store = makeStore(EDIT_MODE.Edit);
    let resume: DraftContinuation | undefined;
    store.getState().addDraftGate((proceed) => { resume = proceed; return true; });
    render(<LockButton store={store} onSetLocked={(locked) => setShellLocked(store, locked)} />);
    fireEvent.click(screen.getByTestId('mode-view'));
    expect(store.getState().mode).toBe(EDIT_MODE.Edit);
    expect(resume).toBeDefined();

    act(() => {
      if (change === 'project') store.setState({ projectLoadNonce: store.getState().projectLoadNonce + 1 });
      resume?.();
    });
    expect(store.getState().mode).toBe(change === 'allowed' ? EDIT_MODE.View : EDIT_MODE.Edit);
  });

  it.each(['changed-project', 'allowed'] as const)(
    '道具の返事の時点で鍵を閉じられない場合は下書きも捨てない: %s',
    (change) => {
      const store = makeStore(EDIT_MODE.Edit);
      let resume: DraftContinuation | undefined;
      let stale = 0;
      let discarded = 0;
      store.getState().addDraftGate((proceed, _retainTool, reason, approvalOnly) => {
        expect(reason).toBe('lock');
        expect(approvalOnly).toBe(true);
        resume = proceed;
        return true;
      });
      setShellLocked(store, true, { onChanged: () => { stale++; } });
      expect(store.getState().mode).toBe(EDIT_MODE.Edit);
      expect(resume).toBeDefined();
      if (change === 'changed-project') {
        store.setState({ projectLoadNonce: store.getState().projectLoadNonce + 1 });
      }
      resume?.(undefined, () => { discarded++; });
      expect(store.getState().mode).toBe(change === 'allowed' ? EDIT_MODE.View : EDIT_MODE.Edit);
      expect(discarded).toBe(change === 'allowed' ? 1 : 0);
      expect(stale).toBe(change === 'changed-project' ? 1 : 0);
    },
  );

  it('ツールチップを一切持たない（設計書 §H.2 / U-9 / HB-16）', () => {
    render(<LockButton store={makeStore()} onSetLocked={() => {}} />);
    const btn = screen.getByTestId('mode-view');
    // 吹き出しの包みも…
    expect(btn.closest('.tooltip')).toBeNull();
    // …ネイティブのツールチップ（`title`）も付けない。増分 5b の実装には `title` が残っていて、
    // 設計書 §H.2 と食い違っていた（手直し D1 で外した）。
    expect(btn).not.toHaveAttribute('title');
  });
});
