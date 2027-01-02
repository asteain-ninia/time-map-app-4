// 単体テスト用の、呼び出しを記録するだけのキャンバス。画面の無い Node で、描く位置と大きさを
// 確かめるために使う。描画器が使うメソッドだけがある。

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
  /** `fillText` のたびの `textAlign` と `textBaseline`。 */
  textAligns: string[] = [];
  textBaselines: string[] = [];
  /** `strokeText`（ラベルの縁取り）の呼び出し。 */
  strokeTexts: { text: string; x: number; y: number; maxWidth?: number }[] = [];
  moveTos: { x: number; y: number }[] = [];
  lineTos: { x: number; y: number }[] = [];
  /** 各 `rect` 呼び出しを記録する（編集ハンドルの辺マーカーが四角形の描画に使う）。 */
  rects: { x: number; y: number; w: number; h: number }[] = [];
  /** `fill` のたびの色と塗り方。穴が透けるかを確かめる。 */
  fills: { style: string; rule: string }[] = [];
  /** `stroke` のたびの線の色。`lineWidths` と同じ順。 */
  strokes: string[] = [];
  /**
   * `stroke` 呼び出し時に適用されていた破線設定。`strokes` と同じ順。破線を戻し忘れると、ここに
   * 空でない配列が残る。
   */
  strokeDashes: number[][] = [];
  /** `setLineDash` の呼び出しの全部。 */
  setLineDashes: number[][] = [];
  /** 現在有効な破線パターンである。canvas の既定値は実線とする。 */
  private lineDash: number[] = [];
  closePaths = 0;
  drawImages: { x: number; y: number; w: number; h: number }[] = [];
  /** `drawImage` に渡された画像。 */
  drawnImages: unknown[] = [];
  clearRects = 0;
  setTransforms: number[][] = [];
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 0;
  lineJoin = '';
  font = '';
  /** 本物のキャンバスの既定と同じ値から始める。 */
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

/** `FakeContext2D` を返し、実寸を記録するキャンバス。 */
export class FakeCanvasSurface implements CanvasSurface {
  width = 0;
  height = 0;
  readonly ctx = new FakeContext2D();

  getContext(): CanvasRenderingContext2D | null {
    return this.ctx as unknown as CanvasRenderingContext2D;
  }
}
