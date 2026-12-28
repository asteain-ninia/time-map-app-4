// UI layer (a11y): **自分の中で開いている板を名前で数え、1 本の口へまとめる**
//（司令塔の決定 (13) の受け皿）。
//
// モーダルを出すコンポーネントが複数ある親（素性欄は「すべての年から削除」の確認と「錨を削除」の
// 確認の 2 枚を持つ）は、親へ通知するコールバックが 1 つしかない。真偽値を 2 つ OR すると
// 「モーダルが増えたら OR を書き足す」設計に戻ってしまうため、名前の集合で管理する
//（教訓 5.6: 順序に依らない結果状態で持つ）。App 全体の板とポップオーバーの集合
//（`shell/useKeyboardOwnership.ts`）も、これで持つ。
//
// チャネルは id ごとに 1 個だけ作って使い回す。毎レンダー新しい関数を返すと
// {@link useModalRegistration} の effect が毎回再実行され、登録状態が true/false を往復する。
// ポップオーバーのチャネルを受け取る部品（深さ ▾・座標 ▾・表示 ▾）では、設定欄の常設スロットが毎
// レンダー登録し直され、帯が毎回再構築される（技術方針 2.3 の部分後退）。

import { useCallback, useMemo, useRef, useState } from 'react';

export interface ModalChannels {
  /** `id` の板が出ているかを報せる口（同じ id なら常に同じ関数）。 */
  readonly channel: (id: string) => (open: boolean) => void;
  /** 出ている板の名前。 */
  readonly openNames: ReadonlySet<string>;
  /** どれか 1 枚でも出ているか。 */
  readonly anyOpen: boolean;
}

export function useModalChannels(): ModalChannels {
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
