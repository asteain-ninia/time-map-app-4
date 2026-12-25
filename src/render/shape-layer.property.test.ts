// 面の層（shape-layer）の検査: 絵を使い回したコマが、使い回さずに描いたコマと同じになること。
//
// 1 画素ずつ「何をどの順で塗ったか」を記録する小さな下地を使い、層を使う描画と使わない描画を、
// 同じコマの列で比べる。塗りは画素の中心が形の中にあるか、線は画素の中心からの距離で決める。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { Camera, Viewport } from './camera';
import { Canvas2DMapRenderer, type CanvasSurface, type LayerSurface } from './canvas2d-renderer';
import { FakeCanvasSurface } from './fake-canvas';
import type { DrawPrimitive, PolygonShapePrimitive } from './map-renderer';
import { shapeTouches } from './shape-layer';
import type { WorldPoint } from './vtransform';

type Point = readonly [number, number];
type Matrix = readonly [number, number, number, number, number, number];

/** 画素ごとに塗りの履歴を文字列で持つ下地。 */
class LedgerSurface implements CanvasSurface {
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
  private path: Point[][] = [];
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
    this.path.push([this.at(x, y)]);
  }
  lineTo(x: number, y: number): void {
    this.path[this.path.length - 1]!.push(this.at(x, y));
  }
  closePath(): void {}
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
    this.paint(`塗${this.fillStyle}`, (x, y) => {
      let inside = false;
      for (const ring of this.path) {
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
    this.paint(`線${this.strokeStyle}`, (x, y) =>
      this.path.some((ring) =>
        ring.some((a, i) => distance([x, y], a, ring[(i + 1) % ring.length]!) <= reach),
      ),
    );
  }
  drawImage(source: unknown, dx: number, dy: number): void {
    if (!(source instanceof LedgerSurface)) throw new Error('層ではない絵を写した');
    expect(Number.isInteger(dx) && Number.isInteger(dy)).toBe(true);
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

function distance([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

const VIEWPORT: Viewport = { widthCss: 24, heightCss: 16, devicePixelRatio: 1 };

/** 形の中身と参照を 1 対 1 にした面。`seed` が同じなら同じ参照を返す。 */
const PIECES = new Map<number, readonly (readonly (readonly WorldPoint[])[])[]>();
function shapeOf(seed: number, fill: string): PolygonShapePrimitive {
  let pieces = PIECES.get(seed);
  if (pieces === undefined) {
    const r = (k: number): number => {
      const v = Math.sin(seed * 127.1 + k * 311.7) * 43758.5453;
      return v - Math.floor(v);
    };
    const lon = r(0) * 380 - 190;
    const lat = r(1) * 120 - 60;
    const size = 3 + r(2) * 40;
    const ring = (scale: number): WorldPoint[] =>
      [0, 1, 2, 3, 4].map((k) => ({
        lon: lon + Math.cos((k * 2 * Math.PI) / 5) * size * scale * (0.6 + r(3 + k)),
        lat: lat + Math.sin((k * 2 * Math.PI) / 5) * size * scale * (0.6 + r(8 + k)),
      }));
    pieces = [[ring(1), ring(0.3)]];
    PIECES.set(seed, pieces);
  }
  return { kind: 'shape', pieces, fill, stroke: '縁', strokeWidthPx: 1 };
}

const EVERYTHING = { x: 0, y: 0, width: 24, height: 16 };

/** 本番の描く列と同じく、画面にかからない面を落とす。 */
function visible(shapes: readonly PolygonShapePrimitive[], camera: Camera, vp: Viewport): DrawPrimitive[] {
  const dpr = vp.devicePixelRatio;
  const screen = { x: 0, y: 0, width: EVERYTHING.width * dpr, height: EVERYTHING.height * dpr };
  return shapes.filter((s) => shapeTouches(s, camera, vp, screen));
}

function pair(viewport: Viewport): {
  readonly plain: LedgerSurface;
  readonly reused: LedgerSurface;
  readonly layers: LedgerSurface[];
  readonly draw: (camera: Camera, shapes: readonly PolygonShapePrimitive[], over?: DrawPrimitive[]) => void;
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
    draw: (camera, shapes, over = []) => {
      for (const r of [a, b]) {
        r.setCamera(camera);
        r.drawBatch({ primitives: [...visible(shapes, camera, viewport), ...over] });
      }
    },
  };
}

type Step =
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number }
  | { readonly kind: 'zoom'; readonly factor: number }
  | { readonly kind: 'remove' | 'swap' | 'recolor' | 'reshape'; readonly at: number }
  | { readonly kind: 'add'; readonly at: number; readonly seed: number }
  | { readonly kind: 'repaint' };

const at = fc.nat({ max: 20 });
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 8, arbitrary: fc.record({ kind: fc.constant('pan' as const), dx: fc.integer({ min: -9, max: 9 }), dy: fc.integer({ min: -6, max: 6 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('pan' as const), dx: fc.double({ min: -9, max: 9, noNaN: true }), dy: fc.constant(0.37) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('zoom' as const), factor: fc.constantFrom(0.8, 1.25) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constantFrom('remove' as const, 'swap' as const, 'recolor' as const, 'reshape' as const), at }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('add' as const), at, seed: fc.integer({ min: 100, max: 199 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('repaint' as const) }) },
);

function applyStep(
  s: Step,
  camera: Camera,
  shapes: readonly PolygonShapePrimitive[],
  viewport: Viewport,
): { camera: Camera; shapes: readonly PolygonShapePrimitive[] } {
  const scale = camera.zoom * viewport.devicePixelRatio;
  const next = [...shapes];
  const i = 'at' in s && shapes.length > 0 ? s.at % shapes.length : 0;
  const picked = next[i];
  switch (s.kind) {
    case 'pan':
      return {
        shapes,
        camera: { ...camera, centerLon: camera.centerLon - s.dx / scale, centerLat: camera.centerLat + s.dy / scale },
      };
    case 'zoom':
      return { shapes, camera: { ...camera, zoom: camera.zoom * s.factor } };
    case 'repaint':
      return { shapes, camera };
    case 'add':
      next.splice(i, 0, shapeOf(s.seed, `色${s.seed}`));
      return { shapes: next, camera };
    default:
      if (picked === undefined) return { shapes, camera };
  }
  if (s.kind === 'remove') next.splice(i, 1);
  else if (s.kind === 'recolor') next[i] = { ...picked, fill: `${picked.fill}'` };
  else if (s.kind === 'reshape') next[i] = shapeOf(200 + i, picked.fill);
  else next.push(...next.splice(i, 1));
  return { shapes: next, camera };
}

const SHAPES = Array.from({ length: 12 }, (_, i) => shapeOf(i, `色${i}`));

describe('面の層: 使い回したコマは、使い回さずに描いたコマと同じ', () => {
  it('地図の移動・拡大縮小・面の追加と削除と入れ替えを、どの順に混ぜても同じ絵になる', () => {
    fc.assert(
      fc.property(
        fc.array(step, { minLength: 3, maxLength: 14 }),
        fc.constantFrom(1, 1.25, 1.5, 2),
        fc.constantFrom(0.09, 0.4, 1.1),
        (steps, devicePixelRatio, zoom) => {
          const viewport = { ...VIEWPORT, devicePixelRatio };
          const p = pair(viewport);
          let state = {
            camera: { centerLon: 3.21, centerLat: -1.37, zoom } as Camera,
            shapes: SHAPES as readonly PolygonShapePrimitive[],
          };
          p.draw(state.camera, state.shapes);
          for (const s of steps) {
            state = applyStep(s, state.camera, state.shapes, viewport);
            p.draw(state.camera, state.shapes);
            expect(p.reused.cells).toEqual(p.plain.cells);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe('面の層: 塗り直す回数', () => {
  const START: Camera = { centerLon: 0, centerLat: 0, zoom: 0.4 };
  const panned = (dx: number, dy = 0): Camera => ({
    ...START,
    centerLon: START.centerLon - dx / START.zoom,
    centerLat: START.centerLat + dy / START.zoom,
  });
  const layerFills = (layers: readonly LedgerSurface[]): number =>
    layers.reduce((n, l) => n + l.ctx.fills, 0);

  it('カメラだけが動くコマでは、新しく見えた帯にかかる面だけを描く', () => {
    const p = pair(VIEWPORT);
    p.draw(panned(0), SHAPES);
    p.draw(panned(1), SHAPES);
    const direct = p.reused.ctx.fills;
    const built = layerFills(p.layers);
    p.draw(panned(3), SHAPES);
    const strip = { x: 0, y: 0, width: 2, height: 16 };
    const inStrip = SHAPES.filter((s) => shapeTouches(s, panned(3), VIEWPORT, strip)).length;
    expect(inStrip).toBeLessThan(SHAPES.length);
    // 地図のキャンバスへは塗らず、層には帯の分だけ塗る（1 面を ±360° の複製で 2 度塗ることはある）。
    expect(p.reused.ctx.fills).toBe(direct);
    expect(layerFills(p.layers) - built).toBeLessThanOrEqual(inStrip * 2);
  });

  it('カメラも面も変わらない描き直し（頂点の印や下書きだけの変化）では、面を塗らない', () => {
    const p = pair(VIEWPORT);
    p.draw(START, SHAPES);
    p.draw(START, SHAPES);
    const before = p.reused.ctx.fills + layerFills(p.layers);
    p.draw(START, SHAPES);
    expect(p.reused.ctx.fills + layerFills(p.layers)).toBe(before);
    expect(p.reused.cells).toEqual(p.plain.cells);
  });

  it('画素の端数は、層を全部描いたときから数える（許した誤差をコマごとに積まない）', () => {
    const p = pair(VIEWPORT);
    p.draw(panned(0), SHAPES);
    p.draw(panned(0), SHAPES);
    const direct = p.reused.ctx.fills;
    // 1 コマの端数 0.003 画素は許す誤差（1/256）の内側だが、2 コマで外へ出る。
    p.draw(panned(1.003), SHAPES);
    expect(p.reused.ctx.fills).toBe(direct);
    p.draw(panned(2.006), SHAPES);
    expect(p.reused.ctx.fills).toBeGreaterThan(direct);
  });

  it('拡大縮小の続くコマでは層を作らない', () => {
    const p = pair(VIEWPORT);
    for (let i = 0; i < 5; i += 1) p.draw({ ...START, zoom: START.zoom * 1.1 ** i }, SHAPES);
    expect(p.layers).toHaveLength(0);
  });

  it('下地の中身が失われたら、次のコマは直接描く', () => {
    let lost = (): void => undefined;
    const surface = new FakeCanvasSurface();
    const layer = new LedgerSurface();
    const r = new Canvas2DMapRenderer(surface, {
      viewport: VIEWPORT,
      camera: START,
      createLayer: (onLost) => {
        lost = onLost;
        return layer as CanvasSurface as LayerSurface;
      },
    });
    const draw = (): number => {
      const before = surface.ctx.fills.length;
      r.drawBatch({ primitives: visible(SHAPES, START, VIEWPORT) });
      return surface.ctx.fills.length - before;
    };
    expect(draw()).toBeGreaterThan(0);
    expect(draw()).toBe(0);
    lost();
    expect(draw()).toBeGreaterThan(0);
  });
});
