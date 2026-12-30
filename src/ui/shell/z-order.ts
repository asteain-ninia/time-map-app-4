// パネルの重なりの順。後ろが先頭、いちばん前が最後。

export class ZOrder {
  private order: string[] = [];

  add(id: string): void {
    if (!this.order.includes(id)) this.order.push(id);
  }

  remove(id: string): void {
    this.order = this.order.filter((x) => x !== id);
  }

  /** いちばん前へ出す。無ければ何もしない。 */
  bringToFront(id: string): void {
    if (!this.order.includes(id)) return;
    this.order = this.order.filter((x) => x !== id);
    this.order.push(id);
  }

  /** 後ろを 0 とする順番。無ければ -1。 */
  indexOf(id: string): number {
    return this.order.indexOf(id);
  }

  top(): string | undefined {
    return this.order[this.order.length - 1];
  }

  toArray(): readonly string[] {
    return [...this.order];
  }
}
