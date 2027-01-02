// 土地の形に合わせて置いた名前を、Canvas 2D に描く。
//
// 大きな字に縁取りを付けて 1 字ずつ回して描くと、画面いっぱいの名前で 1 コマに 10ms を超える。そこで名前を
// 1 つずつ別の下地に描いておき、地図を動かすあいだは写すだけにする。倍率が変わっているあいだは前の絵を
// 伸び縮みさせ、止まってから、決めた時間の枠の中で描き直す。

import type { CreateLayer, LayerSurface } from './canvas2d-renderer';
import type { PlacedNamePrimitive } from './map-renderer';
import type { PlacedName } from './name-placement';

const NAME_FONT = '"Yu Mincho", "BIZ UDPMincho", "Hiragino Mincho ProN", "Noto Serif CJK JP", serif';

/** 1 コマで絵を描き直す時間の枠（ms）。面や背景地図を描く時間は含めない。 */
const REDRAW_BUDGET_MS = 4;
/** これより大きい絵は持たず、地図に直接描く（画素数）。 */
const MAX_SPRITE_PIXELS = 3_000_000;
/** 保持する画像の合計の上限（画素数）。見えている名前だけで超えるときは、収まらない名前を地図に直接描く。 */
const MAX_TOTAL_PIXELS = 16_000_000;

interface Sprite {
  readonly name: PlacedName;
  readonly surface: LayerSurface;
  readonly fontPx: number;
  readonly fill: string;
  readonly halo: string;
  readonly dpr: number;
  readonly pixels: number;
  /** 名前のまん中の、絵の中での位置（物理ピクセル）。 */
  readonly originX: number;
  readonly originY: number;
  /** 最後に使ったコマの番号。 */
  usedAt: number;
}

/** 縁取りの太さ（CSS px）。小さい字で太いままだと、画の間が縁取りで埋まって読めない。 */
function haloWidth(fontPx: number): number {
  return Math.max(fontPx < 18 ? 1.2 : 1.6, fontPx / 14);
}

/** 名前の中央を物理ピクセルの (`x`, `y`) に合わせて、1 字ずつ描く。縁取りをすべて描いてから字を重ねる。 */
function drawGlyphs(ctx: CanvasRenderingContext2D, p: PlacedNamePrimitive, x: number, y: number, dpr: number): void {
  const { fontPx, name } = p;
  ctx.font = `700 ${String(fontPx)}px ${NAME_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = haloWidth(fontPx);
  ctx.strokeStyle = p.halo;
  ctx.fillStyle = p.fill;
  for (const pass of ['halo', 'fill'] as const) {
    for (const g of name.glyphs) {
      const cos = Math.cos(g.angle) * dpr;
      const sin = Math.sin(g.angle) * dpr;
      const flip = g.mirrored ? -1 : 1;
      ctx.setTransform(cos, sin, -sin * flip, cos * flip, x + g.x * fontPx * dpr, y + g.y * fontPx * dpr);
      if (pass === 'halo') ctx.strokeText(g.text, 0, 0);
      else ctx.fillText(g.text, 0, 0);
    }
  }
  ctx.lineJoin = 'miter';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

export class NameSprites {
  /** 使った順に並べた絵。キーは、倍率で変わらない字の並び。 */
  private readonly sprites = new Map<PlacedName, Sprite>();
  private pixels = 0;
  private frame = 0;
  private zoom = 0;
  private settled = true;
  /** このフレームで画像を描き直してよい時刻の上限。最初に描き直すときに決めるので、どのフレームでも 1 つは進む。 */
  private deadline: number | null = null;
  private unfinished = false;

  constructor(
    private readonly createLayer: CreateLayer,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** 1 フレームの始まり。倍率が前のフレームと同じときだけ、大きさの合わない絵を描き直す。 */
  beginFrame(zoom: number): void {
    this.frame += 1;
    this.settled = zoom === this.zoom;
    this.zoom = zoom;
    this.deadline = null;
    this.unfinished = false;
  }

  /** このコマで描き切れず、もう 1 度描く必要があるか。 */
  get needsAnotherFrame(): boolean {
    return this.unfinished;
  }

  /** 名前を、まん中を (`x`, `y`)（CSS px）に合わせて描く。呼んだあとの変換行列は `dpr` 倍に戻る。 */
  draw(ctx: CanvasRenderingContext2D, p: PlacedNamePrimitive, x: number, y: number, dpr: number): void {
    const sprite = this.spriteFor(p, dpr);
    if (p.opacity !== undefined) ctx.globalAlpha = p.opacity;
    if (sprite === 'direct') {
      drawGlyphs(ctx, p, x * dpr, y * dpr, dpr);
    } else if (sprite !== null) {
      const scale = (p.fontPx * dpr) / (sprite.fontPx * sprite.dpr);
      const left = x * dpr - sprite.originX * scale;
      const top = y * dpr - sprite.originY * scale;
      // 大きさが合っていれば、画素の境目に合わせて写す。にじまず、いちばん速い。
      if (scale === 1) ctx.setTransform(1, 0, 0, 1, Math.round(left), Math.round(top));
      else ctx.setTransform(scale, 0, 0, scale, left, top);
      ctx.drawImage(sprite.surface, 0, 0);
    }
    if (p.opacity !== undefined) ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** 使う絵。直接描くときは `direct`、このコマでは描かないときは null。 */
  private spriteFor(p: PlacedNamePrimitive, dpr: number): Sprite | 'direct' | null {
    const old = this.sprites.get(p.uncapped);
    if (old !== undefined) {
      old.usedAt = this.frame;
      this.sprites.delete(p.uncapped);
      this.sprites.set(p.uncapped, old);
      const sameColor = old.fill === p.fill && old.halo === p.halo;
      if (sameColor && old.name === p.name && old.fontPx === p.fontPx && old.dpr === dpr) return old;
      if (sameColor && !this.settled) {
        this.unfinished = true;
        return old;
      }
    }
    const margin = haloWidth(p.fontPx);
    const { left, right, top, bottom } = p.name.extent;
    const width = Math.ceil(((right - left) * p.fontPx + 2 * margin) * dpr);
    const height = Math.ceil(((bottom - top) * p.fontPx + 2 * margin) * dpr);
    if (width * height > MAX_SPRITE_PIXELS || !this.makeRoom(width * height, old)) {
      if (old !== undefined) this.drop(p.uncapped, old);
      return 'direct';
    }
    this.deadline ??= this.now() + REDRAW_BUDGET_MS;
    if (this.now() >= this.deadline) {
      this.unfinished = true;
      return old ?? null;
    }
    const surface = old?.surface ?? this.createLayer(() => {
      this.sprites.clear();
      this.pixels = 0;
    });
    const ctx = surface?.getContext('2d') ?? null;
    if (surface === null || ctx === null) return 'direct';
    surface.width = width;
    surface.height = height;
    const sprite: Sprite = {
      name: p.name,
      surface,
      fontPx: p.fontPx,
      fill: p.fill,
      halo: p.halo,
      dpr,
      pixels: width * height,
      originX: (margin - left * p.fontPx) * dpr,
      originY: (margin - top * p.fontPx) * dpr,
      usedAt: this.frame,
    };
    drawGlyphs(ctx, p, sprite.originX, sprite.originY, dpr);
    this.pixels += sprite.pixels - (old?.pixels ?? 0);
    this.sprites.delete(p.uncapped);
    this.sprites.set(p.uncapped, sprite);
    return sprite;
  }

  /**
   * `pixels` の絵を持てるよう、使っていない絵を古いものから捨てる。`old` は、その絵に置き換わる絵。持てなければ false。
   *
   * このコマと前のコマで使った絵は捨てない。捨てると、見えている名前どうしが場所を取り合い、描き直しが止まらない。
   */
  private makeRoom(pixels: number, old: Sprite | undefined): boolean {
    const limit = MAX_TOTAL_PIXELS - pixels + (old?.pixels ?? 0);
    for (const [name, sprite] of this.sprites) {
      if (this.pixels <= limit) break;
      if (sprite.usedAt < this.frame - 1) this.drop(name, sprite);
    }
    return this.pixels <= limit;
  }

  private drop(name: PlacedName, sprite: Sprite): void {
    this.sprites.delete(name);
    this.pixels -= sprite.pixels;
  }
}
