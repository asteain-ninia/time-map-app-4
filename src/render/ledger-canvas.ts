// 検査用の下地。1 画素ずつ「何をどの順で塗ったか」を記録する。
//
// 塗りは画素の中心が偶奇規則で形の中にあるか、線は画素の中心からの距離で決める。縁をぼかす処理は持たないので、
// 隣り合う塗りの境目にできる薄い線は、この下地では見えない。

import type { Camera, Viewport } from './camera';
import { Canvas2DMapRenderer, type CanvasSurface, type LayerSurface } from './canvas2d-renderer';
import type { DrawPrimitive } from './map-renderer';

type Point = readonly [number, number];
type Matrix = readonly [number, number, number, number, number, number];

/** 画素ごとに塗りの履歴を文字列で持つ下地。 */
export class LedgerSurface implements CanvasSurface {
  private w = 0;
  private h = 0;
  cells: string[] = [];
  readonly ctx = new LedgerContext(this);
  get width(): number {
    return this.w;
  }
  set width(value: number) {
    this.w = value;
    this.cells = new Array<string>(this.w * this.h).fill('');
  }
  get height(): number {
    return this.h;
  }
  set height(value: number) {
    this.h = value;
    this.cells = new Array<string>(this.w * this.h).fill('');
  }
  getContext(): CanvasRenderingContext2D | null {
    return this.ctx as Partial<CanvasRenderingContext2D> as CanvasRenderingContext2D;
  }
}

class LedgerContext {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  /** 面を塗った回数（使い回しの効き目を回数で見る）。 */
  fills = 0;
  private m: Matrix = [1, 0, 0, 1, 0, 0];
  private path: { points: Point[]; closed: boolean }[] = [];
  private clipRect: readonly [number, number, number, number] | null = null;
  private pending: readonly [number, number, number, number] | null = null;
  private stack: { m: Matrix; clip: LedgerContext['clipRect'] }[] = [];

  constructor(private readonly surface: LedgerSurface) {}

  save(): void {
    this.stack.push({ m: this.m, clip: this.clipRect });
  }
  restore(): void {
    const top = this.stack.pop();
    if (top === undefined) return;
    this.m = top.m;
    this.clipRect = top.clip;
  }
  setTransform(...m: unknown[]): void {
    const [a, b, c, d, e, f] = m.map(Number);
    this.m = [a!, b!, c!, d!, e!, f!];
  }
  clearRect(): void {
    this.surface.cells.fill('');
  }
  beginPath(): void {
    this.path = [];
    this.pending = null;
  }
  moveTo(x: number, y: number): void {
    this.path.push({ points: [this.at(x, y)], closed: false });
  }
  lineTo(x: number, y: number): void {
    this.path[this.path.length - 1]!.points.push(this.at(x, y));
  }
  closePath(): void {
    this.path[this.path.length - 1]!.closed = true;
  }
  rect(x: number, y: number, w: number, h: number): void {
    const [x0, y0] = this.at(x, y);
    const [x1, y1] = this.at(x + w, y + h);
    this.pending = [x0, y0, x1, y1];
  }
  clip(): void {
    this.clipRect = this.pending;
  }
  fill(): void {
    this.fills += 1;
    this.paint(`fill:${this.fillStyle}`, (x, y) => {
      let inside = false;
      for (const { points: ring } of this.path) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
          const [xi, yi] = ring[i]!;
          const [xj, yj] = ring[j]!;
          if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        }
      }
      return inside;
    });
  }
  stroke(): void {
    const reach = (this.lineWidth / 2) * this.m[0];
    this.paint(`stroke:${this.strokeStyle}`, (x, y) =>
      this.path.some(({ points, closed }) =>
        points.some(
          (a, i) =>
            (closed || i + 1 < points.length) &&
            distanceToSegment([x, y], a, points[(i + 1) % points.length]!) <= reach,
        ),
      ),
    );
  }
  drawImage(source: unknown, dx: number, dy: number): void {
    if (!(source instanceof LedgerSurface)) throw new Error('drawImage: source is not a layer');
    if (!Number.isInteger(dx) || !Number.isInteger(dy)) throw new Error('drawImage: layer shifted by a fraction of a pixel');
    const { width, height, cells } = this.surface;
    const before = source === this.surface ? [...cells] : source.cells;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (x - dx < 0 || y - dy < 0 || x - dx >= source.width || y - dy >= source.height) continue;
        cells[y * width + x] += before[(y - dy) * source.width + (x - dx)]!;
      }
    }
  }

  private at(x: number, y: number): Point {
    return [this.m[0] * x + this.m[4], this.m[3] * y + this.m[5]];
  }
  private paint(mark: string, covers: (x: number, y: number) => boolean): void {
    const { width, height, cells } = this.surface;
    const [x0, y0, x1, y1] = this.clipRect ?? [0, 0, width, height];
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        if (covers(x + 0.5, y + 0.5)) cells[y * width + x] += `|${mark}`;
      }
    }
  }
}

export function distanceToSegment([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

/** 同じ描く列を、層を使わない描画（`plain`）と使う描画（`reused`）へ渡す組。 */
export function rendererPair(viewport: Viewport): {
  readonly plain: LedgerSurface;
  readonly reused: LedgerSurface;
  readonly layers: LedgerSurface[];
  readonly draw: (camera: Camera, primitives: readonly DrawPrimitive[]) => void;
} {
  const plain = new LedgerSurface();
  const reused = new LedgerSurface();
  const layers: LedgerSurface[] = [];
  const a = new Canvas2DMapRenderer(plain, { viewport, createLayer: () => null });
  const b = new Canvas2DMapRenderer(reused, {
    viewport,
    createLayer: () => {
      const layer = new LedgerSurface();
      layers.push(layer);
      return layer as CanvasSurface as LayerSurface;
    },
  });
  return {
    plain,
    reused,
    layers,
    draw: (camera, primitives) => {
      for (const r of [a, b]) {
        r.setCamera(camera);
        r.drawBatch({ primitives });
      }
    },
  };
}
