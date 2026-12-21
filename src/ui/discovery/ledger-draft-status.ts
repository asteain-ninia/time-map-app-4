// 一覧のその場編集（F2 / ダブルクリック）が「いま打ちかけを抱えている」ことを外へ知らせる細い口。
//
// **なぜ要るか**（所有者の決まり 2026-12-20）: 一覧で名前を打ちかけたままファイルを開く・
// 新規・以前の保存から開く・ドロップで開く、のどれかをすると、打ちかけは文書の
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

export class LedgerDraftStatusStore {
  private replacementDraft: object | null = null;
  private holds = 0;
  private readonly releaseListeners = new Set<() => void>();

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
   * 確認の板が出ている間、焦点外れの破棄を止める。返した関数で止めを解く。
   * 解いたときに購読者へ知らせる（一覧が入力欄へ焦点を戻すため）。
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
}
