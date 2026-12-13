// UI layer (shell): 道具が掴んだ対象を、年と記録が動くたびに引き直すための値。
//
// 道具が持つ対象は id だけで、名前・形・確定できるかは「いま見ている年の記録」から引く。引く口は関数なので、
// 同一性では答えの変化が伝わらない。これを依存に入れないと、対象を選んだまま年を動かす・取り消すと前の年の
// 答えが残る。

import { useMemo } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { SessionStore } from '../state/store';

/** いま見ている年か確定済みの記録が変わったときだけ変わる値（中身は読まない）。 */
export function useLiveRevision<S>(store: StoreApi<SessionStore<S>>): unknown {
  const time = useStore(store, (s) => s.currentTime);
  const domain = useStore(store, (s) => s.domain);
  return useMemo(() => ({ time, domain }), [time, domain]);
}
