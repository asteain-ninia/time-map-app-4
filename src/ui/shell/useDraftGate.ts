// UI layer (U20 / shell): 道具の持ち替えと一緒に選択も動かす処理（右クリックの［分割］［所属を変える］）を、打ちかけの
// 下書きの確認が済むまで預かる関門（B386）。追加の道具と `useDraftSwitchGuard` の 3 道具が通る。

import { useEffect, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { DraftGate, SessionStore } from '../state/store';

export function useDraftGate<S>(store: StoreApi<SessionStore<S>>, gate: DraftGate): void {
  // 関門はマウントのあいだ 1 回だけ張る。読む値はレンダーごとに ref で最新へ。
  const latest = useRef(gate);
  latest.current = gate;
  useEffect(() => store.getState().addDraftGate((proceed, retainTool, reason, approvalOnly) => latest.current(proceed, retainTool, reason, approvalOnly)), [store]);
}
