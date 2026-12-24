// 設定の画面が「変えたのに［保存］していない値」を抱えていることを、終了の確認へ知らせる細い口（B447）。
//
// 設定の画面の下書きは画面の部品の中にだけあるので、知らせないと、窓を閉じるときに聞かれずに消える。
// 右の欄・一覧の打ちかけの口（`property/draft-status.ts`・`discovery/ledger-draft-status.ts`）と同じく、
// 入力値は渡さず「同一性」だけを渡す。値が変わるたびに新しいものになるので、確認のあとに変われば
// 確認の答えを使い回さない（`file-commands.ts` の `authorizeReplacement`）。

export class SettingsDraftStatusStore {
  private draft: object | null = null;

  /** 保存していない値の同一性（無ければ null）。 */
  readDraft(): object | null {
    return this.draft;
  }

  /** 同一性を差し替える（保存していない値が無ければ null）。 */
  set(draft: object | null): void {
    this.draft = draft;
  }
}
