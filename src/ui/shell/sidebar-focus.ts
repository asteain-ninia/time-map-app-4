// 右サイドバーのどの区画を見せるかの要求の口。右クリックや追加の確定など、React の描画の外から呼ぶ。
//
// 要求が来ると、区画の先頭までスクロールし、見出しに印を付け、中の最初の欄へフォーカスを移す。

/** `Sidebar` の `SIDEBAR_SECTION` と同じ値。 */
export type SidebarFocusSection = 'list' | 'properties';

/** 要求のたびに呼ばれる。同じ区画へ続けて 2 回寄せても 2 回とも届く。 */
export type SidebarFocusListener = (section: SidebarFocusSection) => void;

/** 要求を伝えるだけで、状態は持たない（`Sidebar` が持つ）。 */
export class SidebarFocusStore {
  private readonly listeners = new Set<SidebarFocusListener>();

  subscribe(listener: SidebarFocusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** その区画へ寄せる。購読者が居なければ何も起きない。 */
  focus(section: SidebarFocusSection): void {
    for (const l of this.listeners) l(section);
  }
}

/** 区画へ寄せるときに先頭へ戻す、中身の側のスクロールする器の印。 */
export const REVEAL_SCROLLER_ATTRIBUTE = 'data-reveal-scroller';
/** 上の印を要素に付けるための属性。 */
export const REVEAL_SCROLLER = { [REVEAL_SCROLLER_ATTRIBUTE]: '' } as const;
