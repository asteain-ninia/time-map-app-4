// 作図中の吸着（FR-31）の供給元を、ストアと描画中のカメラから生成するフック。地物の追加と、穴・飛び地の追加で同じ 1
// つを使う。

import { useMemo } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { DomainProject } from '../../domain/persistence/index';
import type { Camera, Viewport } from '../../render';
import type { SessionStore } from '../state/store';

import { createAddSnapPorts, type AddSnapPorts } from './snap-ports';

/**
 * 吸着と FR-29 の関門の供給元（`snap-ports.ts`）。中身は既にある当たり判定を呼ぶだけで、新しい判定は書かない。
 *
 * 世界は口の中で **呼ばれるたびに読み直す**（`store.getState()`）。React の依存で作り直す形にすると、作図中に時刻や
 * 表示条件が変わったときに古い写しへ吸着し続ける（教訓 5.3 / 5.5）。口は店の参照だけに依存するので同一性が安定し、
 * 受け取る側の useCallback が毎レンダー作り直されることもない。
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
