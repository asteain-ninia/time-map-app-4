// モーダル・ポップオーバーの開閉を名前の集合で管理する。開閉の通知順に依存せず、
// 同名の重複通知も結果を変えない。名前ごとに通知関数を使い回すことで、
// useModalRegistration の再登録や設定欄の再構築を防ぐ。

import { useCallback, useMemo, useRef, useState } from 'react';

export interface NamedOverlayRegistry {
  /** `id` の板が出ているかを報せる口（同じ id なら常に同じ関数）。 */
  readonly channel: (id: string) => (open: boolean) => void;
  /** 出ている板の名前。 */
  readonly openNames: ReadonlySet<string>;
  /** どれか 1 枚でも出ているか。 */
  readonly anyOpen: boolean;
}

export function useNamedOverlayRegistry(): NamedOverlayRegistry {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set<string>());
  const cache = useRef(new Map<string, (next: boolean) => void>());
  const channel = useCallback((id: string): ((next: boolean) => void) => {
    const cached = cache.current.get(id);
    if (cached !== undefined) return cached;
    const fn = (next: boolean): void => {
      setOpen((prev) => {
        if (prev.has(id) === next) return prev;
        const updated = new Set(prev);
        if (next) updated.add(id);
        else updated.delete(id);
        return updated;
      });
    };
    cache.current.set(id, fn);
    return fn;
  }, []);
  return useMemo(() => ({ channel, openNames: open, anyOpen: open.size > 0 }), [channel, open]);
}
