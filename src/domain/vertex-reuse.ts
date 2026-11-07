// 分割・結合で「座標の変わらない元の頂点の id を、新しい持ち主（新しい片・結合の結果）が使い回して
// よいか」の判定（B136 の直しへの GPT の審査の指摘）。
//
// 新しい持ち主は終わりの無い錨で生まれる（B77）。その持ち主が使い回した id を、後の錨で別の座標へ
// 動かしている履歴があると（継承先自身・結んだ元・共有する隣のどれでも）、その年に同じ id の体が
// 2 つ並ぶ。頂点表の合成は後勝ちなので形が化け、読み込みの検査が座標のばらつき
// （VertexCoordinateDivergence）を言う。そういう頂点だけは新しい id にし、隣は旧→新の対応表で
// 付け替える（隣に錨が立つのは、その頂点が本当に後で動く場合だけになる）。
//
// 判定は「確定する時刻より後ろに始まる錨のどれかで、同じ id の体が別の座標を持つか」。新しい
// 持ち主がいつ終わるかは見ない（終わりが決まっていないので、後ろ全部を見るのが安全側）。

import type { AnchorSeries } from './anchor-series';
import type { WorldCoordinate } from './coordinate';
import { quantizedEqual } from './geometry/quantize';
import type { VertexId } from './ids';
import type { Calendar } from './time/calendar';
import { compare as compareTime } from './time/normalized';
import type { TimePoint } from './time/time-point';
import type { Vertex } from './vertex';

/** 元の頂点（id と体）を新しい持ち主が使い回してよければ真。 */
export type VertexReuseCheck = (vertex: Vertex) => boolean;

/** 後の錨を見ない判定（後の錨が無いと分かっている場面・テスト用）。 */
export const REUSE_ALWAYS: VertexReuseCheck = () => true;

/**
 * `anchorTime` より後ろに始まる錨を全履歴から集め、「同じ id の体が別の座標を持つ錨が 1 つでもあれば
 * 使い回さない」判定を返す。集めるのは最初に呼ばれたときだけ（確定 1 回につき 1 回の走査）。純関数。
 */
export function createVertexReuseCheck(
  histories: readonly { readonly series: AnchorSeries }[],
  anchorTime: TimePoint,
  calendar: Calendar,
): VertexReuseCheck {
  let laterBodies: Map<VertexId, WorldCoordinate[]> | null = null;
  const collect = (): Map<VertexId, WorldCoordinate[]> => {
    const out = new Map<VertexId, WorldCoordinate[]>();
    for (const { series } of histories) {
      for (const entry of series.entries) {
        if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
        for (const body of entry.anchor.snapshot.vertices.byId.values()) {
          const list = out.get(body.id);
          if (list === undefined) out.set(body.id, [body.coordinate]);
          else list.push(body.coordinate);
        }
      }
    }
    return out;
  };
  return (vertex) => {
    laterBodies ??= collect();
    const later = laterBodies.get(vertex.id);
    if (later === undefined) return true;
    return later.every((coordinate) => quantizedEqual(coordinate, vertex.coordinate));
  };
}
