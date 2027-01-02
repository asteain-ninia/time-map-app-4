// 地物一覧の絞り込み欄へフォーカスを移す要求の口（Ctrl+F）。

export type LedgerFilterFocusListener = () => void;

/** 「一覧の絞り込み欄へフォーカスを移す」という通知を伝える最小限の pub/sub。状態は持たない。 */
export class LedgerFilterFocusStore {
  private readonly listeners = new Set<LedgerFilterFocusListener>();

  subscribe(listener: LedgerFilterFocusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 焦点を要求する。購読者が居なければ何も起きない（黙って落ちる）。 */
  focus(): void {
    for (const l of this.listeners) l();
  }
}
