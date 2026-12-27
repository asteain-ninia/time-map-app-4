// 一覧のその場編集（F2 / ダブルクリック）が「いま打ちかけを抱えている」ことを外へ知らせる細い口。
//
// **なぜ要るか**（所有者の決まり 2026-12-20）: 一覧で名前を打ちかけたままファイルを開く・
// 新規・バックアップから開く・ドロップで開く、のどれかをすると、打ちかけは文書の
// 入れ替え前の 1 枚の確認に入っていなかった。未保存の変更が無ければ確認なしに
// 切り替わり、あれば確認が出ても、確認が焦点を取った時点で入力欄の焦点外れが
// 打ちかけを捨て、［キャンセル］と答えても戻らなかった。
//
// 打ちかけを持っているのは一覧なので、ここは素性欄の `PropertyDraftStatusStore` と
// 同じ形で「同一性」だけを渡す（入力値そのものは呼び出し側に渡さない）。同一性は
// 打ちかけの内容が変わるたびに新しいものになるので、確認のあとに内容が変われば
// 確認を使い回せない（`file-commands.ts` の `authorizeReplacement`）。
//
// 確認の板が出ている間は `hold` で焦点外れの破棄を止める。板が焦点を取ること自体は
// 「利用者が別の場所を押した」ではないので、［キャンセル］なら打ちかけを残す。
//
// 文書が実際に差し替わったときは `discardForReplacement` で一覧へ知らせ、打ちかけを
// 理由文なしで消す。確認に答えた時点では消さない（ファイル選びの中止・読み込み失敗・
// 世代の一覧でやめる、のどれでも文書は差し替わらず、打ちかけは残るべき）。知らせが
// 無いと、差し替え後の文脈変化の判定が「年・鍵・道具が変わったので捨てました」と
// 言い、自分で捨てると答えた直後なのに理由が合わなかった。同じ id の地物が新しい
// 文書にも居る形では文脈変化の判定が発火せず、旧文書の打ちかけが残る形も防ぐ。
//
// その場編集の欄が開いているか（まだ何も打っていないときも含む）は `get` で聞ける。最初の案内が、欄の開いている間は
// 出ないために使う（B915）。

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

  /** 文書を入れ替える前に比べる同一性。入力値自体は呼び出し側に渡さない。 */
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
   * 確認ダイアログが出ている間、フォーカスが外れたときの破棄を止める。返した関数で停止を解除する。
   * 解除したときに購読者へ通知する（一覧が入力欄へフォーカスを戻すため）。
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
   * 文書が実際に差し替わったので、入力中の内容を理由文なしで破棄するよう一覧へ通知する。呼ぶのは
   * 差し替えが確定した時点だけ（確認に答えた時点では呼ばない）。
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
