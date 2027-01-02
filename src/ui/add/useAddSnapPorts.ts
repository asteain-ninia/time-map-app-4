// 描いている間の吸着の接続口を作る。地物の追加と、穴・飛び地の追加で使う。

import { useMemo } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { DomainProject } from '../../domain/persistence/index';
import type { Camera, Viewport } from '../../render';
import type { SessionStore } from '../state/store';

import { createAddSnapPorts, type AddSnapPorts } from './snap-ports';

/**
 * 記録は、呼び出されるたびにストアから読み込む。描画中に年や表示条件が変わっても、古い記録に
 * 吸着しないようにするため。
 */
export function useAddSnapPorts(
  store: StoreApi<SessionStore<DomainProject>>,
  readCamera: () => { readonly camera: Camera; readonly viewport: Viewport } | null,
): AddSnapPorts {
  return useMemo(
    () =>
      createAddSnapPorts({
        readContext: () => {
          const s = store.getState();
          return {
            root: s.domain,
            time: s.currentTime,
            displayControl: s.displayControl,
            filter: s.filter,
            snap: s.snapSettings,
          };
        },
        readCamera,
      }),
    [store, readCamera],
  );
}
