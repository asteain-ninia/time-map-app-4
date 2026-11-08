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
  private readonly bytesByRef = new WeakMap<object, Uint8Array>();
  private currentBytes: () => Uint8Array | undefined = () => undefined;

  /** 画像を選び始める。返す印を `stage` に渡す（GPT の審査: 捨てたあとに終わった処理を登録しない）。 */
  begin(): number {
    this.generation += 1;
    return this.generation;
  }

  /** 選んだ画像を置く（前に置いたものは捨てる）。`ticket` が古い（捨てた・選び直した）なら登録しない。 */
  stage(next: StagedBaseMap, ticket: number): void {
    if (ticket !== this.generation) return;
    this.staged = next;
  }

  /** 置いたものがあるか。 */
  has(): boolean {
    return this.staged !== null;
  }

  /** 置いたものを取り出す（取り出すと空になる）。 */
  take(): StagedBaseMap | null {
    const out = this.staged;
    this.staged = null;
    return out;
  }

  /** 置いたものを捨てる（設定の［キャンセル］・板を閉じたとき）。 */
  discard(): void {
    this.generation += 1;
    this.staged = null;
  }

  /** いまの保存用のバイトの読み口（`FileOpsController` が結ぶ）。 */
  bindCurrentBytes(read: () => Uint8Array | undefined): void {
    this.currentBytes = read;
  }

  readCurrentBytes(): Uint8Array | undefined {
    return this.currentBytes();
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
