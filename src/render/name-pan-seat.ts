// 一定の大きさの名前を見える土地や線へ動かしたときの、直前の位置。同じ所に置けるあいだは動かさない。
import type { GeoMultiPolygon } from '../domain/geometry/types';
import type { WorldArea } from '../domain/world-ring/world-ring';
import type { WorldPoint } from './vtransform';

/** 現在の地図表示だけの移動履歴。別の地物、名前・形・世界面、表示を開き直した後には使わない。 */
export interface NameRelocationMemory {
  readonly at: WorldPoint;
  readonly name: string;
  /** 面の形か、線の頂点の列。 */
  readonly shape: GeoMultiPolygon | readonly WorldPoint[];
  readonly world?: WorldArea;
}
export class NameRelocationSession {
  private previous = new Map<string, NameRelocationMemory>();
  private next = new Map<string, NameRelocationMemory>();

  beginFrame(): void { this.next = new Map(); }
  endFrame(): void { this.previous = this.next; }
  clear(): void { this.previous.clear(); this.next.clear(); }

  last(id: string, name: string, shape: NameRelocationMemory['shape'], world?: WorldArea): NameRelocationMemory | undefined {
    const memory = this.previous.get(id);
    return memory?.name === name && memory.shape === shape && memory.world === world ? memory : undefined;
  }
  keep(id: string, memory: NameRelocationMemory): void { this.next.set(id, memory); }
}
