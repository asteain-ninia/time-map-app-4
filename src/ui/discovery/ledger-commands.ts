// 地物一覧へ外から指示を送る口。コマンドの登録と一覧の中身は親子でないので、間をつなぐ。
//
// `document.querySelector` で一覧の要素を探す形にはしない。画面の作りが変わると壊れる。

export const LEDGER_COMMAND = {
  /** 選んでいる地物を一覧の行でその場改名する（F2）。 */
  Rename: 'rename',
} as const;

export type LedgerCommand = (typeof LEDGER_COMMAND)[keyof typeof LEDGER_COMMAND];

export type LedgerCommandListener = (command: LedgerCommand) => void;

/** 「一覧にこれをやってほしい」を伝える極小の pub/sub。状態は持たない。 */
export class LedgerCommandStore {
  private readonly listeners = new Set<LedgerCommandListener>();

  subscribe(listener: LedgerCommandListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 指図を送る。購読者が居なければ何も起きない（黙って落ちる）。 */
  send(command: LedgerCommand): void {
    for (const l of this.listeners) l(command);
  }
}
