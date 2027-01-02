// ツールと選択を一緒に変える操作（右クリックの［分割］［所属を変更］）を、下書きの確認が済むまで
// 待たせる。

import { useEffect, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { DraftGate, SessionStore } from '../state/store';

export function useDraftGate<S>(store: StoreApi<SessionStore<S>>, gate: DraftGate): void {
  // 確認処理はマウントのあいだ 1 回だけ登録する。参照する値はレンダーごとに ref で最新に更新する。
  const latest = useRef(gate);
  latest.current = gate;
  useEffect(() => store.getState().addDraftGate((proceed, retainTool, reason, approvalOnly) => latest.current(proceed, retainTool, reason, approvalOnly)), [store]);
}
