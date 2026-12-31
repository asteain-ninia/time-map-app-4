// App は store を自分の中で作る。検査がその store を読めるように、生成口を包んで最後の 1 つを控える。
// 各検査の `vi.mock` の工場から `captureStores` を呼び、`mountApp` へ `latestStore` を渡す。
//
// `state/store` は型だけを読む。値で読むと、差し替えの工場とこのファイルが互いを待って止まる。

import type { StoreApi } from 'zustand/vanilla';

import type { DomainProject } from '../domain/persistence/index';
import type { SessionStore } from './state/store';

type StoreModule = typeof import('./state/store');

let latest: unknown;

export function captureStores(actual: StoreModule): StoreModule {
  return {
    ...actual,
    createSessionStore: (options) => {
      const store = actual.createSessionStore(options);
      latest = store;
      return store;
    },
  };
}

/** App が最後に作った store。 */
export const latestStore = (): StoreApi<SessionStore<DomainProject>> =>
  latest as StoreApi<SessionStore<DomainProject>>;
