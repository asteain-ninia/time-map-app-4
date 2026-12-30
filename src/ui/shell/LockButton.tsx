// 編集ロックのボタン。アプリバーの右端に置く。
//
// ツールチップも `title` も付けない。状態は文字で読めるので、吹き出しは押す邪魔になるだけである。

import type { StoreApi } from 'zustand/vanilla';

import type { SessionStore } from '../state/store';
import { LOCK_LABELS } from './strings';
import { useShell } from './useShell';

export interface LockButtonProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly onSetLocked?: ((locked: boolean) => void) | undefined;
}

export function LockButton<S>(props: LockButtonProps<S>): JSX.Element {
  const shell = useShell(props.store);

  return (
    <button
      type="button"
      className="app-shell__lock-button"
      data-testid="mode-view"
      aria-pressed={shell.locked}
      onClick={() => (props.onSetLocked ?? shell.setLocked)(!shell.locked)}
    >
      {shell.locked ? LOCK_LABELS.locked : LOCK_LABELS.unlocked}
    </button>
  );
}
