// ツールの対象を、年や記録が変わるたびに引き直すための値。
//
// ツールは対象の id だけを持ち、名前や形は関数で引く。関数の参照は変わらないので、これを依存に入れ
// ないと前の年の答えが残る。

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
