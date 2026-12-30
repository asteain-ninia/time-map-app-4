// B907: 微小パンの間に名前の置き場所を繰り返して探さない。
// 数pxごとに画面位置を区切り、その区間のすべての画面に入る内側の範囲で探す。
// 同じ入力なら同じ答え。共通領域では置けない名前は、今の画面で探す。
import type { GeoMultiPolygon } from '../domain/geometry/types';
import type { WorldArea } from '../domain/world-ring/world-ring';
import type { PlacedName } from './name-placement';
import type { WorldRect } from './visible-extent';
import type { WorldPoint } from './vtransform';

export interface NameSeat { readonly at: WorldPoint; readonly fontPx: number }
interface Memo {
  readonly world?: WorldArea;
  readonly key: string;
  readonly seat: NameSeat | undefined;
}
const remembered = new WeakMap<PlacedName, WeakMap<GeoMultiPolygon, Memo>>();
const PAN_CELL_PX = 2;

export function panNameSeat(
  name: PlacedName, shape: GeoMultiPolygon, world: WorldArea | undefined, zoom: number, view: WorldRect, fontPx: number,
  search: (view: WorldRect) => NameSeat | undefined,
): NameSeat | undefined {
  if (!(zoom > 0) || !Number.isFinite(zoom)) return search(view);
  const step = PAN_CELL_PX / zoom;
  const w = view.maxLon - view.minLon, h = view.maxLat - view.minLat;
  if (w <= 2 * step || h <= 2 * step) return search(view);
  const middleX = (view.minLon + view.maxLon) / 2, middleY = (view.minLat + view.maxLat) / 2;
  const col = Math.floor(middleX / step), row = Math.floor(middleY / step);
  if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row)) return search(view);
  // 画面幅を引き算で求めるとパン中の丸め誤差で変わるため、微小な差をそろえる。
  const width = Math.round(w * zoom * 1e6) / 1e6 / zoom;
  const height = Math.round(h * zoom * 1e6) / 1e6 / zoom;
  const key = [col, row, width, height, zoom, fontPx].join('/');
  let byShape = remembered.get(name);
  if (byShape === undefined) { byShape = new WeakMap(); remembered.set(name, byShape); }
  const last = byShape.get(shape);
  if (last !== undefined && last.key === key && last.world === world) return last.seat ?? search(view);

  const inner = {
    minLon: (col + 1) * step - width / 2 + 1e-6 / zoom,
    maxLon: col * step + width / 2 - 1e-6 / zoom,
    minLat: (row + 1) * step - height / 2 + 1e-6 / zoom,
    maxLat: row * step + height / 2 - 1e-6 / zoom,
  };
  const seat = search(inner);
  byShape.set(shape, { ...(world === undefined ? {} : { world }), key, seat });
  return seat ?? search(view);
}

/** 現在の地図表示だけの移動履歴。別の地物、名前・形・世界面、表示を開き直した後には使わない。 */
export interface NameRelocationMemory extends NameSeat {
  readonly name: PlacedName | string;
  readonly shape: GeoMultiPolygon;
  readonly world?: WorldArea;
  readonly zoom: number;
  readonly drawnName?: PlacedName;
  readonly landShape: GeoMultiPolygon;
  readonly landWorld?: WorldArea;
}
export class NameRelocationSession {
  private previous = new Map<string, NameRelocationMemory>();
  private next = new Map<string, NameRelocationMemory>();

  beginFrame(): void { this.next = new Map(); }
  endFrame(): void { this.previous = this.next; }
  clear(): void { this.previous.clear(); this.next.clear(); }

  last(id: string, name: PlacedName | string, shape: GeoMultiPolygon, world?: WorldArea): NameRelocationMemory | undefined {
    const memory = this.previous.get(id);
    return memory?.name === name && memory.shape === shape && memory.world === world ? memory : undefined;
  }
  keep(id: string, memory: NameRelocationMemory): void { this.next.set(id, memory); }
}
