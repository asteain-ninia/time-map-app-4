// 選んだ背景地図を、設定の［保存］まで置いておく場所と、背景地図の参照ごとの画像の表。
//
// 選んだ画像は置くだけにし、［保存］のときに、設定の変更と同じ 1 つの操作で確定する。
// だから［キャンセル］でも Ctrl+Z でも戻せる。
//
// 画像は、背景地図の参照をキーにした弱い表（WeakMap）に置く。取り消し・やり直しで参照が変わったら、
// ここから引く（`FileOpsController` の購読）。参照が履歴から外れれば、画像も解放される。
//
// 置いてある間は、地図にもその画像を出す（{@link displayedBaseMapInput}）。ストア・保存用の
// 画像・未保存の印には触らないので、その間の保存は、確定済みの画像を書く。

import type { EquirectangularMeta } from '../../domain/basemap/index';

/** 選ばれて、［保存］を待っている差し替え。 */
export interface StagedBaseMap {
  readonly source: string;
  readonly meta: EquirectangularMeta;
  readonly bytes: Uint8Array;
}

export class BasemapStaging {
  private staged: StagedBaseMap | null = null;
  /** 選択操作の世代番号。破棄や選び直しのたびに進め、古い世代で遅延して終わった処理を登録させない。 */
  private generation = 0;
  /** ［保存］の確認では、まだ画像が届いていない選び直しも別の依頼として扱う。 */
  private saveRevision = 0;
  private readonly bytesByRef = new WeakMap<object, Uint8Array>();
  private currentBytes: () => Uint8Array | undefined = () => undefined;
  private onUnusable: (bytes: Uint8Array) => void = () => {};
  private readonly listeners = new Set<() => void>();

  /** 保持した内容が変わった（設定・破棄・取り出し）ときの通知を受け取る。返り値の関数で購読を解除する。 */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setStaged(next: StagedBaseMap | null): void {
    if (this.staged === next) return;
    this.staged = next;
    this.saveRevision += 1;
    for (const listener of [...this.listeners]) listener();
  }

  /** 置いたものを、取り出さずに読む（表示の読み口が使う）。 */
  peek(): StagedBaseMap | null {
    return this.staged;
  }

  /** 保持した内容を読み取った時点から、選び直し・到着・取り出しが無いことを確認する値。 */
  readSaveRevision(): number {
    return this.saveRevision;
  }

  /** 画像を選び始める。返す印を `stage` に渡す。 */
  begin(): number {
    this.generation += 1;
    this.saveRevision += 1;
    return this.generation;
  }

  /**
   * 選んだ画像を仮置きする。以前置いたものは破棄する。`ticket` が古ければ（破棄済みか、選び直した
   * 後）、置かずに false を返す。
   */
  stage(next: StagedBaseMap, ticket: number): boolean {
    if (ticket !== this.generation) return false;
    this.setStaged(next);
    return true;
  }

  /** 置いたものがあるか。 */
  has(): boolean {
    return this.staged !== null;
  }

  /** 置いたものを取り出す（取り出すと空になる）。 */
  take(): StagedBaseMap | null {
    const out = this.staged;
    this.setStaged(null);
    return out;
  }

  /** 置いたものを捨てる（設定の［キャンセル］・画面を閉じたとき）。 */
  discard(): void {
    this.generation += 1;
    this.saveRevision += 1;
    this.setStaged(null);
  }

  /** 今の保存用の画像の読み口（`FileOpsController` が渡す）。 */
  bindCurrentBytes(read: () => Uint8Array | undefined): void {
    this.currentBytes = read;
  }

  readCurrentBytes(): Uint8Array | undefined {
    return this.currentBytes();
  }

  /** 描画が画像を読めず、同梱の地図に替えたときの知らせ先（`FileOpsController` が渡す）。 */
  bindUnusable(listener: (bytes: Uint8Array) => void): void {
    this.onUnusable = listener;
  }

  /** 描画の側から、読めなかった画像のバイトを伝える。 */
  reportUnusable(bytes: Uint8Array): void {
    this.onUnusable(bytes);
  }

  /** この背景地図の参照に対応する画像のバイト列を記録する（同じバイト列を共有し、コピーしない）。 */
  remember(ref: object, bytes: Uint8Array): void {
    this.bytesByRef.set(ref, bytes);
  }

  /** 表に無ければ undefined。 */
  bytesOf(ref: object): Uint8Array | undefined {
    return this.bytesByRef.get(ref);
  }
}

/**
 * 地図に表示する背景地図。仮置きした画像があればそれを、無ければ確定済みのものを返す。
 * 画像だけでなく参照ごと替える。同梱の地図のプロジェクトでは、画像だけ替えても、描画時に同梱の
 * 地図が使われてしまう。
 */
export function displayedBaseMapInput(
  committed: { readonly source: string; readonly meta: EquirectangularMeta },
  committedBytes: Uint8Array,
  staged: StagedBaseMap | null,
): { readonly source: string; readonly meta: EquirectangularMeta; readonly bytes: Uint8Array } {
  if (staged !== null) return { source: staged.source, meta: staged.meta, bytes: staged.bytes };
  return { source: committed.source, meta: committed.meta, bytes: committedBytes };
}
