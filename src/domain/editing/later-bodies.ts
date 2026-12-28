// 「追う頂点が、その年より後ろのどの歴史の錨でも動かない」と早く言い切るための索引（B490）。
//
// 重なりの解決は、削る年ごとに、削った面が新しく引いた頂点の後の年の動きを集める（`vertex-track-follow.ts` の
// `vertexTracksAfter`）。後の年に歴史の錨が n 本ある面では、年ごとに n 本の頂点表を引き直すので、n の 2 乗の手間に
// なっていた。ほとんどの年では動きが無いので、無いと言い切れるときだけここで答え、動くかもしれないときは今までの
// 集め方に任せる。
//
// 削りは古い年から順に書き、その年より後ろの錨には触らないので、書いて配列が入れ替わっても、後ろの錨は同じ物のまま
// 並ぶ。索引は最後の錨を鍵に持ち、後ろから数えた位置で引く。使う前に、後ろの錨が索引を作ったときと同じ物かを確かめる。

import { positionAfter, type AnchorEntry } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { quantizedEqual } from '../geometry/index';
import type { VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type VertexStore } from '../vertex';

/**
 * 1 つの頂点が最後に持つ錨の座標と、その錨の位置および異なる座標で持つ最後の錨の位置（どちらも末尾から数えた
 * 番号）。
 */
interface LastBody {
  readonly coordinate: WorldCoordinate;
  readonly held: number;
  differs: number;
}

interface IndexedSeries {
  readonly entries: readonly AnchorEntry[];
  /** 索引を作るコスト（頂点の体の数）と、索引を作らずに走査したコスト。走査したコストが追い付いたら索引を作る。 */
  readonly cost: number;
  spent: number;
  bodies?: ReadonlyMap<VertexId, LastBody>;
}

const sameCoordinate = (a: WorldCoordinate, b: WorldCoordinate): boolean =>
  (a.lon === b.lon && a.lat === b.lat) || quantizedEqual(a, b);

/** 頂点表が、`targets` のどれかを違う座標で持つか。小さいほうを歩く。 */
function holdsElsewhere(store: VertexStore, targets: ReadonlyMap<VertexId, WorldCoordinate>): boolean {
  if (store.byId.size < targets.size) {
    for (const body of store.byId.values()) {
      const at = targets.get(body.id);
      if (at !== undefined && !sameCoordinate(body.coordinate, at)) return true;
    }
    return false;
  }
  for (const [id, at] of targets) {
    const body = getVertex(store, id);
    if (body !== undefined && !sameCoordinate(body.coordinate, at)) return true;
  }
  return false;
}

function lastBodiesOf(entries: readonly AnchorEntry[]): ReadonlyMap<VertexId, LastBody> {
  const out = new Map<VertexId, LastBody>();
  for (let back = 1; back <= entries.length; back += 1) {
    for (const { id, coordinate } of entries[entries.length - back]!.anchor.snapshot.vertices.byId.values()) {
      const last = out.get(id);
      if (last === undefined) out.set(id, { coordinate, held: back, differs: Infinity });
      else if (last.differs === Infinity && !sameCoordinate(last.coordinate, coordinate)) last.differs = back;
    }
  }
  return out;
}

/**
 * 1 回の確定の計算の間だけ使う索引。参照した系列の配列を保持するため、計算が終わったら破棄する（元に戻す
 * 履歴には保持しない）。
 */
export class LaterBodies {
  private readonly byLastEntry = new WeakMap<AnchorEntry, IndexedSeries>();

  constructor(private readonly calendar: Calendar) {}

  /**
   * `targets`（頂点 id → 座標）のどれも、`anchorTime` より後ろに始まるどの錨でも違う座標で持たれていないと言い切れるか。
   * 長い系列が 1 つも無ければ、索引を使う意味が無いので調べずに偽を返す（偽は「動くかもしれない」）。
   */
  allStayAfter(
    histories: readonly FeatureHistory[],
    targets: ReadonlyMap<VertexId, WorldCoordinate>,
    anchorTime: TimePoint,
  ): boolean {
    const from = histories.map(({ series }) => positionAfter(series, anchorTime, this.calendar));
    if (from.every((position) => position === undefined)) return false;
    return histories.every(({ series: { entries } }, h) => {
      const position = from[h];
      return position === undefined
        ? !entries.some((e) => compare(e.start, anchorTime, this.calendar) > 0 && holdsElsewhere(e.anchor.snapshot.vertices, targets))
        : this.stayFrom(entries, position, targets);
    });
  }

  private stayFrom(
    entries: readonly AnchorEntry[],
    from: number,
    targets: ReadonlyMap<VertexId, WorldCoordinate>,
  ): boolean {
    const last = entries.at(-1);
    if (last === undefined || from >= entries.length) return true;
    let known = this.byLastEntry.get(last);
    const count = entries.length - from;
    if (known === undefined || !sameTail(known.entries, entries, count)) {
      const cost = entries.reduce((sum, e) => sum + e.anchor.snapshot.vertices.byId.size, 0);
      known = { entries, cost, spent: 0 };
      this.byLastEntry.set(last, known);
    }
    if (known.bodies === undefined && known.spent >= known.cost) known.bodies = lastBodiesOf(known.entries);
    if (known.bodies !== undefined) {
      for (const [id, at] of targets) {
        const body = known.bodies.get(id);
        if (body === undefined || body.held > count) continue;
        if (body.differs <= count || !sameCoordinate(body.coordinate, at)) return false;
      }
      return true;
    }
    for (let i = from; i < entries.length; i += 1) {
      const store = entries[i]!.anchor.snapshot.vertices;
      known.spent += Math.min(store.byId.size, targets.size);
      if (holdsElsewhere(store, targets)) return false;
    }
    return true;
  }
}

/** 2 つの並びの、後ろから `count` 本が同じ物か。 */
function sameTail(a: readonly AnchorEntry[], b: readonly AnchorEntry[], count: number): boolean {
  if (a.length < count) return false;
  for (let back = 1; back <= count; back += 1) if (a[a.length - back] !== b[b.length - back]) return false;
  return true;
}
