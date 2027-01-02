// 地図が止まってから、面情報の名前を、画面に見えている土地に合わせて置き直す。
//
// 拡大・縮小・移動の途中は、選んである置き方を変えない。止まって少し後に、見えている土地での置き
// 方を描画の合間に計算し、名前が画面からはみ出しているときと、字をはっきり大きくできるときだけ、
// 全部の名前を一度に替える。替えるときは、前の名前と溶け替える。土地が減って字が外へ出た
// 名前だけは、待たずに替える。
//
// 同じ画面で出した答えは覚えておく。前の置き方を保つかどうかは、そこへ来るまでの経路で変わるので、
// 覚えていないと、同じ所へ戻ったときに違う見え方になる。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';
import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';
import type { WorldArea } from '../domain/world-ring/world-ring';

import type { Camera, Viewport } from './camera';
import { viewportWorldRect } from './feature-layer';
import {
  drawnName,
  isArchipelago,
  NAME_LAYOUT,
  namePlacementBounds,
  PLACED_NAME_MAX_FONT_PX,
  PLACED_NAME_MIN_FONT_PX,
  placedNameBox,
  placeName,
  shrunkName,
  type NamePlacement,
  type PlacedName,
} from './name-placement';
import { landKey, type NameRequest } from './name-planner';
import { mayHaveVisibleNameLand, nameFitsView } from './visible-area-name';
import type { WorldRect } from './visible-extent';
import { clipLand } from './visible-land';
import type { WorldPoint } from './vtransform';

/** 地図が止まってから、置き直しの計算を始めるまでの時間（ms）。 */
export const NAME_SETTLE_MS = 250;
/** 前の名前と溶け替える時間（ms）。 */
export const NAME_FADE_MS = 250;
/** 字がこの倍率以上に大きくなるなら、画面に収まっている名前も替える。 */
const CLEARLY_LARGER = 1.2;
/** 名前全体の傾きがこれより違えば、違う形とみなす（ラジアン）。 */
const CLEARLY_TURNED = (15 * Math.PI) / 180;
/** 見えている土地とみなす範囲の、画面の端からの余白（CSS px）。右下の拡大・縮小のボタンと、下の縮尺を避ける。 */
const VIEW_MARGIN_PX = { left: 12, right: 60, top: 12, bottom: 40 };
/** 置き直した名前の縁取りと画面の端の間に、最低限あける幅（CSS px）。止まった後に少し動かしただけでは、また替えない。 */
const EDGE_MARGIN_PX = 10;
/** 字が掛かったら替える穴の、画面の上での幅の下限（CSS px）。これより細い穴は、置き方の計算でも避けないことがある。 */
const CLEAR_HOLE_PX = 60;
/** 1 回の枠で計算に使う時間（ms）。 */
const SLICE_MS = 5;
/** フェードによる切り替えの間の、再描画の間隔（ms）。実際の間隔は、描画の上限に合わせて決まる。 */
const FADE_STEP_MS = 8;
/** 答えを覚えておく画面の数。 */
const REMEMBERED_VIEWS = 32;

/** 画面に描く名前。溶け替えの間は、1 つの地物に 2 つある。 */
export interface ShownName {
  readonly name: PlacedName;
  /** 1 未満なら、溶け替えの途中。 */
  readonly opacity: number;
  /** 消えていく側。ほかの名前との重なりの判定に入れない。 */
  readonly leaving: boolean;
}

interface Land {
  readonly key: string;
  readonly shape: GeoMultiPolygon;
  readonly world: WorldArea | undefined;
}

/** 名前を描こうとしている地物。`whole` は、土地全体に合わせた置き方。 */
interface Candidate extends Land {
  readonly label: string;
  readonly whole: PlacedName;
}

/** 選んだ置き方。`fitted` が null なら描かない。`whole` は、土地全体に合わせた置き方をそのまま使う。 */
type Choice =
  | { readonly kind: 'whole' }
  | { readonly kind: 'fitted'; readonly name: PlacedName }
  | { readonly kind: 'hidden' };

const WHOLE: Choice = { kind: 'whole' };
const HIDDEN: Choice = { kind: 'hidden' };

interface Chosen {
  readonly key: string;
  readonly label: string;
  readonly choice: Choice;
}

/** 答えと、答えを出したときの土地全体の置き方。どちらかが変われば答えを出し直す。 */
interface Answer {
  readonly key: string;
  readonly whole: PlacedName;
  readonly choice: Choice;
}

interface Settled {
  readonly zoom: number;
  readonly view: WorldRect;
}

export interface NameReselectorOptions {
  /** `run` を `delayMs` 後に 1 回呼ぶ。返り値を呼ぶと取り消す。 */
  readonly schedule: (run: () => void, delayMs: number) => () => void;
  readonly now: () => number;
  /** 描き直しを頼む。 */
  readonly repaint: () => void;
  /** 動きを減らす設定か。そのときは溶け替えずに、一度に替える。 */
  readonly reducedMotion: () => boolean;
}

export class NameReselector {
  private candidates = new Map<string, Candidate>();
  private readonly chosen = new Map<string, Chosen>();
  private readonly fades = new Map<string, { readonly from: PlacedName | null; readonly start: number }>();
  /** 画面ごとの答え。使った順に並べる。 */
  private readonly views = new Map<string, Map<string, Answer>>();
  /** 置き方を決めた土地。`whole` も、新しい形の計算が済むまでは、前の形の置き方のことがある。 */
  private readonly landOf = new WeakMap<PlacedName, Land>();
  private viewKey = '';
  private zoom = 0;
  private settled: Settled | null = null;
  private job: Generator<void, void> | null = null;
  private cancelTimer: (() => void) | null = null;
  private cancelFade: (() => void) | null = null;
  private time = 0;

  constructor(private readonly options: NameReselectorOptions) {}

  /** 1 フレームの始まり。カメラか画面の大きさが変わっていれば、停止するのを待ち直す。 */
  beginFrame(camera: Camera, viewport: Viewport): void {
    this.time = this.options.now();
    this.candidates = new Map();
    const { zoom } = camera;
    this.zoom = zoom;
    // 拡大して戻したときの端数の違いは、同じ画面とみなす。
    const key = [
      Math.round(Math.log(zoom) * 1e5), Math.round(camera.centerLon * zoom), Math.round(camera.centerLat * zoom),
      viewport.widthCss, viewport.heightCss,
    ].join('/');
    if (key === this.viewKey) return;
    this.viewKey = key;
    this.settled = zoom > 0 && Number.isFinite(zoom) && viewport.widthCss > 0 && viewport.heightCss > 0
      ? { zoom, view: viewportWorldRect(camera, viewport) } : null;
    this.stop();
  }

  /** この地物に描く名前。`whole` は、土地全体に合わせた置き方。 */
  shown({ id, shape, world, name: label }: NameRequest, whole: PlacedName): readonly ShownName[] {
    const land: Land = { key: landKey(shape, world), shape, world };
    this.candidates.set(id, { ...land, label, whole });
    if (!this.landOf.has(whole)) this.landOf.set(whole, land);
    const chosen = this.chosen.get(id);
    if (chosen !== undefined && chosen.label !== label) {
      this.chosen.delete(id);
      this.fades.delete(id);
    } else if (chosen?.choice.kind === 'fitted' && this.strayed(chosen.choice.name, land)) {
      // 隣の土地の上に残さないよう、止まるのを待たずに土地全体の置き方へ替える。
      this.chosen.set(id, { key: land.key, label, choice: WHOLE });
      this.fades.delete(id);
    }
    const from = this.fades.get(id)?.from ?? null;
    if (from !== null && this.strayed(from, land)) this.fades.delete(id);
    const name = this.current(id, whole, land);
    const fade = this.fades.get(id);
    const passed = fade === undefined ? 1 : (this.time - fade.start) / NAME_FADE_MS;
    if (fade === undefined || passed >= 1) {
      this.fades.delete(id);
      return name === null ? [] : [{ name, opacity: 1, leaving: false }];
    }
    const t = Math.max(0, passed);
    const opacity = t * t * (3 - 2 * t);
    return [
      ...(fade.from === null ? [] : [{ name: fade.from, opacity: 1 - opacity, leaving: true }]),
      ...(name === null ? [] : [{ name, opacity, leaving: false }]),
    ];
  }

  /** 1 フレームの終わり。`paused`（頂点や面を引いているあいだ）なら、置き直しを始めない。 */
  endFrame(paused: boolean): void {
    for (const id of this.fades.keys()) if (!this.candidates.has(id)) this.fades.delete(id);
    if (this.fades.size > 0) {
      this.cancelFade ??= this.options.schedule(() => {
        this.cancelFade = null;
        this.options.repaint();
      }, FADE_STEP_MS);
    }
    if (paused) this.stop();
    else if (this.job === null && this.cancelTimer === null && this.unanswered().length > 0) {
      this.cancelTimer = this.options.schedule(() => {
        this.cancelTimer = null;
        this.job = this.reselect();
        this.runSlice();
      }, NAME_SETTLE_MS);
    }
  }

  /** 置き直しも溶け替えも残っていないか。 */
  get idle(): boolean {
    return this.job === null && this.cancelTimer === null && this.fades.size === 0;
  }

  dispose(): void {
    this.stop();
    this.cancelFade?.();
    this.cancelFade = null;
  }

  private stop(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.job = null;
  }

  private current(id: string, whole: PlacedName, land: Land): PlacedName | null {
    const choice = this.chosen.get(id)?.choice ?? WHOLE;
    if (choice.kind === 'whole') return this.strayed(whole, land) ? null : whole;
    return choice.kind === 'hidden' ? null : choice.name;
  }

  /**
   * 前の形で決めた名前の字が、形が変わったせいで土地の外へ出たか。島の間の海や細い穴に掛かっていた字は、
   * 決めたときから外にあるので数えない。
   */
  private strayed(name: PlacedName, land: Land): boolean {
    const made = this.landOf.get(name);
    if (made === undefined || made.key === land.key) return false;
    const { lon, lat } = name.at;
    const { name: { glyphs }, fontPx } = drawnName(name, this.zoom);
    const fontDeg = fontPx / this.zoom;
    const off = pointsOffLand(glyphs.map((g) => ({ lon: lon + g.x * fontDeg, lat: lat - g.y * fontDeg })), land);
    return off.length > 0 && pointsOffLand(off, made).length < off.length;
  }

  /** この画面での答えがまだ無い地物。 */
  private unanswered(): readonly (readonly [string, Candidate])[] {
    if (this.settled === null) return [];
    const answers = this.views.get(this.viewKey);
    return [...this.candidates].filter(([id, { key, whole }]) => {
      const answer = answers?.get(id);
      if (answer?.key !== key || answer.whole !== whole) return true;
      const chosen = this.chosen.get(id);
      // 前にこの画面で出した答えと、いま描いている名前が違う。
      return chosen === undefined ? answer.choice.kind !== 'whole' : chosen.choice !== answer.choice || chosen.key !== key;
    });
  }

  private runSlice(): void {
    const { now, repaint, schedule } = this.options;
    const end = now() + SLICE_MS;
    while (this.job !== null && now() < end) if (this.job.next().done === true) this.job = null;
    if (this.job === null) repaint();
    else {
      this.cancelTimer = schedule(() => {
        this.cancelTimer = null;
        this.runSlice();
      }, 0);
    }
  }

  /** この画面での結果をすべての地物について出してから、一度に切り替える。ばらばらに切り替えると落ち着かない。 */
  private *reselect(): Generator<void, void> {
    const { settled, candidates } = this;
    if (settled === null) return;
    const known = this.views.get(this.viewKey) ?? new Map<string, Answer>();
    const answers: [string, Candidate, Choice][] = [];
    for (const [id, candidate] of this.unanswered()) {
      const { key, whole } = candidate;
      const answer = known.get(id);
      const chosen = this.chosen.get(id);
      const choice = answer?.key === key && answer.whole === whole
        ? answer.choice
        : yield* chooseName(candidate, chosen, settled);
      answers.push([id, candidate, choice]);
      yield;
    }
    const start = this.options.now();
    const instant = this.options.reducedMotion();
    for (const [id, candidate, choice] of answers) {
      const { key, label, shape, world, whole } = candidate;
      const from = this.current(id, whole, candidate);
      this.chosen.set(id, { key, label, choice });
      known.set(id, { key, whole, choice });
      if (choice.kind === 'fitted') this.landOf.set(choice.name, { key, shape, world });
      if (!instant && this.current(id, whole, candidate) !== from) this.fades.set(id, { from, start });
    }
    // 画面にない地物の置き方は破棄し、次に表示されたときは土地全体の置き方から始める。
    for (const id of this.chosen.keys()) if (!candidates.has(id)) this.chosen.delete(id);
    this.views.delete(this.viewKey);
    this.views.set(this.viewKey, known);
    for (const oldest of this.views.keys()) {
      if (this.views.size <= REMEMBERED_VIEWS) break;
      this.views.delete(oldest);
    }
  }
}

/** 描いたときの様子。 */
interface Look {
  readonly fontPx: number;
  /** 名前の全部が画面に入っているか。 */
  readonly fits: boolean;
  /**
   * 字が上限の大きさで、土地に合わせた本来の大きさでは画面に収まらない、傾けた・曲げた・縦書きの名前か。
   * 形を決めた土地が画面からはみ出しているので、いま見えている土地には合わない。
   */
  readonly outgrown: boolean;
}

function lookOf(name: PlacedName, { zoom, view }: Settled): Look {
  const { name: drawn, fontPx } = drawnName(name, zoom);
  return {
    fontPx,
    fits: nameFitsView(name.at, placedNameBox(drawn, fontPx), view, zoom),
    outgrown: !isPlain(name) && name.fontDeg * zoom > PLACED_NAME_MAX_FONT_PX &&
      !nameFitsView(name.at, placedNameBox(name, name.fontDeg * zoom), view, zoom),
  };
}

function* chooseName(candidate: Candidate, chosen: Chosen | undefined, settled: Settled): Generator<void, Choice> {
  const { shape, world, whole, label, key } = candidate;
  const { zoom, view } = settled;
  if (!mayHaveVisibleNameLand(shape, view)) return WHOLE;
  const wholeLook = lookOf(whole, settled);
  if (wholeLook.fits && landInView(shape, view)) return WHOLE;

  const land = clipLand(shape, world, visibleWindow(settled, whole.at.lon));
  yield;
  const good = (name: PlacedName, look: Look): boolean => look.fits && !coversHole(name, land, settled);
  const wholeGood = good(whole, wholeLook);
  const now = chosen?.choice ?? WHOLE;
  // 土地の形が変わったあとの前の置き方は、いまの土地の上にあるとは限らない。
  const before = now.kind === 'fitted' && chosen?.key === key ? now.name : now.kind === 'whole' ? whole : null;
  const beforeLook = before === null ? null : lookOf(before, settled);
  const beforeGood = before !== null && beforeLook !== null && good(before, beforeLook);
  // 見えている土地は土地全体より狭いので、土地全体に合わせた名前より字は大きくならない。
  if (beforeGood && !beforeLook.outgrown &&
    (now.kind === 'whole' || beforeLook.fontPx * CLEARLY_LARGER > PLACED_NAME_MAX_FONT_PX)) return now;

  const placement: NamePlacement = yield* placeName(
    land, label, PLACED_NAME_MIN_FONT_PX / zoom, undefined,
    // 画面で切った土地は、本土の端と島だけになると群島に見える。
    { enoughFontDeg: PLACED_NAME_MAX_FONT_PX / zoom, acrossIslands: isArchipelago(shape) },
  );
  const fitted = placement.kind === 'placed' ? intoView(placement.name, settled) : null;
  if (fitted === null) {
    if (beforeGood) return now;
    // 画面に少しも掛かっていない名前は、消しても見え方が変わらない。
    return wholeGood || isOffView(whole, settled) ? WHOLE : HIDDEN;
  }
  const fittedPx = drawnName(fitted, zoom).fontPx;
  const better = (name: PlacedName, look: Look): boolean =>
    fittedPx >= look.fontPx * CLEARLY_LARGER || (look.outgrown && differentForm(fitted, name, zoom));
  if (beforeGood && !better(before, beforeLook)) return now;
  if (wholeGood && !better(whole, wholeLook)) return WHOLE;
  // 形が変わっても、見えている所が変わっていなければ、同じ置き方になる。
  if (now.kind === 'fitted' && samePlace(now.name, fitted, zoom)) return now;
  return { kind: 'fitted', name: fitted };
}

/** 水平に置いた名前か。拡大しても形が土地に合わなくなることがない。 */
function isPlain({ layout }: PlacedName): boolean {
  return layout === NAME_LAYOUT.Level || layout === NAME_LAYOUT.Wrapped;
}

/** 名前全体の向き。縦書きは真下。 */
function direction(name: PlacedName, zoom: number): number {
  if (name.layout === NAME_LAYOUT.Vertical) return Math.PI / 2;
  const { glyphs } = drawnName(name, zoom).name;
  return glyphs.reduce((sum, { angle }) => sum + angle, 0) / glyphs.length;
}

function differentForm(a: PlacedName, b: PlacedName, zoom: number): boolean {
  return isPlain(a) || Math.abs(direction(a, zoom) - direction(b, zoom)) > CLEARLY_TURNED;
}

function samePlace(a: PlacedName, b: PlacedName, zoom: number): boolean {
  return a.layout === b.layout && Math.abs(a.fontDeg - b.fontDeg) < 0.02 * b.fontDeg &&
    Math.abs(lonGap(a.at.lon, b.at.lon)) * zoom < 2 && Math.abs(a.at.lat - b.at.lat) * zoom < 2;
}

function lonGap(from: number, to: number): number {
  const gap = to - from;
  return gap - Math.round(gap / LONGITUDE_PERIOD) * LONGITUDE_PERIOD;
}

/** 土地全体に合わせた名前を決めた土地が、全部画面に入っているか。 */
function landInView(shape: GeoMultiPolygon, view: WorldRect): boolean {
  const land = namePlacementBounds(shape);
  if (land === undefined || -land.maxY < view.minLat || -land.minY > view.maxLat) return false;
  return Math.ceil((view.minLon - land.minX) / LONGITUDE_PERIOD) <= Math.floor((view.maxLon - land.maxX) / LONGITUDE_PERIOD);
}

/** 名前を置いてよい範囲。1 周より広い画面では、`nearLon` にいちばん近い 1 周にする。 */
function visibleWindow({ zoom, view }: Settled, nearLon: number): WorldRect {
  let west = view.minLon + VIEW_MARGIN_PX.left / zoom;
  let east = view.maxLon - VIEW_MARGIN_PX.right / zoom;
  const half = LONGITUDE_PERIOD / 2;
  if (east - west > LONGITUDE_PERIOD) {
    const middle = (west + east) / 2;
    const center = Math.min(east - half, Math.max(west + half, middle + lonGap(middle, nearLon)));
    west = center - half;
    east = center + half;
  }
  return {
    minLon: west,
    maxLon: east,
    minLat: Math.max(-90, view.minLat + VIEW_MARGIN_PX.bottom / zoom),
    maxLat: Math.min(90, view.maxLat - VIEW_MARGIN_PX.top / zoom),
  };
}

/** 傾いた字の角が画面の端の余白に掛かる分だけ、中央へ縮める。それでも収まらなければ null。 */
function intoView(name: PlacedName, { zoom, view }: Settled): PlacedName | null {
  const margin = EDGE_MARGIN_PX / zoom;
  const settled: Settled = { zoom, view: {
    minLon: view.minLon + margin, maxLon: view.maxLon - margin, minLat: view.minLat + margin, maxLat: view.maxLat - margin,
  } };
  let fitted = name;
  for (let i = 0; i < 6; i += 1) {
    const look = lookOf(fitted, settled);
    if (look.fontPx < PLACED_NAME_MIN_FONT_PX) return null;
    if (look.fits) return fitted;
    // 上限より大きい字は、まず上限まで下げないと、描いた大きさが変わらない。
    fitted = shrunkName(fitted, 1.1 * Math.max(1, (fitted.fontDeg * zoom) / PLACED_NAME_MAX_FONT_PX));
  }
  return null;
}

function isOffView(name: PlacedName, { zoom, view }: Settled): boolean {
  const { name: drawn, fontPx } = drawnName(name, zoom);
  const box = placedNameBox(drawn, fontPx);
  const { lon, lat } = name.at;
  if (lat - box.top / zoom < view.minLat || lat - box.bottom / zoom > view.maxLat) return true;
  return Math.ceil((view.minLon - lon - box.right / zoom) / LONGITUDE_PERIOD) >
    Math.floor((view.maxLon - lon - box.left / zoom) / LONGITUDE_PERIOD);
}

/**
 * 文字が、画面上で十分に大きい穴に掛かっているか。土地全体の計算では細かすぎて見えなかった穴に、拡大すると掛かる。
 */
function coversHole(name: PlacedName, land: GeoMultiPolygon, { zoom, view }: Settled): boolean {
  const { name: drawn, fontPx } = drawnName(name, zoom);
  const lon = name.at.lon + LONGITUDE_PERIOD * Math.round(((view.minLon + view.maxLon) / 2 - name.at.lon) / LONGITUDE_PERIOD);
  for (const piece of land) for (const hole of piece.slice(1)) {
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const p of hole) {
      west = Math.min(west, p.lon); east = Math.max(east, p.lon);
      south = Math.min(south, p.lat); north = Math.max(north, p.lat);
    }
    if (Math.min(east - west, north - south) * zoom < CLEAR_HOLE_PX) continue;
    for (const g of drawn.glyphs) {
      for (const [dx, dy] of [[0, 0], [-0.4, 0], [0.4, 0], [0, -0.4], [0, 0.4]] as const) {
        const x = lon + ((g.x + dx) * fontPx) / zoom;
        const y = name.at.lat - ((g.y + dy) * fontPx) / zoom;
        if (x <= west || x >= east || y <= south || y >= north) continue;
        if (crossesOdd(hole, { lon: x, lat: y })) return true;
      }
    }
  }
  return false;
}

/** 点から東へ引いた線が、輪と奇数回交わるか。 */
function crossesOdd(ring: GeoRing, { lon, lat }: WorldPoint): boolean {
  let odd = false;
  let a = ring.at(-1)!;
  for (const b of ring) {
    if (a.lat > lat !== b.lat > lat && lon < a.lon + ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat)) odd = !odd;
    a = b;
  }
  return odd;
}

/** 土地の外にある点。 */
function pointsOffLand(points: readonly WorldPoint[], { shape, world }: Land): readonly WorldPoint[] {
  // 点の周りだけを切り出し、頂点の多い海岸線を点ごとにたどらない。
  const lons = points.map(({ lon }) => lon);
  const lats = points.map(({ lat }) => lat);
  const margin = 0.01;
  const near = clipLand(shape, world, {
    minLon: Math.min(...lons) - margin, maxLon: Math.max(...lons) + margin,
    minLat: Math.min(...lats) - margin, maxLat: Math.max(...lats) + margin,
  });
  return points.filter((p) => !near.some((piece) => piece.filter((ring) => crossesOdd(ring, p)).length % 2 === 1));
}
