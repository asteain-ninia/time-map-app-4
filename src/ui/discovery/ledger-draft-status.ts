// 一覧のその場編集に入力途中の内容があることを、外へ知らせる口。ファイルを開く・新規などで文書を
// 入れ替える前の確認が使う。
//
// 渡すのは同一性だけで、入力値は渡さない。内容が変わるたびに新しいものになるので、確認の後に
// 打ち直すと確認は使い回せない（`file-commands.ts` の `authorizeReplacement`）。
//
// `get` は、入力欄が開いているか（まだ何も打っていないときも含む）を返す。最初の案内を出さない判断
// に使う。

export class LedgerDraftStatusStore {
  private open = false;
  private readonly openListeners = new Set<() => void>();
  private replacementDraft: object | null = null;
  private holds = 0;
  private readonly releaseListeners = new Set<() => void>();
  private readonly discardListeners = new Set<() => void>();

  /** その場編集の欄が開いていれば真、開いていなければ null。 */
  readonly get = (): true | null => (this.open ? true : null);

  /** 欄が開いたとき・閉じたときに呼ぶ。返した関数で外す。 */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.openListeners.add(listener);
    return () => {
      this.openListeners.delete(listener);
    };
  };

  /** 欄が開いているかを一覧が知らせる。 */
  setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    for (const listener of this.openListeners) listener();
  }

  /** 文書を入れ替える前に同一性を比較するための値。入力値自体は呼び出し側に渡さない。 */
  readReplacementDraft(): object | null {
    return this.replacementDraft;
  }

  /** 打ちかけの同一性を差し替える（打ちかけが無ければ null）。 */
  set(replacementDraft: object | null): void {
    this.replacementDraft = replacementDraft;
  }

  /** 焦点外れで捨ててよいか。確認の板が出ている間は捨てない。 */
  isHeld(): boolean {
    return this.holds > 0;
  }

  /**
   * 確認ダイアログが出ている間、フォーカスが外れても入力を捨てない。返した関数で解除すると、
   * 一覧が入力欄へフォーカスを戻す。
   */
  hold(): () => void {
    this.holds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds -= 1;
      if (this.holds === 0) {
        for (const listener of this.releaseListeners) listener();
      }
    };
  }

  /** 止めが全部解けたときに呼ぶ。返した関数で外す。 */
  subscribeRelease(listener: () => void): () => void {
    this.releaseListeners.add(listener);
    return () => {
      this.releaseListeners.delete(listener);
    };
  }

  /**
   * 文書が差し替わったので、入力途中の内容を理由を出さずに捨てる。確認に答えた時点では呼ばない
   * （ファイル選びをやめれば文書は差し替わらない）。
   */
  discardForReplacement(): void {
    this.replacementDraft = null;
    for (const listener of this.discardListeners) listener();
  }

  /** 文書の差し替えで打ちかけを捨てるときに呼ぶ。返した関数で外す。 */
  subscribeDiscard(listener: () => void): () => void {
    this.discardListeners.add(listener);
    return () => {
      this.discardListeners.delete(listener);
    };
  }
}
