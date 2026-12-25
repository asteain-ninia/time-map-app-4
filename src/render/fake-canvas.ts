// U17 のテスト用に、呼び出しを記録する偽の `CanvasRenderingContext2D` と `CanvasSurface` を
// 提供する。
//
// 描画テストは jsdom なしの素の Node 環境で実行する。ここで確認したい Canvas 2D バックエンドの
// 正しさは、座標が共通の変換から得られていることと、サイズ（radiusPx / lineWidth / fontPx）が
// ズームに依存しない画面座標で設定されていること（FR-17）である。
// これらは描画呼び出しを記録すれば検証できる。そのため、描画処理が使う少数のメソッドだけをスタブ
// 化して引数を記録し、`CanvasSurface` の境界で本来の型にキャストする。
// 描画処理はスタブ化していないメンバーを読み返すことはない。

import type { CanvasSurface } from './canvas2d-renderer';

export interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/** Canvas2D 描画処理が発行した描画呼び出しを記録する。 */
export class FakeContext2D {
  arcs: RecordedArc[] = [];
  lineWidths: number[] = [];
  fonts: string[] = [];
  fillTexts: { text: string; x: number; y: number; maxWidth?: number }[] = [];
  /** 各 `fillText` 呼び出し時に有効だった `textAlign` と `textBaseline` である（V1 判読性）。 */
  textAligns: string[] = [];
  textBaselines: string[] = [];
  /** 各 `strokeText` 呼び出しを記録する（HB3-26 のラベルの縁取り。塗り文字の下に描かれる）。 */
  strokeTexts: { text: string; x: number; y: number; maxWidth?: number }[] = [];
  moveTos: { x: number; y: number }[] = [];
  lineTos: { x: number; y: number }[] = [];
  /** 各 `rect` 呼び出しを記録する（編集ハンドルの辺マーカーが四角形の描画に使う）。 */
  rects: { x: number; y: number; w: number; h: number }[] = [];
  /**
   * 各 `fill` 呼び出しの fillStyle と fill-rule を記録する。
   * even-odd による穴の透過をテストできるようにするためである。
   */
  fills: { style: string; rule: string }[] = [];
  /** 各 `stroke` 呼び出し時の strokeStyle を記録する。`lineWidths` とは添字で対応する。 */
  strokes: string[] = [];
  /**
   * FR-82 点線: 各 `stroke` 呼び出し時に有効だった破線パターンを記録する。
   * `strokes` とは添字で対応する。生の `setLineDash` 呼び出しだけでなく `stroke` 実行時の値を
   * 記録することで、対象の線に破線が適用されたことと、次の線の前に解除されたことの両方をテストで
   * 確認できる。解除漏れがあればここに空でない配列が残る。
   */
  strokeDashes: number[][] = [];
  /**
   * すべての `setLineDash` 呼び出しを順に記録する。設定を元に戻す動作を
   * 確認できるようにするためである。
   */
  setLineDashes: number[][] = [];
  /** 現在有効な破線パターンである。canvas の既定値は実線とする。 */
  private lineDash: number[] = [];
  closePaths = 0;
  drawImages: { x: number; y: number; w: number; h: number }[] = [];
  /**
   * 各 `drawImage` 呼び出しの画像ソースを記録する（S7: どのベースマップが描かれたかを検証する）。
   */
  drawnImages: unknown[] = [];
  clearRects = 0;
  setTransforms: number[][] = [];
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 0;
  lineJoin = '';
  font = '';
  /** 元に戻されたことを確認する検証に意味を持たせるため、実際の canvas の既定値で初期化する。 */
  textAlign = 'left';
  textBaseline = 'alphabetic';

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.setTransforms.push([a, b, c, d, e, f]);
  }
  clearRect(): void {
    this.clearRects += 1;
  }
  beginPath(): void {}
  closePath(): void {
    this.closePaths += 1;
  }
  moveTo(x: number, y: number): void {
    this.moveTos.push({ x, y });
  }
  lineTo(x: number, y: number): void {
    this.lineTos.push({ x, y });
  }
  arc(x: number, y: number, r: number): void {
    this.arcs.push({ x, y, r });
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.rects.push({ x, y, w, h });
  }
  fill(rule?: string): void {
    this.fills.push({ style: this.fillStyle, rule: rule ?? 'nonzero' });
  }
  setLineDash(segments: number[]): void {
    this.lineDash = [...segments];
    this.setLineDashes.push([...segments]);
  }
  getLineDash(): number[] {
    return [...this.lineDash];
  }
  stroke(): void {
    this.lineWidths.push(this.lineWidth);
    this.strokes.push(this.strokeStyle);
    this.strokeDashes.push([...this.lineDash]);
  }
  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    this.fonts.push(this.font);
    this.textAligns.push(this.textAlign);
    this.textBaselines.push(this.textBaseline);
    this.fillTexts.push(maxWidth === undefined ? { text, x, y } : { text, x, y, maxWidth });
  }
  strokeText(text: string, x: number, y: number, maxWidth?: number): void {
    this.strokeTexts.push(maxWidth === undefined ? { text, x, y } : { text, x, y, maxWidth });
  }
  drawImage(img: unknown, x: number, y: number, w: number, h: number): void {
    this.drawImages.push({ x, y, w, h });
    this.drawnImages.push(img);
  }
}

/** `FakeContext2D` を裏に持ち、内部バッファのサイズを記録する `CanvasSurface` である。 */
export class FakeCanvasSurface implements CanvasSurface {
  width = 0;
  height = 0;
  readonly ctx = new FakeContext2D();

  getContext(): CanvasRenderingContext2D | null {
    return this.ctx as unknown as CanvasRenderingContext2D;
  }
}
