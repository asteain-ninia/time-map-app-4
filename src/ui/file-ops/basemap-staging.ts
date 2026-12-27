// UI layer (file-ops): 背景地図の差し替えを、設定の板の［保存］まで待たせる置き場と、
// 背景地図の参照ごとの画像のバイトの対応表（バグ狩り 2026-11-08-4 の 1-4）。
//
// **なぜ要るのか**: 画像を選んだ瞬間に店の背景地図を書き換えていたので、設定の［キャンセル］でも
// Ctrl+Z でも戻らなかった（背景地図の画像のバイトは領域の外にあり、取り消しの履歴に載らなかった）。
// 選んだ画像はここに **置くだけ**にし、［保存］のときに設定の変更と同じ 1 つの命令に入れて確定する。
// ［キャンセル］は置いたものを捨てる。
//
// **バイトの持ち方（教訓 5.20）**: 命令が持つのは `{ source, meta }` の参照だけで、画像のバイトの写しは
// 持たない。バイトは「背景地図の参照（オブジェクト）→ 画像」の弱い対応表（WeakMap）に、**1 つのまま**
// 置く。取り消し・やり直しで根の背景地図の参照が変わったら、対応表から引いて保存用・表示用のバイトを
// 合わせる（`FileOpsController` の購読）。参照が履歴から外れれば、バイトも一緒に解放される。
//
// **置いてあるあいだの表示（B180。所有者の裁定）**: 選んだ画像は、設定を開いているあいだだけ地図に出す。
// 出すのは表示の読み口（`displayedBaseMapInput`）が「置いたもの、無ければ確定済み」を読むからで、店・
// 保存用のバイト・未保存の印には触らない。だから捨てれば（［キャンセル］・Esc・×）元の画像へ戻り、
// 置いているあいだの上書き保存・自動保存は確定済みのバイトを書く。置き場が変わったら合図を出し、
// 地図はそれで描き直す。画像の復号は描画側が `createImageBitmap` で行い（Object URL は作らない）、
// 復号の覚えはバイトの参照への弱い対応表なので、捨てたバイトは置き場が手放した時点で解放できる。

import type { EquirectangularMeta } from '../../domain/basemap/index';

/** 選ばれて、［保存］を待っている差し替え。 */
export interface StagedBaseMap {
  readonly source: string;
  readonly meta: EquirectangularMeta;
  readonly bytes: Uint8Array;
}

export class BasemapStaging {
  private staged: StagedBaseMap | null = null;
  /** 選んだ回の世代。捨てる・選び直すたびに進め、古い回の遅れて終わった処理を登録させない。 */
  private generation = 0;
  /** ［保存］の確認では、まだ画像が届いていない選び直しも違う依頼として読む。 */
  private saveRevision = 0;
  private readonly bytesByRef = new WeakMap<object, Uint8Array>();
  private currentBytes: () => Uint8Array | undefined = () => undefined;
  private onUnusable: (bytes: Uint8Array) => void = () => {};
  private readonly listeners = new Set<() => void>();

  /** 置いたものが変わった（置いた・捨てた・取り出した）ときの合図を受ける。返す関数で外す。 */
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

  /** 置いた物を読んだ時点から、選び直し・到着・取り出しが無いことを確かめる印。 */
  readSaveRevision(): number {
    return this.saveRevision;
  }

  /** 画像を選び始める。返す印を `stage` に渡す（GPT の審査: 捨てたあとに終わった処理を登録しない）。 */
  begin(): number {
    this.generation += 1;
    this.saveRevision += 1;
    return this.generation;
  }

  /**
   * 選んだ画像を置く（前に置いたものは捨てる）。`ticket` が古い（捨てた・選び直した）なら登録せず、false を返す。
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

  /** 置いたものを捨てる（設定の［キャンセル］・板を閉じたとき）。 */
  discard(): void {
    this.generation += 1;
    this.saveRevision += 1;
    this.setStaged(null);
  }

  /** いまの保存用のバイトの読み口（`FileOpsController` が結ぶ）。 */
  bindCurrentBytes(read: () => Uint8Array | undefined): void {
    this.currentBytes = read;
  }

  readCurrentBytes(): Uint8Array | undefined {
    return this.currentBytes();
  }

  /** 描画が画像を読めずに同梱の地図へ替えたときの受け口（`FileOpsController` が結ぶ。B897）。 */
  bindUnusable(listener: (bytes: Uint8Array) => void): void {
    this.onUnusable = listener;
  }

  /** 描画の側から、読めなかった画像のバイトを伝える。 */
  reportUnusable(bytes: Uint8Array): void {
    this.onUnusable(bytes);
  }

  /** この背景地図の参照に対応する画像のバイトを覚える（同じバイトを共有する。写さない）。 */
  remember(ref: object, bytes: Uint8Array): void {
    this.bytesByRef.set(ref, bytes);
  }

  /** 覚えていなければ undefined。 */
  bytesOf(ref: object): Uint8Array | undefined {
    return this.bytesByRef.get(ref);
  }
}

/**
 * 地図に表示する背景地図の入力を決める（B180）: 仮置きした画像（設定で選んで［保存］を待っている
 * 画像）があればその参照・範囲・バイト列の 3 つを、無ければ確定済みの参照とバイト列を返す。参照ごと
 * 仮置きしたものを使うのは、同梱の地図のプロジェクトではバイト列だけ替えても描画側が同梱の地図を
 * 選ぶため。
 */
export function displayedBaseMapInput(
  committed: { readonly source: string; readonly meta: EquirectangularMeta },
  committedBytes: Uint8Array,
  staged: StagedBaseMap | null,
): { readonly source: string; readonly meta: EquirectangularMeta; readonly bytes: Uint8Array } {
  if (staged !== null) return { source: staged.source, meta: staged.meta, bytes: staged.bytes };
  return { source: committed.source, meta: committed.meta, bytes: committedBytes };
}
