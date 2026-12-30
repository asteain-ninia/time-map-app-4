// 設定の画面に、変えて［保存］していない値があることを、終了の確認へ知らせる。知らせないと、
// ウィンドウを閉じるときに黙って消える。
//
// 値そのものは渡さず、変わるたびに新しくなる印だけを渡す。確認の後に変わったら、もう一度聞くため
// （`file-commands.ts` の `authorizeReplacement`）。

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
