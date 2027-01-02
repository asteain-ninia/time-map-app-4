// 面情報の名前の置き方（`name-placement`）を、地図の操作を止めずに少しずつ計算し、結果を覚えておく。
//
// 計算は 1 件で数 ms から数十 ms かかるので、描画の中では行わない。描画のたびに、画面に出ている面の名前を
// 頼んでもらい、まだ計算していないものを、描画の合間に短い枠で進める。頼まれなくなった計算は捨てる。
//
// 結果は、形の座標と名前の文字をキーにして覚える。見ている年を変えて戻しても、改名だけの歴史の錨をまたいでも、
// 形と名前が同じなら計算し直さない。

import type { GeoMultiPolygon } from '../domain/geometry/types';
import { WORLD_RING_KIND, type WorldArea } from '../domain/world-ring/world-ring';

import { GLYPH_CLEARANCE } from './name-curve';
import { isBlankName, splitGlyphs } from './name-lines';
import { placeName, type NamePlacement, type PlacedName } from './name-placement';

/** 1 回に計算へ使う時間（ms）。1 コマ 16ms の残りを、描画と操作に空けておく。 */
const SLICE_MS = 5;
/** できた名前を描き直してもらう間隔（ms）。 */
const REPAINT_INTERVAL_MS = 100;
/** 覚えておく結果の数の目安。画面に出ている名前がこれより多いあいだは、その分も覚えておく。 */
const MAX_REMEMBERED = 3000;

export interface NameRequest {
  readonly id: string;
  readonly shape: GeoMultiPolygon;
  readonly world?: WorldArea;
  readonly name: string;
}

export interface NamePlannerOptions {
  /** `run` を `delayMs` 後に 1 回呼ぶ。返り値を呼ぶと取り消す。 */
  readonly schedule: (run: () => void, delayMs: number) => () => void;
  /** 経過時間を測る時計（ms）。 */
  readonly now: () => number;
  /** 新しい名前を描けるようになったときに呼ぶ。 */
  readonly onReady: () => void;
}

/** 覚えた結果。`minFontDeg` は、計算したときに求めた字の大きさの下限。 */
interface Result {
  readonly placement: NamePlacement;
  readonly minFontDeg: number;
  /** 最後に使ったコマの番号。 */
  usedAt: number;
}

/** 地物の、最後に描いた置き方。 */
interface Shown {
  readonly name: string;
  readonly placed: PlacedName;
  usedAt: number;
}

interface Wanted {
  readonly key: string;
  readonly shape: GeoMultiPolygon;
  readonly world?: WorldArea;
  readonly name: string;
  readonly minFontDeg: number;
  /** 置ける字の大きさの目安（度）。大きいものから計算する。 */
  readonly roughFontDeg: number;
}

/** 形ごとに 1 度だけ調べる値。 */
interface ShapeFacts {
  readonly fingerprint: string;
  /** どう置いても字がこれより大きくなることはない値（度）。囲む長方形の短い辺から求める。 */
  readonly fontLimitDeg: number;
}

const shapeFactsCache = new WeakMap<GeoMultiPolygon, ShapeFacts>();

function shapeFacts(shape: GeoMultiPolygon): ShapeFacts {
  const known = shapeFactsCache.get(shape);
  if (known !== undefined) return known;
  const numbers: number[] = [];
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const piece of shape) {
    numbers.push(piece.length);
    for (const ring of piece) {
      numbers.push(ring.length);
      for (const { lon, lat } of ring) {
        numbers.push(lon, lat);
        minLon = Math.min(minLon, lon);
        maxLon = Math.max(maxLon, lon);
        minLat = Math.min(minLat, lat);
        maxLat = Math.max(maxLat, lat);
      }
    }
  }
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const word of new Uint32Array(new Float64Array(numbers).buffer)) {
    a = Math.imul(a ^ word, 0x01000193);
    b = Math.imul(b ^ (word + (b >>> 13)), 0x5bd1e995);
  }
  const facts = {
    fingerprint: `${String(numbers.length)}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`,
    fontLimitDeg: Math.max(0, Math.min(maxLon - minLon, maxLat - minLat)) / (2 * GLYPH_CLEARANCE),
  };
  shapeFactsCache.set(shape, facts);
  return facts;
}

// 同じ座標の範囲でも、一周の片と普通の片では穴の扱いが違う。形と同様に初回だけ調べる。
const worldKeys = new WeakMap<WorldArea, string>();
function worldKindKey(world: WorldArea | undefined): string {
  if (world === undefined) return '';
  const known = worldKeys.get(world);
  if (known !== undefined) return known;
  const key = world.map(({ outer, holes }) => [outer, ...holes].map((ring) =>
    ring.kind === WORLD_RING_KIND.Circling ? ring.poleSide : ring.kind).join(',')).join(';');
  worldKeys.set(world, key);
  return key;
}

/** 形の座標と、一周する輪の種類が同じなら同じになるキー。 */
export function landKey(shape: GeoMultiPolygon, world: WorldArea | undefined): string {
  return `${shapeFacts(shape).fingerprint}/${worldKindKey(world)}`;
}

export class NamePlanner {
  /** 結果。使った順に並べ、古いものから捨てる。 */
  private readonly results = new Map<string, Result>();
  /** 地物ごとの、最後に描いた置き方。使った順に並べる。形が変わったあと、計算が終わるまで代わりに描く。 */
  private readonly lastShown = new Map<string, Shown>();
  private frame = 0;
  private wanted = new Map<string, Wanted>();
  private queue: Wanted[] = [];
  private current: { readonly item: Wanted; readonly steps: Generator<void, NamePlacement> } | null = null;
  private cancelTimer: (() => void) | null = null;
  private unpainted = false;
  private lastRepaint = -Infinity;

  constructor(private readonly options: NamePlannerOptions) {}

  /** 1 コマの始まり。前のコマで頼まれた分は忘れる。 */
  beginFrame(): void {
    this.frame += 1;
    this.wanted = new Map();
  }

  /**
   * 名前の配置を返す。文字の大きさが `minFontDeg` に満たない土地と、まだ計算していない土地では
   * null。形が変わって計算し直している間は、同じ地物の同じ名前の直前の配置を返す。
   */
  placementOf({ id, shape, name, world }: NameRequest, minFontDeg: number): PlacedName | null {
    const { fontLimitDeg } = shapeFacts(shape);
    if (isBlankName(name) || fontLimitDeg < minFontDeg) return null;
    const key = `${landKey(shape, world)}/${name}`;
    const result = this.results.get(key);
    // 置けなかった土地は、前より小さい字を許すときだけ計算し直す。
    if (
      result !== undefined &&
      (result.placement.kind === 'placed' ||
        result.placement.largestFontDeg < minFontDeg ||
        result.minFontDeg <= minFontDeg)
    ) {
      const { placement } = result;
      this.remember(this.results, key, result);
      if (placement.kind !== 'placed') {
        this.lastShown.delete(id);
        return null;
      }
      this.remember(this.lastShown, id, { name, placed: placement.name, usedAt: this.frame });
      return placement.name;
    }
    this.wanted.set(key, {
      key,
      shape,
      ...(world === undefined ? {} : { world }),
      name,
      minFontDeg,
      roughFontDeg: Math.min(fontLimitDeg, (4 * fontLimitDeg) / splitGlyphs(name).length),
    });
    const last = this.lastShown.get(id);
    if (last?.name !== name) return null;
    this.remember(this.lastShown, id, last);
    return last.placed;
  }

  /** 1 フレームの終わり。頼まれた計算を、大きく見える名前から進める。`paused` なら次のフレームまで待つ。 */
  endFrame(paused: boolean): void {
    if (this.current !== null && !this.wanted.has(this.current.item.key)) this.current = null;
    const running = this.current?.item.key;
    this.queue = [...this.wanted.values()]
      .filter((item) => item.key !== running)
      .sort((p, q) => p.roughFontDeg - q.roughFontDeg);
    if (paused) this.stopTimer();
    else if (this.hasWork()) this.startTimer();
  }

  /** 頼まれた計算が残っていないか。 */
  get idle(): boolean {
    return !this.hasWork();
  }

  dispose(): void {
    this.stopTimer();
    this.queue = [];
    this.current = null;
  }

  private hasWork(): boolean {
    return this.current !== null || this.queue.length > 0;
  }

  private startTimer(): void {
    this.cancelTimer ??= this.options.schedule(() => {
      this.cancelTimer = null;
      this.runSlice();
    }, 0);
  }

  private stopTimer(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private runSlice(): void {
    const { now } = this.options;
    const end = now() + SLICE_MS;
    while (now() < end) {
      if (this.current === null) {
        const item = this.queue.pop();
        if (item === undefined) break;
        this.current = { item, steps: placeName(item.shape, item.name, item.minFontDeg, item.world) };
      }
      const step = this.current.steps.next();
      if (step.done !== true) continue;
      const { key, minFontDeg } = this.current.item;
      this.remember(this.results, key, { placement: step.value, minFontDeg, usedAt: this.frame });
      this.current = null;
      this.unpainted = true;
    }
    if (this.hasWork()) this.startTimer();
    if (this.unpainted && (!this.hasWork() || now() - this.lastRepaint >= REPAINT_INTERVAL_MS)) {
      this.unpainted = false;
      this.lastRepaint = now();
      this.options.onReady();
    }
  }

  /**
   * 使用順の末尾に置き、多すぎれば古いものから捨てる。このフレームと直前のフレームで使ったものは捨てない。
   * 捨てると、画面に出ている名前どうしが場所を取り合い、再計算が終わらない。
   */
  private remember<T extends { usedAt: number }>(known: Map<string, T>, key: string, value: T): void {
    value.usedAt = this.frame;
    known.delete(key);
    known.set(key, value);
    for (const [oldest, { usedAt }] of known) {
      if (known.size <= MAX_REMEMBERED || usedAt >= this.frame - 1) break;
      known.delete(oldest);
    }
  }
}
